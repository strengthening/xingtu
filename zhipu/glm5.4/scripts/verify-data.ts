// 校验生成的数据：分块星表（结构、统计、已知恒星）、星空素材（连线引用的恒星都存在）
// 与历表系数表（可解码、行数完整、运行时实现通过 ERFA 官方测试向量）。
//
//   pnpm data:verify        # 需要 data/raw 与已生成的 data/build/web（先 pnpm data:tables / data:stars / data:sky）
//
// 任何一项不通过都以非零状态退出，可用于 CI 或发布前检查。

import { existsSync, readFileSync } from 'node:fs';
import {
  STAR_BRIGHT_LIMIT,
  STAR_HEADER_SIZE,
  STAR_MAG_BINS,
  STAR_MAG_BIN_COUNT,
  STAR_FLAGS,
  STAR_RECORD_SIZE,
  type StarRecord,
  decodeStarHeader,
  decodeStarRecord,
  encodeStarRecord,
} from '../src/data/star-format.ts';
import { queryCone, raDecToPixIndex } from '../src/astro/healpix.ts';
import { dirFromRaDec } from '../src/astro/vector.ts';
import { setTables, VSOP_BODIES } from '../src/astro/tables.ts';
import { RAW_DIR, TABLES_DIR, WEB_DATA_DIR, formatBytes, formatInt } from './lib/paths.ts';
import { readGeneratedTables } from './lib/load-tables.ts';
import { verifyTables as verifyErfaVectors } from './lib/verify-tables.ts';
import { KNOWN_LEAP_SECONDS } from './lib/parse-iers.ts';

const DEG = Math.PI / 180;
let failures = 0;
let checks = 0;

function check(ok: boolean, message: string): void {
  checks++;
  if (!ok) {
    failures++;
    console.error(`  ✗ ${message}`);
  }
}

interface StarLevelManifest {
  order: number;
  magMin: number;
  magMax: number | null;
  counts: { stars: number; tiles: number; maxStarsInTile: number };
  bytes: number;
  tiles: Array<{ ipix: number; count: number; bytes: number }>;
}

interface StarManifest {
  format: string;
  brightLimit: number;
  counts: {
    total: number;
    bright: number;
    inTiles: number;
    tiles: number;
    byMag: Record<string, number>;
  };
  bytes: { bright: number; tiles: number };
  levels: StarLevelManifest[];
}

interface SkyManifest {
  generated?: string;
  counts: Record<string, number>;
}

function header(): void {
  console.log('\n== 原始数据 ==');
  const required = [
    'tycho2/tyc2.dat.00.gz',
    'hipparcos/hip2.dat.gz',
    'bsc5/catalog.gz',
    'stellarium/modern_iau/index.json',
    'stellarium/chinese/index.json',
    'stellarium/common_star_names.fab',
    'iers/finals2000A.all',
    'vsop87/VSOP87A.ear',
    'vsop87/VSOP87E.sun',
    'elp82b/ELP1',
    'erfa/nut06a.c',
    'erfa/s06.c',
  ];
  for (const rel of required) {
    const ok = existsSync(`${RAW_DIR}/${rel}`);
    check(ok, `缺少原始数据 ${rel}`);
  }
  console.log(`  检查 ${required.length} 个必需文件`);
}

