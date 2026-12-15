// Yale Bright Star Catalogue（BSC-5，CDS V/50）的读取与位置匹配。
// BSC-5 没有 HIP 编号，星名（拜耳/弗拉姆斯蒂德编号）与 Johnson 星等要靠位置挂到 Hipparcos 星上。
import { createGunzip } from 'node:zlib';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { RAW_DIR } from './paths.ts';
import { queryCone, raDecToPixIndex } from '../../src/astro/healpix.ts';
import { angleBetween, dirFromRaDec } from '../../src/astro/vector.ts';

const DEG = Math.PI / 180;
const ARCSEC = (180 / Math.PI) * 3600;

export interface BscEntry {
  /** Harvard Revised 编号（1–9110） */
  hr: number;
  /** 原始 Name 字段（拜耳/弗拉姆斯蒂德编号 + 星座缩写），如 “9Alp CMa”、“33 Psc” */
  name: string;
  hd: number | null;
  sao: number | null;
  /** 赤经、赤纬（度，J2000，历元 2000.0） */
  ra: number;
  dec: number;
  /** Johnson V、B−V */
  vmag: number | null;
  bv: number | null;
  /** 光谱型 */
  spectral: string | null;
  /** 日心视向速度（km/s） */
  radialVelocity: number | null;
}

async function* readGzLines(file: string): AsyncGenerator<string> {
  const rl = createInterface({
    input: createReadStream(file).pipe(createGunzip()),
    crlfDelay: Infinity,
  });
  for await (const line of rl) yield line;
}

const num = (s: string | undefined): number | null => {
  const t = (s ?? '').trim();
  if (t.length === 0) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
};

export async function loadBsc5(): Promise<BscEntry[]> {
  const out: BscEntry[] = [];
  for await (const line of readGzLines(`${RAW_DIR}/bsc5/catalog.gz`)) {
    const h = num(line.slice(75, 77));
    const m = num(line.slice(77, 79));
    const s = num(line.slice(79, 83));
    const dd = num(line.slice(84, 86));
    const dm = num(line.slice(86, 88));
    const ds = num(line.slice(88, 90));
    const hr = num(line.slice(0, 4));
    if (
      h === null ||
      m === null ||
      s === null ||
      dd === null ||
      dm === null ||
      ds === null ||
      hr === null
    )
      continue;
    const sign = line[83] === '-' ? -1 : 1;
    const spectral = line.slice(127, 147).trim();
    out.push({
      hr,
      name: line.slice(4, 14).trim(),
      hd: num(line.slice(25, 31)),
      sao: num(line.slice(31, 37)),
      ra: (h + m / 60 + s / 3600) * 15,
      dec: sign * (dd + dm / 60 + ds / 3600),
      vmag: num(line.slice(102, 107)),
      bv: num(line.slice(109, 114)),
      spectral: spectral.length === 0 ? null : spectral,
      radialVelocity: num(line.slice(166, 170)),
    });
  }
  return out;
}

export interface HipPosition {
  /** 弧度，历元 J1991.25 */
  ra: number;
  dec: number;
  /** mas/年 */
  pmRa: number;
  pmDec: number;
}

export interface BscMatch {
  bsc: BscEntry;
  /** 匹配角距（角秒） */
  separationArcsec: number;
}

/** 匹配半径：BSC-5 位置精度约 1″，亮星多在双星/聚星系统中，取 20″。 */
const MATCH_RADIUS_ARCSEC = 20;

/**
 * 把 BSC-5 星按 J2000 位置匹配到 Hipparcos 星（先把 Hipparcos 历元 J1991.25 的位置外推到 J2000.0）。
 * 按角距从小到大贪心配对：一颗 BSC-5 星只匹配一颗 HIP 星，一颗 HIP 星也只接受一颗 BSC-5 星。
 * @returns HIP 编号 → 匹配结果
 */
export function matchBscToHip(
  bsc: BscEntry[],
  hip: Map<number, HipPosition>,
): Map<number, BscMatch> {
  const ORDER = 7;
  const at2000 = new Map<number, { ra: number; dec: number }>();
  const byPix = new Map<number, number[]>();
  for (const [id, p] of hip) {
    const ra =
      ((((p.ra * 180) / Math.PI + (p.pmRa / 3_600_000 / Math.cos(p.dec)) * 8.75) % 360) + 360) %
      360;
    const dec = (p.dec * 180) / Math.PI + (p.pmDec / 3_600_000) * 8.75;
    at2000.set(id, { ra, dec });
    const pix = raDecToPixIndex(ORDER, ra * DEG, dec * DEG);
    const list = byPix.get(pix);
    if (list) list.push(id);
    else byPix.set(pix, [id]);
  }
  const pairs: Array<{ bsc: number; hip: number; sep: number }> = [];
  bsc.forEach((b, bi) => {
    const dir = dirFromRaDec(b.ra * DEG, b.dec * DEG);
    const seen = new Set<number>();
    for (const pix of queryCone(ORDER, dir, (MATCH_RADIUS_ARCSEC + 1) / ARCSEC)) {
      for (const id of byPix.get(pix) ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        const h = at2000.get(id)!;
        const sep = angleBetween(dir, dirFromRaDec(h.ra * DEG, h.dec * DEG)) * ARCSEC;
        if (sep <= MATCH_RADIUS_ARCSEC) pairs.push({ bsc: bi, hip: id, sep });
      }
    }
  });
  pairs.sort((x, y) => x.sep - y.sep);
  const result = new Map<number, BscMatch>();
  const takenBsc = new Set<number>();
  for (const p of pairs) {
    if (takenBsc.has(p.bsc) || result.has(p.hip)) continue;
    takenBsc.add(p.bsc);
    result.set(p.hip, { bsc: bsc[p.bsc]!, separationArcsec: p.sep });
  }
  return result;
}
