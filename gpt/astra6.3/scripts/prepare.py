"""Streaming AT-HYG 3.2 -> magnitude tiers and spatial caps (standard library only)."""
import csv
import gzip
import json
import math
import shutil
import struct
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / 'data/raw'
OUT = ROOT / 'public/sky'
# Full names in IAU abbreviation order of the pinned modern sky culture.
WEST = """天鹰 仙女 玉夫 天坛 天秤 鲸鱼 白羊 盾牌 罗盘 牧夫 雕具 蝘蜓 巨蟹 摩羯 船底
仙后 半人马 仙王 后发 猎犬 御夫 天鸽 圆规 巨爵 南冕 北冕 乌鸦 南十字 天鹅 海豚 剑鱼 天龙
矩尺 波江 天箭 天炉 双子 鹿豹 大犬 大熊 天鹤 武仙 时钟 长蛇 水蛇 印第安 蝎虎 麒麟 天兔 狮子
豺狼 天猫 天琴 唧筒 显微镜 苍蝇 南极 天燕 蛇夫 猎户 孔雀 飞马 绘架 英仙 小马 小犬 小狮 狐狸
小熊 凤凰 双鱼 南鱼 飞鱼 船尾 网罟 人马 天蝎 巨蛇 六分仪 山案 金牛 望远镜 杜鹃 三角 南三角 宝瓶 室女 船帆""".split()
LEVELS = [(6.5, 1), (8.5, 12), (10.5, 24), (20, 48)]
RECORD = struct.Struct('<14f')
TRIPLE = struct.Struct('<3f')
ARCSEC = math.pi / 648000


def cultures():
    groups, needed = {}, set()
    for key in ('modern', 'chinese'):
        source = json.loads((RAW / (key+'.json')).read_text())
        groups[key] = []
        for i, c in enumerate(source['constellations']):
            name = c['common_name']['native']
            # A few non-HIP placeholders refer to Gaia/DSO entries. Never
            # bridge a gap by making up an edge between their neighbours.
            chains = c['lines']
            needed.update(s for line in chains for s in line if isinstance(s, int))
            groups[key].append(dict(name=WEST[i]+'座' if key=='modern' else name,
                                    alias=name, lines=chains))
    names = {int(k[4:]): v[0].get('native', '') for k, v in source['common_names'].items()
             if k.startswith('HIP ') and k[4:].isdigit() and v}
    return groups, needed, names


def catalog():
    for i in (1, 2):
        with gzip.open(RAW / f'athyg_v32-{i}.csv.gz', 'rt', newline='') as fp:
            rows = csv.reader(fp)
            if i == 1:
                assert next(rows)[12:14] == ['ra', 'dec']
            yield from rows