function verifyStars(): { hips: Set<number>; total: number } {
  console.log('\n== 星表 ==');
  const dir = `${WEB_DATA_DIR}/stars`;
  if (!existsSync(`${dir}/manifest.json`)) {
    check(false, '缺少 data/build/web/stars/manifest.json（先运行 pnpm data:stars）');
    return { hips: new Set(), total: 0 };
  }
  const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8')) as StarManifest;
  const fine = manifest.levels.find((l) => l.magMax === null);
  check(
    manifest.format === 'xingtu-stars/2' && fine !== undefined && manifest.levels.length === 2,
    `清单格式 ${manifest.format} 不是 xingtu-stars/2，或块层级不是两级`,
  );
  if (!fine) return { hips: new Set(), total: 0 };
  const order = fine.order;
  const hips = new Set<number>();
  const tycs = new Set<number>();
  let tileBytes = 0;
  let maxTile = 0;
  let minTile = Infinity;
  const histogram = new Array<number>(STAR_MAG_BIN_COUNT + 14).fill(0);

  const inspect = (
    file: string,
    expectPix: number | null,
    expectOrder: number,
    magMax: number,
  ): number => {
    const buf = readFileSync(file);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const h = decodeStarHeader(view);
    check(h.order === expectOrder, `${file}：阶 ${h.order} ≠ 清单的 ${expectOrder}`);
    if (expectPix !== null) check(h.ipix === expectPix, `${file}：像素号 ${h.ipix} 与文件名不符`);
    check(
      h.cumulative.every((c) => c <= h.count),
      `${file}：星等档累计数超过记录数`,
    );
    check(
      buf.length === STAR_HEADER_SIZE + h.count * STAR_RECORD_SIZE,
      `${file}：文件长度与记录数不符`,
    );
    const recomputed = new Array<number>(STAR_MAG_BIN_COUNT).fill(0);
    let prevMag = -Infinity;
    let sorted = true;
    for (let i = 0; i < h.count; i++) {
      const rec = decodeStarRecord(view, STAR_HEADER_SIZE + i * STAR_RECORD_SIZE);
      if (rec.mag < prevMag - 1e-9) sorted = false;
      prevMag = rec.mag;
      for (let k = 0; k < STAR_MAG_BIN_COUNT; k++)
        if (rec.mag <= STAR_MAG_BINS[k]!) recomputed[k]!++;
      // 粗块（广视场）是细块中亮星的副本：位置、星等都要与细块一致
      const copy = expectPix !== null && h.order !== fine.order;
      if (expectPix !== null) {
        check(
          raDecToPixIndex(h.order, rec.ra * DEG, rec.dec * DEG) === expectPix,
          `${file}：第 ${i} 条记录的位置不在本块内`,
        );
        check(
          rec.mag > STAR_BRIGHT_LIMIT - 0.01,
          `${file}：第 ${i} 条记录 V = ${rec.mag} 不应出现在块文件中`,
        );
        check(
          rec.mag <= magMax + 0.01,
          `${file}：第 ${i} 条记录 V = ${rec.mag} 超过本层星等上限 ${magMax}`,
        );
      } else {
        check(
          rec.mag <= STAR_BRIGHT_LIMIT + 0.01,
          `${file}：第 ${i} 条记录 V = ${rec.mag} 超过亮星上限`,
        );
      }
      check(
        rec.ra >= 0 && rec.ra < 360 && Math.abs(rec.dec) <= 90,
        `${file}：第 ${i} 条记录坐标越界`,
      );
      if (!copy) {
        if (rec.tyc !== 0) {
          check(!tycs.has(rec.tyc), `${file}：TYC ${rec.tyc} 重复出现`);
          tycs.add(rec.tyc);
        }
        if (rec.hip !== 0) hips.add(rec.hip);
      }
      // 量化往返：位置误差应远小于 0.01″
      const back = new DataView(new ArrayBuffer(STAR_RECORD_SIZE));
      encodeStarRecord(back, 0, rec);
      const again = decodeStarRecord(back, 0);
      check(
        Math.abs(again.ra - rec.ra) < 1e-9 && Math.abs(again.dec - rec.dec) < 1e-9,
        `${file}：第 ${i} 条记录编码往返不一致`,
      );
      const m = rec.mag;
      const bin = m < 4 ? 0 : m < 16 ? Math.floor(m) - 3 : 13;
      if (!copy) histogram[bin]!++;
    }
    check(sorted, `${file}：记录未按星等排序`);
    check(
      recomputed.every((c, k) => c === h.cumulative[k]),
      `${file}：星等档累计数与记录不符`,
    );
    return h.count;
  };

  const brightCount = inspect(`${dir}/bright.bin`, null, 0, Infinity);
  for (const level of manifest.levels) {
    const listed = new Set(level.tiles.map((t) => t.ipix));
    check(listed.size === level.counts.tiles, `o${level.order}：清单块号重复`);
    check(
      level.tiles.length === 12 * 4 ** level.order,
      `o${level.order}：块数 ${level.tiles.length} ≠ ${12 * 4 ** level.order}`,
    );
    let levelStars = 0;
    for (const t of level.tiles) {
      const n = inspect(
        `${dir}/tiles/o${level.order}/${t.ipix}.bin`,
        t.ipix,
        level.order,
        level.magMax ?? Infinity,
      );
      check(n === t.count, `o${level.order} 块 ${t.ipix}：记录数 ${n} ≠ 清单 ${t.count}`);
      check(
        existsSync(`${dir}/tiles/o${level.order}/${t.ipix}.bin`),
        `o${level.order} 块 ${t.ipix} 的文件不存在`,
      );
      tileBytes += t.bytes;
      levelStars += n;
      if (level === fine) {
        maxTile = Math.max(maxTile, n);
        minTile = Math.min(minTile, n);
      }
    }
    check(
      levelStars === level.counts.stars,
      `o${level.order}：星数 ${levelStars} ≠ 清单 ${level.counts.stars}`,
    );
  }
  const total = brightCount + fine.counts.stars;
  check(total === manifest.counts.total, `总星数 ${total} ≠ 清单 ${manifest.counts.total}`);
  check(
    brightCount === manifest.counts.bright,
    `亮星数 ${brightCount} ≠ 清单 ${manifest.counts.bright}`,
  );
  check(
    manifest.levels.reduce((s, l) => s + l.counts.tiles, 0) === manifest.counts.tiles,
    '块数与清单不符',
  );
  check(total > 1_000_000, `星表只有 ${total} 颗，未达到 100 万颗的要求`);
  // 粗块中的每条记录都应在细块里有一条完全相同的记录（同一颗星的副本）
  const coarse = manifest.levels.find((l) => l !== fine);
  if (coarse) {
    const fineByPix = new Map<number, StarRecord[]>();
    for (const t of fine.tiles) {
      const buf = readFileSync(`${dir}/tiles/o${fine.order}/${t.ipix}.bin`);
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const h = decodeStarHeader(view);
      const list: StarRecord[] = [];
      for (let i = 0; i < h.count; i++)
        list.push(decodeStarRecord(view, STAR_HEADER_SIZE + i * STAR_RECORD_SIZE));
      fineByPix.set(t.ipix, list);
    }
    let copies = 0;
    for (const t of coarse.tiles) {
      const buf = readFileSync(`${dir}/tiles/o${coarse.order}/${t.ipix}.bin`);
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const h = decodeStarHeader(view);
      for (let i = 0; i < h.count; i++) {
        const rec = decodeStarRecord(view, STAR_HEADER_SIZE + i * STAR_RECORD_SIZE);
        const list = fineByPix.get(raDecToPixIndex(fine.order, rec.ra * DEG, rec.dec * DEG));
        check(
          list !== undefined &&
            list.some(
              (f) =>
                f.tyc === rec.tyc &&
                f.hip === rec.hip &&
                f.mag === rec.mag &&
                f.ra === rec.ra &&
                f.dec === rec.dec,
            ),
          `o${coarse.order} 块 ${t.ipix}：第 ${i} 条记录在细块中没有相同的副本`,
        );
        copies++;
      }
    }
    check(
      copies === coarse.counts.stars,
      `o${coarse.order}：核对 ${copies} 条 ≠ 清单 ${coarse.counts.stars}`,
    );
  }
  console.log(
    `  ${formatInt(total)} 颗星：亮星 ${formatInt(brightCount)}，` +
      manifest.levels
        .map(
          (l) =>
            `o${l.order} ${formatInt(l.counts.tiles)} 块 / ${formatInt(l.counts.stars)} 颗 / ${formatBytes(l.bytes)}`,
        )
        .join('，') +
      `（细块每块 ${minTile}–${maxTile} 颗），共 ${formatBytes(manifest.bytes.bright + tileBytes)}`,
  );
  const labels = [
    '<4',
    '4–5',
    '5–6',
    '6–7',
    '7–8',
    '8–9',
    '9–10',
    '10–11',
    '11–12',
    '12–13',
    '13–14',
    '14–15',
    '15–16',
    '≥16',
  ];
  console.log(
    `  星等分布：${labels.map((l, i) => `${l}: ${formatInt(histogram[i]!)}`).join('，')}`,
  );
  console.log(`  不同 HIP 编号 ${formatInt(hips.size)}，不同 TYC 编号 ${formatInt(tycs.size)}`);

  // 已知恒星（Hipparcos-2 / BSC-5 值）
  const bright = readFileSync(`${dir}/bright.bin`);
  const view = new DataView(bright.buffer, bright.byteOffset, bright.byteLength);
  const h = decodeStarHeader(view);
  const byHip = new Map<number, StarRecord>();
  const recs = Array.from({ length: h.count }, (_, i) =>
    decodeStarRecord(view, STAR_HEADER_SIZE + i * STAR_RECORD_SIZE),
  );
  for (const r of recs) if (r.hip !== 0 && !byHip.has(r.hip)) byHip.set(r.hip, r);
  const known: Array<[string, number, number, number, number]> = [
    // HIP, V, RA°, Dec°
    ['天狼星 Sirius', 32349, -1.46, 101.28854, -16.71314],
    ['老人星 Canopus', 30438, -0.72, 95.98788, -52.69572],
    ['大角星 Arcturus', 69673, -0.05, 213.9153, 19.18241],
    ['织女星 Vega', 91262, 0.03, 279.23473, 38.78369],
    // BSC-5 只收录了 α² Cen（V 1.33）；α¹ Cen 在 Tycho-2 中因饱和缺失
    ['南门二 α² Cen', 71683, 1.33, 219.92021, -60.8354],
    ['北极星 Polaris', 11767, 1.98, 37.95456, 89.26411],
    ['参宿四 Betelgeuse', 27989, 0.5, 88.79294, 7.40706],
    ['轩辕十四 Regulus', 49669, 1.35, 152.09296, 11.9672],
    ['比邻星 Proxima', 70890, 11.13, 217.42891, -62.67947],
    ['巴纳德星 Barnard', 87937, 9.51, 269.45198, 4.69349],
  ];
  for (const [label, hip, mag, ra, dec] of known) {
    const r = byHip.get(hip) ?? findHipInTiles(dir, order, hip, ra, dec);
    check(r !== undefined, `${label}（HIP ${hip}）不在星表中`);
    if (!r) continue;
    // 历元 1991.25 的记录用自行外推到 J2000 再比较
    const epochDiff = r.flags & STAR_FLAGS.EPOCH_1991 ? 8.75 : 0;
    const ra2000 =
      r.ra + (r.pmRa / 3_600_000 / Math.max(0.05, Math.cos((dec * Math.PI) / 180))) * epochDiff;
    const dec2000 = r.dec + (r.pmDec / 3_600_000) * epochDiff;
    const dRa = Math.abs(ra2000 - ra) * Math.cos((dec * Math.PI) / 180) * 3600;
    const dDec = Math.abs(dec2000 - dec) * 3600;
    check(dRa < 60 && dDec < 60, `${label}：位置偏差 ${dRa.toFixed(1)}″ / ${dDec.toFixed(1)}″`);
    check(Math.abs(r.mag - mag) < 0.3, `${label}：V = ${r.mag}，预期 ≈ ${mag}`);
    check(r.hip === hip && r.plx > 0, `${label}：缺少 HIP 编号或视差`);
  }
  return { hips, total };
}

