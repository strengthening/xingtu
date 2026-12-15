// 星表预处理：Tycho-2（主表 + 补充表 1）与 Hipparcos-2、BSC-5 合并 → 按 HEALPix 分块的二进制星表。
//
//   pnpm data:stars
//
// 输入（data/raw，来源与许可见 scripts/lib/sources.ts 与 README）：
//   tycho2/tyc2.dat.NN.gz   Tycho-2 主表，253 万条，V ≈ 12 完备（CDS I/259）
//   tycho2/suppl_1.dat.gz   补充表 1：Hipparcos 星表中不在 Tycho-2 的星（亮星与失败解）
//   hipparcos/hip2.dat.gz   Hipparcos-2 新归算（CDS I/311）：自行、视差、B−V
//   bsc5/catalog.gz          Yale BSC-5（CDS V/50）：亮星的 Johnson V
//
// 处理步骤：
//   1. 过滤：没有位置或没有任何测光、数值越界的条目；BSC-5 中的非恒星天体（M31、NOVA 1572 等）；
//      补充表 1 只取 flag = H（Hipparcos 星）且主表中没有的；补充表 2 全部是 Tycho-1 中无法确认的条目，不用。
//      pflag = X 的条目（北极星、比邻星、南门二等亮星也在其中）没有平位置与自行：HIP 星改用 Hipparcos-2 的
//      天测参数，其余用 Tycho-2 的观测位置（历元约 1991.25，自行取 0）。
//   2. HIP 星用 Hipparcos-2 的天测参数（历元 J1991.25，含视差），其余用 Tycho-2（历元 J2000.0）。
//   3. V 与 B−V：Tycho-2 的 BT/VT 换算（V = VT − 0.090(BT−VT)，B−V = 0.850(BT−VT)）；
//      V < 6.5 的星改用 BSC-5 的 Johnson 值（Tycho 测光在亮端饱和）。
//   4. 分块：V ≤ 8 的亮星放进 bright.bin（启动时整载）；其余按 HEALPix（嵌套）分两级：
//        o5（12288 块，约 1.8°）  全部暗星，视场角 ≤ 30° 时按需加载
//        o2（192 块，约 15°）    8 < V ≤ 9.5 的星，广视场用（否则广视场要请求数千块）
//      块内按亮度排序并记录各星等档的累计数，前端按视场角决定加载哪些块、画到第几颗。
//
// 记录与文件头格式见 src/data/star-format.ts。
// 输出 data/build/web/stars/：bright.bin、tiles/o2/、tiles/o5/、manifest.json。全部可离线重现。

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import {
  STAR_BRIGHT_LIMIT,
  STAR_BRIGHT_PIXEL,
  STAR_FLAGS,
  STAR_HEADER_SIZE,
  STAR_MAG_BINS,
  STAR_MAG_BIN_COUNT,
  STAR_RECORD_SIZE,
  type StarRecord,
  decodeStarRecord,
  encodeStarHeader,
  encodeStarRecord,
  packTyc,
} from '../src/data/star-format.ts';
import { raDecToPixIndex } from '../src/astro/healpix.ts';
import { loadBsc5, matchBscToHip } from './lib/bright-stars.ts';
import { field, readCatalog, readLines } from './lib/catalog-io.ts';
import {
  BUILD_DIR,
  RAW_DIR,
  WEB_DATA_DIR,
  formatBytes,
  formatDuration,
  formatInt,
} from './lib/paths.ts';
import { DATA_SOURCES } from './lib/sources.ts';

const OUT_DIR = `${WEB_DATA_DIR}/stars`;
/** 细块 的 HEALPix 阶：12·4^5 = 12288 块，每块约 3.4 平方度。 */
const ORDER = 5;
/** 粗块（广视场用）的 HEALPix 阶：12·4^2 = 192 块，每块约 215 平方度。 */
const COARSE_ORDER = 2;
/** 粗块收录的星等上限（V）。 */
const COARSE_MAG_MAX = 9.5;
/** 细块排序键的偏移：亮星 < 65536，细块 ≥ 65536·1000。 */
const FINE_KEY_BASE = 65536 * 1000;
const DEG = Math.PI / 180;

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
  generated: string;
  recordSize: number;
  headerSize: number;
  healpixScheme: string;
  brightLimit: number;
  magBins: Array<number | null>;
  counts: {
    total: number;
    bright: number;
    inTiles: number;
    tiles: number;
    maxStarsInTile: number;
    byMag: Record<string, number>;
  };
  bytes: { bright: number; tiles: number; total: number };
  sources: typeof DATA_SOURCES;
  filters: Record<string, number | boolean>;
  provenance: Record<string, number>;
  levels: StarLevelManifest[];
}