def record(row, positions):
    # AT-HYG positions are J2000, RA in hours. mu_alpha already includes cos(dec).
    uid, hip = int(row[0]), int(row[4] or 0)
    ra, dec = float(row[12])*15, float(row[13])
    # Tycho supplement positions can be at an earlier epoch (e.g. Sirius).
    # Match the explicitly J2000 Hipparcos coordinates at full radian precision.
    if hip in positions:
        ra, dec = positions[hip]
    mag = float(row[20])
    dist, bv = float(row[15] or 0), float(row[22] or 99)
    a, d = float(row[26] or 0), float(row[27] or 0)
    rv = float(row[24] or 0)
    if not (0 <= ra < 360 and -90 <= dec <= 90 and -2 <= mag <= 20 and uid>1
            and abs(a)<20000 and abs(d)<20000 and abs(rv)<3000 and 0 <= dist
            and math.isfinite(bv) and row[11] != 'Sol'):
        raise ValueError
    r, t = math.radians(ra), math.radians(dec)
    cr, sr, ct, st = math.cos(r), math.sin(r), math.cos(t), math.sin(t)
    x, y, z = ct*cr, ct*sr, st
    h, j, k = TRIPLE.unpack(TRIPLE.pack(x,y,z))
    # Direction derivative/year in the tangent basis plus perspective motion.
    parallax = ARCSEC/dist if dist and dist < 100000 else 0
    radial = rv * 1.022712165e-6/dist if parallax else 0
    a *= ARCSEC/1000
    d *= ARCSEC/1000
    packed = RECORD.pack(h,j,k,x-h,y-j,z-k,
                         -sr*a-st*cr*d+x*radial, cr*a-st*sr*d+y*radial, ct*d+z*radial,
                         parallax,mag,bv,hip,uid)
    return ra, dec, mag, hip, packed


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    groups, needed, names = cultures()
    assert len(groups['modern']) == len(WEST)
    with (RAW/'hygdata_v41.csv').open(newline='') as fp:
        positions = {int(r['hip']): (math.degrees(float(r['rarad']))%360,
                                     math.degrees(float(r['decrad'])))
                     for r in csv.DictReader(fp) if r['hip'] and r['rarad'] and r['decrad']}
    bins, labels = defaultdict(list), {}
    skipped = 0
    for n, row in enumerate(catalog(), 1):
        try:
            ra, dec, mag, hip, packed = record(row, positions)
        except (ValueError, IndexError, OverflowError):
            skipped += 1
            continue
        level = 0 if mag<=6.5 else 1 if mag<=8.5 else 2 if mag<=10.5 else 3
        cols = LEVELS[level][1]
        rows = max(1, cols//2)
        key = (level, int(ra*cols/360), min(rows-1,int((dec+90)*rows/180)))
        bins[key].append((mag, packed))
        if hip in needed or row[11] or mag < 6.5 or hip in names:
            name = names.get(hip, '')
            if hip == 32349:
                name = '天狼星'
            alias = row[11]
            if not alias and (row[8] or row[9]):
                alias = f'{row[8] or row[9]} {row[10]}'.strip()
            labels[int(row[0])] = [name, alias]
        if n % 500000 == 0:
            print(f'Read {n:,} records', flush=True)
    manifest, named, hipindex = [], [], bytearray(130000*4)
    totals = [0]*4
    matched = set()
    for idx, ((level, u, v), stars) in enumerate(sorted(bins.items())):
        stars.sort(key=lambda s: s[0])
        width = 360/LEVELS[level][1]
        ra = (u+0.5)*width
        dec = (v+0.5)*width-90 if level else 0
        manifest.append([level, ra, dec, width*0.71 if level else 180, len(stars)])
        totals[level] += len(stars)
        buf = bytearray()
        for offset, (_, packed) in enumerate(stars):
            buf.extend(packed)
            *_, hip, uid = RECORD.unpack(packed)
            hip, uid = int(hip), int(uid)
            if hip:
                matched.add(hip)
                assert offset < 65535
                struct.pack_into('<I', hipindex, hip*4, (idx<<16) + offset + 1)
            if uid in labels:
                named.append([*labels[uid], *RECORD.unpack(packed)])
        (OUT/f'{idx}.bin').write_bytes(buf)
    def dump(key, data):
        (OUT/key).write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')))
    (OUT/'hip.bin').write_bytes(hipindex)
    # The named records use the very same packed floats as the GPU tiles.
    with (OUT/'named.bin').open('wb') as fp:
        for r in named:
            fp.write(RECORD.pack(*r[2:]))
    dump('names.json', [r[:2] for r in named])
    dump('cultures.json', groups)
    for i in range(12):
        shutil.copyfile(RAW/f'Npix{i}.jpg', OUT/f'Npix{i}.jpg')
    assert sum(totals)>1_000_000 and 32349 in matched
    # MJD, UT1-UTC (seconds), polar motion x/y (arcsec). Ignore empty forecasts.
    eop = []
    for line in (RAW/'finals2000A.all').read_text().splitlines():
        if line[58:68].strip():
            eop.extend(float(line[a:b]) for a,b in ((7,15),(58,68),(18,27),(37,46)))
    (OUT/'eop.bin').write_bytes(struct.pack(f'<{len(eop)}f', *eop))
    dump('index.json', dict(tiles=manifest, counts=totals, stride=RECORD.size))
    size = sum(f.stat().st_size for f in OUT.iterdir())
    print(f'{sum(totals):,} stars in {len(bins)} tiles {totals}, {skipped} rejected')
    print(f'{len(named):,} named/anchor records; missing HIP anchors: {sorted(needed-matched)}')
    print(f'Total {size:,} bytes ({size/2**20:.2f} MiB) including HiPS overview')


if __name__ == '__main__':
    main()