function findHipInTiles(
  dir: string,
  order: number,
  hip: number,
  ra: number,
  dec: number,
): ReturnType<typeof decodeStarRecord> | undefined {
  // 只读目标星 J2000 位置附近的块（历元 1991.25 的记录自行很小，不会离 J2000 位置太远）
  const seen = new Set<number>();
  for (const ipix of queryCone(order, dirFromRaDec(ra * DEG, dec * DEG), (5 / 60) * DEG)) {
    if (seen.has(ipix)) continue;
    seen.add(ipix);
    const file = `${dir}/tiles/o${order}/${ipix}.bin`;
    if (!existsSync(file)) continue;
    const buf = readFileSync(file);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const h = decodeStarHeader(view);
    for (let i = 0; i < h.count; i++) {
      const r = decodeStarRecord(view, STAR_HEADER_SIZE + i * STAR_RECORD_SIZE);
      if (r.hip === hip) return r;
    }
  }
  return undefined;
}

/** 只在 Hipparcos 双星补充表（DMSA）中、Tycho-2 与 hip2.dat 都没有的恒星，被星官连线引用。 */
const KNOWN_ABSENT_HIPS = new Set([55203, 78727, 115125]);

function verifySky(hips: Set<number>): void {
  console.log('\n== 星空素材 ==');
  const dir = `${WEB_DATA_DIR}/sky`;
  if (!existsSync(`${dir}/manifest.json`)) {
    check(false, '缺少 data/build/web/sky/manifest.json（先运行 pnpm data:sky）');
    return;
  }
  const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8')) as SkyManifest;
  console.log(`  生成时间 ${String(manifest.generated ?? '?')}`);
  const names = JSON.parse(readFileSync(`${dir}/names.json`, 'utf8')).stars as Record<
    string,
    Record<string, unknown>
  >;
  const western = JSON.parse(readFileSync(`${dir}/constellations-western.json`, 'utf8'))
    .constellations as Array<{
    abbrev: string;
    lines: number[][];
  }>;
  const chinese = JSON.parse(readFileSync(`${dir}/constellations-chinese.json`, 'utf8')) as {
    constellations: Array<{ name: string; lines: number[][] }>;
    lunarMansions: Array<{ name: string; hip: number }>;
  };
  const lineStars = JSON.parse(readFileSync(`${dir}/line-stars.json`, 'utf8')).stars as Record<
    string,
    number[]
  >;

  check(western.length === 88, `西方星座 ${western.length} 个 ≠ 88`);
  check(new Set(western.map((c) => c.abbrev)).size === 88, '西方星座缩写重复');
  check(chinese.constellations.length >= 300, `星官只有 ${chinese.constellations.length} 个`);
  check(chinese.lunarMansions.length === 28, `二十八宿只有 ${chinese.lunarMansions.length} 个`);
  const mansions = chinese.lunarMansions.map((m) => m.name).join('');
  check(
    mansions === '角亢氐房心尾箕斗牛女虚危室壁奎娄胃昴毕觜参井鬼柳星张翼轸',
    `二十八宿顺序异常：${mansions}`,
  );

  let referenced = 0;
  const missingStars = new Set<number>();
  let resolvedByCatalog = 0;
  const resolve = (hip: number): void => {
    referenced++;
    if (hips.has(hip)) resolvedByCatalog++;
    else if (lineStars[String(hip)]) {
      // 只有备用位置也可绘制
    } else {
      // 只在 Hipparcos 双星补充表中有数据的恒星：星表里没有，连线在此处断开
      missingStars.add(hip);
      check(KNOWN_ABSENT_HIPS.has(hip), `HIP ${hip} 既不在星表中也没有备用位置`);
    }
  };
  for (const c of western) {
    check(c.lines.length > 0, `${c.abbrev} 没有连线`);
    for (const line of c.lines) {
      check(line.length >= 2, `${c.abbrev}：单点连线`);
      for (const hip of line) resolve(hip);
    }
  }
  for (const c of chinese.constellations)
    for (const line of c.lines) for (const hip of line) resolve(hip);
  for (const m of chinese.lunarMansions) resolve(m.hip);
  for (const hip of Object.keys(names)) resolve(Number(hip));
  console.log(
    `  西方 ${western.length} 星座 / ${western.reduce((s, c) => s + c.lines.length, 0)} 条线，` +
      `星官 ${chinese.constellations.length} 个 / ${chinese.constellations.reduce((s, c) => s + c.lines.length, 0)} 条线；` +
      `命名恒星 ${formatInt(Object.keys(names).length)} 颗`,
  );
  const missing = missingStars.size;
  console.log(
    `  被引用的恒星 ${formatInt(referenced)} 颗次：${formatInt(resolvedByCatalog)} 颗次在星表中，其余用备用位置；` +
      `星表与备用位置都没有的 ${missing} 颗（只在 Hipparcos 双星补充表中，连线在此断开）`,
  );
  for (const [label, hip] of [
    ['天狼星', 32349],
    ['织女一', 91262],
    ['轩辕十四', 49669],
  ] as const) {
    check(names[String(hip)] !== undefined, `${label} 没有名称记录`);
  }
  check(
    names['32349']?.iau === 'Sirius' && names['32349']?.zh === '天狼',
    '天狼星的名称记录不完整',
  );
}