interface HipEntry {
  /** 弧度，历元 J1991.25 */
  ra: number;
  dec: number;
  pmRa: number;
  pmDec: number;
  plx: number;
  bv: number | null;
}

const stats = {
  tycRows: 0,
  pflagXHip: 0,
  pflagXObserved: 0,
  noPosition: 0,
  suppl1Duplicate: 0,
  noPhotometry: 0,
  outOfRange: 0,
  suppl1Rows: 0,
  suppl1H: 0,
  suppl1T: 0,
  suppl1NoPhotometry: 0,
  fromHip: 0,
  bvEstimated: 0,
  bscOverridden: 0,
};

/** 可增长的记录存储：直接按二进制布局写入，避免为 260 万颗星建对象。 */
class RecordStore {
  private data = new Uint8Array(1 << 26);
  private view = new DataView(this.data.buffer);
  private keys = new Float64Array(1 << 21);
  count = 0;

  private ensure(n: number): void {
    if ((n + 1) * STAR_RECORD_SIZE > this.data.length) {
      const grown = new Uint8Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
      this.view = new DataView(this.data.buffer);
    }
    if (n >= this.keys.length) {
      const keys = new Float64Array(this.keys.length * 2);
      keys.set(this.keys);
      this.keys = keys;
    }
  }

  add(key: number, rec: StarRecord): void {
    const i = this.count;
    this.ensure(i);
    encodeStarRecord(this.view, i * STAR_RECORD_SIZE, rec);
    this.keys[i] = key;
    this.count = i + 1;
  }

  get(i: number): StarRecord {
    return decodeStarRecord(this.view, i * STAR_RECORD_SIZE);
  }

  key(i: number): number {
    return this.keys[i]!;
  }

  /** 改写星等与颜色（BSC-5 覆盖），并重算排序键。 */
  setMagBv(i: number, mag: number, bv: number): void {
    const rec = { ...this.get(i), mag, bv };
    encodeStarRecord(this.view, i * STAR_RECORD_SIZE, rec);
    this.keys[i] = sortKey(rec);
  }

  slice(i: number): Uint8Array {
    return this.data.subarray(i * STAR_RECORD_SIZE, (i + 1) * STAR_RECORD_SIZE);
  }
}

/**
 * BT、VT → Johnson V 与 B−V（Hipparcos & Tycho Catalogues, ESA SP-1200）。
 * 只有一个波段时按典型红/黄星估计并标记。
 */
function photometry(
  bt: number | null,
  vt: number | null,
): { v: number; bv: number; estimated: boolean } | null {
  if (bt !== null && vt !== null) {
    const diff = Math.max(-0.3, bt - vt);
    const bv = diff < 2 ? 0.85 * diff : 1.7 + 0.55 * (diff - 2);
    return { v: vt - 0.09 * diff, bv: Math.min(bv, 4), estimated: false };
  }
  if (vt !== null) return { v: vt - 0.16, bv: 1.5, estimated: true };
  if (bt !== null) return { v: bt - 0.8, bv: 0.8, estimated: true };
  return null;
}

/** 数值合理性检查：不合理的多半是非恒星或损坏的条目。 */
function plausible(rec: StarRecord): boolean {
  return (
    rec.ra >= 0 &&
    rec.ra < 360 &&
    Math.abs(rec.dec) <= 90 &&
    Math.abs(rec.pmRa) < 20000 &&
    Math.abs(rec.pmDec) < 20000 &&
    Math.hypot(rec.pmRa, rec.pmDec) < 25000 &&
    rec.plx > -50 &&
    rec.plx < 1000 &&
    rec.mag > -2 &&
    rec.mag < 17 &&
    rec.bv > -1 &&
    rec.bv < 7
  );
}

const tycCode = packTyc;

/** 星等排序键：(V + 4) × 100，非负且 < 65536。 */
const magRank = (v: number): number => Math.max(0, Math.min(65535, Math.round((v + 4) * 100)));

/** 排序键：亮星按星等排在最前（键 < 65536），其后按（块号，星等）。 */
function sortKey(rec: StarRecord): number {
  if (rec.mag <= STAR_BRIGHT_LIMIT) return magRank(rec.mag);
  return (
    FINE_KEY_BASE + raDecToPixIndex(ORDER, rec.ra * DEG, rec.dec * DEG) * 65536 + magRank(rec.mag)
  );
}

async function main(): Promise<void> {
  const started = Date.now();
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(BUILD_DIR, { recursive: true });

  const hip = await readCatalog<number, HipEntry>(`${RAW_DIR}/hipparcos/hip2.dat.gz`, (line) => {
    const ra = field(line.slice(15, 28));
    const dec = field(line.slice(29, 42));
    if (ra === null || dec === null) return null;
    const id = field(line.slice(0, 6));
    if (id === null) return null;
    return {
      key: id,
      value: {
        ra,
        dec,
        pmRa: field(line.slice(51, 59)) ?? 0,
        pmDec: field(line.slice(60, 68)) ?? 0,
        plx: field(line.slice(43, 50)) ?? 0,
        bv: field(line.slice(152, 158)),
      },
    };
  });
  console.log(`Hipparcos-2：${formatInt(hip.size)} 颗`);

  const store = new RecordStore();
  const seenHip = new Set<number>();
  const add = (rec: StarRecord): void => {
    if (!plausible(rec)) {
      stats.outOfRange++;
      return;
    }
    store.add(sortKey(rec), rec);
    if (rec.hip !== 0) seenHip.add(rec.hip);
  };

  // ---- Tycho-2 主表 ----
  for (let f = 0; f < 20; f++) {
    const file = `${RAW_DIR}/tycho2/tyc2.dat.${String(f).padStart(2, '0')}.gz`;
    for await (const line of readLines(file)) {
      stats.tycRows++;
      const noMeanPosition = line[13] === 'X';
      const t1 = field(line.slice(0, 4));
      const t2 = field(line.slice(5, 10));
      const t3 = field(line.slice(11, 12));
      // 平位置（历元 J2000）；pflag = X 时只有观测位置（历元约 1991.25）
      const ra = noMeanPosition ? field(line.slice(152, 164)) : field(line.slice(15, 27));
      const dec = noMeanPosition ? field(line.slice(165, 177)) : field(line.slice(28, 40));
      if (t1 === null || t2 === null || t3 === null || ra === null || dec === null) {
        stats.noPosition++;
        continue;
      }
      const photo = photometry(field(line.slice(110, 116)), field(line.slice(123, 129)));
      if (!photo) {
        stats.noPhotometry++;
        continue;
      }
      const hipId = field(line.slice(142, 148));
      const h = hipId !== null ? hip.get(hipId) : undefined;
      if (h) {
        stats.fromHip++;
        if (noMeanPosition) stats.pflagXHip++;
        add({
          ra: (h.ra * 180) / Math.PI,
          dec: (h.dec * 180) / Math.PI,
          pmRa: h.pmRa,
          pmDec: h.pmDec,
          plx: h.plx,
          mag: photo.v,
          bv: h.bv ?? photo.bv,
          flags:
            STAR_FLAGS.EPOCH_1991 |
            STAR_FLAGS.PLX_HIP |
            (photo.estimated ? STAR_FLAGS.BV_ESTIMATED : 0),
          hip: hipId!,
          tyc: tycCode(t1, t2, t3),
        });
      } else if (noMeanPosition) {
        stats.pflagXObserved++;
        add({
          ra,
          dec,
          pmRa: 0,
          pmDec: 0,
          plx: 0,
          mag: photo.v,
          bv: photo.bv,
          flags: STAR_FLAGS.EPOCH_1991 | (photo.estimated ? STAR_FLAGS.BV_ESTIMATED : 0),
          hip: 0,
          tyc: tycCode(t1, t2, t3),
        });
      } else {
        add({
          ra,
          dec,
          pmRa: field(line.slice(41, 48)) ?? 0,
          pmDec: field(line.slice(49, 56)) ?? 0,
          plx: 0,
          mag: photo.v,
          bv: photo.bv,
          flags: photo.estimated ? STAR_FLAGS.BV_ESTIMATED : 0,
          hip: 0,
          tyc: tycCode(t1, t2, t3),
        });
      }
      if (photo.estimated) stats.bvEstimated++;
    }
  }
  console.log(`Tycho-2 主表：${formatInt(stats.tycRows)} 行 → ${formatInt(store.count)} 颗`);

  // ---- 补充表 1：Hipparcos 星中不在 Tycho-2 的（V < 1.9 的亮星与少数失败解）----
  for await (const line of readLines(`${RAW_DIR}/tycho2/suppl_1.dat.gz`)) {
    stats.suppl1Rows++;
    if (line[13] !== 'H') {
      stats.suppl1T++;
      continue;
    }
    const hipId = field(line.slice(115, 121));
    if (hipId !== null && seenHip.has(hipId)) {
      stats.suppl1Duplicate++;
      continue;
    }
    stats.suppl1H++;
    const h = hipId !== null ? hip.get(hipId) : undefined;
    const ra = field(line.slice(15, 27));
    const dec = field(line.slice(28, 40));
    if (ra === null || dec === null) continue;
    let photo = photometry(field(line.slice(83, 89)), field(line.slice(96, 102)));
    let estimatedColor = photo?.estimated ?? false;
    if (!photo) {
      // mflag = H：VT 字段给的是 Hipparcos 星等，按 V ≈ Hp 处理
      const hp = field(line.slice(96, 102));
      if (hp === null) {
        stats.suppl1NoPhotometry++;
        continue;
      }
      photo = { v: hp, bv: h?.bv ?? 0.6, estimated: h === undefined || h.bv === null };
      estimatedColor = true;
    }
    const t1 = field(line.slice(0, 4));
    const t2 = field(line.slice(5, 10));
    const t3 = field(line.slice(11, 12));
    add({
      ra: h ? (h.ra * 180) / Math.PI : ra,
      dec: h ? (h.dec * 180) / Math.PI : dec,
      pmRa: h?.pmRa ?? field(line.slice(41, 48)) ?? 0,
      pmDec: h?.pmDec ?? field(line.slice(49, 56)) ?? 0,
      plx: h?.plx ?? 0,
      mag: photo.v,
      bv: h?.bv ?? photo.bv,
      flags:
        STAR_FLAGS.EPOCH_1991 |
        (h ? STAR_FLAGS.PLX_HIP : 0) |
        (estimatedColor ? STAR_FLAGS.BV_ESTIMATED : 0),
      hip: hipId ?? 0,
      tyc: t1 !== null && t2 !== null && t3 !== null ? tycCode(t1, t2, t3) : 0,
    });
    if (estimatedColor) stats.bvEstimated++;
  }
  console.log(
    `补充表 1：${formatInt(stats.suppl1Rows)} 行，取 Hipparcos 星 ${formatInt(stats.suppl1H)} 条 → 共 ${formatInt(store.count)} 颗`,
  );

  // ---- BSC-5：V < 6.5 的星改用 Johnson V 与 B−V ----
  const bsc = await loadBsc5();
  const positions = new Map<number, { ra: number; dec: number; pmRa: number; pmDec: number }>();
  for (const [id, h] of hip) positions.set(id, h);
  const bscMatch = matchBscToHip(bsc, positions);
  // 同一 HIP 号可能对应多条 Tycho-2 记录（双星的子成分）：BSC-5 的星等属于离 BSC-5 位置最近的那颗
  const hipIndex = new Map<number, number[]>();
  for (let i = 0; i < store.count; i++) {
    const rec = store.get(i);
    if (rec.hip === 0) continue;
    const list = hipIndex.get(rec.hip);
    if (list) list.push(i);
    else hipIndex.set(rec.hip, [i]);
  }
  const positionAt2000 = (rec: StarRecord): { ra: number; dec: number } => {
    if (!(rec.flags & STAR_FLAGS.EPOCH_1991)) return { ra: rec.ra, dec: rec.dec };
    const ra =
      rec.ra + (rec.pmRa / 3_600_000 / Math.max(0.05, Math.cos((rec.dec * Math.PI) / 180))) * 8.75;
    return { ra, dec: rec.dec + (rec.pmDec / 3_600_000) * 8.75 };
  };
  for (const [hipId, m] of bscMatch) {
    const candidates = hipIndex.get(hipId);
    if (!candidates || m.bsc.vmag === null) continue;
    let best = candidates[0]!;
    let bestSep = Infinity;
    for (const i of candidates) {
      const p = positionAt2000(store.get(i));
      const sep =
        Math.hypot((p.ra - m.bsc.ra) * Math.cos((m.bsc.dec * Math.PI) / 180), p.dec - m.bsc.dec) *
        3600;
      if (sep < bestSep) {
        bestSep = sep;
        best = i;
      }
    }
    const rec = store.get(best);
    if (rec.mag > 6.5 && bestSep > 30) continue;
    store.setMagBv(best, m.bsc.vmag, m.bsc.bv ?? rec.bv);
    stats.bscOverridden++;
  }
  console.log(
    `BSC-5：${formatInt(bsc.length)} 颗，按位置匹配到 ${formatInt(bscMatch.size)} 颗 HIP 星，其中 ${formatInt(stats.bscOverridden)} 颗改用 Johnson 星等`,
  );

  // ---- 排序并写出 ----
  const order = Array.from({ length: store.count }, (_, i) => i);
  order.sort((a, b) => store.key(a) - store.key(b) || a - b);

  const cumulativeFor = (indices: number[]): number[] => {
    const counts = new Array<number>(STAR_MAG_BIN_COUNT).fill(0);
    for (const i of indices) {
      const mag = store.get(i).mag;
      for (let k = 0; k < STAR_MAG_BIN_COUNT; k++) if (mag <= STAR_MAG_BINS[k]!) counts[k]!++;
    }
    return counts;
  };
  const writeFile = (file: string, ipix: number, pixOrder: number, indices: number[]): number => {
    const header = Buffer.alloc(STAR_HEADER_SIZE);
    encodeStarHeader(new DataView(header.buffer), {
      ipix,
      order: pixOrder,
      recordSize: STAR_RECORD_SIZE,
      count: indices.length,
      cumulative: cumulativeFor(indices),
    });
    const body = Buffer.alloc(indices.length * STAR_RECORD_SIZE);
    indices.forEach((i, k) => body.set(store.slice(i), k * STAR_RECORD_SIZE));
    writeFileSync(file, Buffer.concat([header, body]));
    return header.length + body.length;
  };

  const bright: number[] = [];
  const coarseTiles = new Map<number, number[]>();
  const fineTiles = new Map<number, number[]>();
  for (const i of order) {
    const key = store.key(i);
    if (key < 65536) {
      bright.push(i);
      continue;
    }
    const ipix = Math.floor((key - FINE_KEY_BASE) / 65536);
    const list = fineTiles.get(ipix);
    if (list) list.push(i);
    else fineTiles.set(ipix, [i]);
    // 粗块在 BSC-5 星等覆盖之后生成：收细块中 V ≤ 9.5 的星（与细块记录完全相同）
    const rec = store.get(i);
    if (rec.mag <= COARSE_MAG_MAX) {
      const coarsePix = raDecToPixIndex(COARSE_ORDER, rec.ra * DEG, rec.dec * DEG);
      const cl = coarseTiles.get(coarsePix);
      if (cl) cl.push(i);
      else coarseTiles.set(coarsePix, [i]);
    }
  }
  // 粗块按星等升序（前端按累计数取前 K 条）
  for (const list of coarseTiles.values())
    list.sort((a, b) => store.get(a).mag - store.get(b).mag || a - b);
  const brightBytes = writeFile(`${OUT_DIR}/bright.bin`, STAR_BRIGHT_PIXEL, 0, bright);
  const writeLevel = (
    pixOrder: number,
    magMax: number | null,
    byTile: Map<number, number[]>,
  ): StarLevelManifest => {
    mkdirSync(`${OUT_DIR}/tiles/o${pixOrder}`, { recursive: true });
    const tiles: Array<{ ipix: number; count: number; bytes: number }> = [];
    let bytes = 0;
    let maxTile = 0;
    for (const [ipix, list] of [...byTile].sort((a, b) => a[0] - b[0])) {
      const n = writeFile(`${OUT_DIR}/tiles/o${pixOrder}/${ipix}.bin`, ipix, pixOrder, list);
      tiles.push({ ipix, count: list.length, bytes: n });
      bytes += n;
      maxTile = Math.max(maxTile, list.length);
    }
    return {
      order: pixOrder,
      magMin: STAR_BRIGHT_LIMIT,
      magMax,
      counts: {
        stars: tiles.reduce((s, t) => s + t.count, 0),
        tiles: tiles.length,
        maxStarsInTile: maxTile,
      },
      bytes,
      tiles,
    };
  };
  const coarse = writeLevel(COARSE_ORDER, COARSE_MAG_MAX, coarseTiles);
  const fine = writeLevel(ORDER, null, fineTiles);
  const tileBytes = coarse.bytes + fine.bytes;
  const maxTile = fine.counts.maxStarsInTile;

  const magLimits = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, Infinity];
  const byMag: Record<string, number> = {};
  for (const limit of magLimits) {
    const label = Number.isFinite(limit) ? `<=${limit}` : 'all';
    byMag[label] = 0;
    for (let i = 0; i < store.count; i++) if (store.get(i).mag <= limit) byMag[label]!++;
  }
  const totalStars = store.count;
  const manifest: StarManifest = {
    format: 'xingtu-stars/2',
    generated: new Date().toISOString(),
    recordSize: STAR_RECORD_SIZE,
    headerSize: STAR_HEADER_SIZE,
    healpixScheme: 'nest',
    brightLimit: STAR_BRIGHT_LIMIT,
    magBins: STAR_MAG_BINS.map((m) => (Number.isFinite(m) ? m : null)),
    counts: {
      total: totalStars,
      bright: bright.length,
      inTiles: totalStars - bright.length,
      tiles: coarse.counts.tiles + fine.counts.tiles,
      maxStarsInTile: maxTile,
      byMag,
    },
    bytes: { bright: brightBytes, tiles: tileBytes, total: brightBytes + tileBytes },
    sources: DATA_SOURCES.filter((s) => ['tycho2', 'hip2', 'bsc5'].includes(s.id)),
    filters: {
      tycho2Rows: stats.tycRows,
      noPosition: stats.noPosition,
      pflagXHipparcos: stats.pflagXHip,
      pflagXObservedPosition: stats.pflagXObserved,
      suppl1Duplicate: stats.suppl1Duplicate,
      noPhotometry: stats.noPhotometry + stats.suppl1NoPhotometry,
      outOfRange: stats.outOfRange,
      suppl1TychoOnly: stats.suppl1T,
      suppl2Used: false,
    },
    provenance: {
      hipparcosAstrometry: stats.fromHip,
      bscMagnitudes: stats.bscOverridden,
      estimatedColors: stats.bvEstimated,
    },
    levels: [coarse, fine],
  };
  writeFileSync(`${OUT_DIR}/manifest.json`, JSON.stringify(manifest));

  console.log(
    `写出 ${formatInt(totalStars)} 颗星：亮星（V ≤ ${STAR_BRIGHT_LIMIT}）${formatInt(bright.length)} 颗 / ${formatBytes(brightBytes)}；` +
      `粗块 o${COARSE_ORDER}（V ≤ ${COARSE_MAG_MAX}）${formatInt(coarse.counts.stars)} 颗 / ${formatInt(coarse.counts.tiles)} 块 / ${formatBytes(coarse.bytes)}；` +
      `细块 o${ORDER} ${formatInt(fine.counts.stars)} 颗 / ${formatInt(fine.counts.tiles)} 块 / ${formatBytes(fine.bytes)}（单块最多 ${formatInt(maxTile)} 颗）`,
  );
  console.log(
    `  按星等：${Object.entries(byMag)
      .map(([k, v]) => `V ${k}: ${formatInt(v)}`)
      .join('，')}`,
  );
  console.log(
    `  过滤：无位置 ${formatInt(stats.noPosition)}，无测光 ${formatInt(stats.noPhotometry + stats.suppl1NoPhotometry)}，越界 ${formatInt(stats.outOfRange)}，` +
      `补充表 1 仅 Tycho ${formatInt(stats.suppl1T)}、重复 ${formatInt(stats.suppl1Duplicate)}，补充表 2 不用`,
  );
  console.log(
    `  pflag X：${formatInt(stats.pflagXHip)} 颗改用 Hipparcos 天测，${formatInt(stats.pflagXObserved)} 颗用观测位置（无自行）；` +
      `HIP 天测 ${formatInt(stats.fromHip)}，BSC 星等 ${formatInt(stats.bscOverridden)}，颜色估值 ${formatInt(stats.bvEstimated)}`,
  );
  console.log(
    `✓ 星表生成完毕：${formatBytes(brightBytes + tileBytes)}，耗时 ${formatDuration(Date.now() - started)}`,
  );
}

await main();