/** 历表系数表：两个文件都在、能解码、行数与结构完整，磁盘上这一份表通过 ERFA 官方测试向量。 */
function verifyTableFiles(): void {
  console.log('\n== 历表系数表 ==');
  const jsonFile = `${TABLES_DIR}/tables.json`;
  const binFile = `${TABLES_DIR}/tables.bin`;
  if (!existsSync(jsonFile) || !existsSync(binFile)) {
    check(false, '缺少 data/build/web/tables/（先运行 pnpm data:tables）');
    return;
  }
  const t = readGeneratedTables();
  setTables(t);
  const e = t.earthOrientation;
  const nutLs = e.nutLs.length / 11;
  const nutPl = e.nutPl.length / 17;
  check(nutLs === 678 && nutPl === 687, `IAU 2000A 章动表 ${nutLs} + ${nutPl} 项 ≠ 678 + 687`);
  check(e.s06.terms.reduce((n, a) => n + a.length, 0) === 660, 'CIO 定位参数级数应为 66 项');
  let vsopTerms = 0;
  let badRows = 0;
  for (const b of VSOP_BODIES) {
    const a = t.vsop[b];
    vsopTerms += a.length / 5;
    for (let i = 0; i < a.length; i += 5) if (a[i] !== 1 && a[i] !== 2 && a[i] !== 3) badRows++;
  }
  check(badRows === 0, `VSOP87 有 ${badRows} 行的变量编号不是 1..3`);
  check(vsopTerms > 20_000, `VSOP87 只保留了 ${vsopTerms} 项`);
  const m = t.elp;
  const elpTerms =
    m.mainLon.length / 5 +
    m.mainLat.length / 5 +
    m.mainDist.length / 5 +
    m.other.length / 9 +
    m.planetary.length / 16;
  check(elpTerms > 2000, `ELP2000-82B 只保留了 ${elpTerms} 项`);
  const leap = t.eop.leapSeconds;
  check(
    leap.length === KNOWN_LEAP_SECONDS.length &&
      leap.every((l, i) => l[1] === KNOWN_LEAP_SECONDS[i]!.offset),
    '闰秒表与 IERS / IETF 公布值不一致',
  );
  check(t.eop.ut1Utc.length > 3000 && t.eop.polarMotion.length > 600, 'UT1−UTC 或极移样本过少');
  console.log(
    `  tables.json ${formatBytes(readFileSync(jsonFile).byteLength)} + tables.bin ${formatBytes(readFileSync(binFile).byteLength)}：` +
      `VSOP87 ${formatInt(vsopTerms)} 项，ELP2000-82B ${formatInt(elpTerms)} 项，章动 ${nutLs + nutPl} 项，` +
      `UT1−UTC ${formatInt(t.eop.ut1Utc.length)} 条，极移 ${formatInt(t.eop.polarMotion.length)} 条`,
  );
  check(verifyErfaVectors(false), 'ERFA 官方测试向量自检未通过');
}

function main(): void {
  const missingRaw = !existsSync(RAW_DIR);
  header();
  if (missingRaw) {
    console.error('\n没有 data/raw：先运行 pnpm data:fetch');
    process.exit(1);
  }
  const { hips, total } = verifyStars();
  verifySky(hips);
  verifyTableFiles();
  console.log(
    `\n${failures === 0 ? '✓' : '✗'} 数据校验完成：${checks} 项检查，${failures} 项失败；星表 ${formatInt(total)} 颗`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main();
