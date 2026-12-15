// 分块星表的二进制格式（scripts/build-stars.ts 生成，前端按需加载）。只做编码/解码，不依赖浏览器或 Node。
//
// 记录 28 字节（小端）：
//   u32 raQ    赤经 × 2^32/360（度，ICRS）    i32 decQ  赤纬 × 2^31/90
//   i16 pmRA   μα*（mas/年）                 i16 pmDE  μδ（mas/年）
//   i16 plx    视差 × 10（mas）              u16 mag   (V + 4) × 100
//   i16 bv     (B−V) × 100                   u8  flags
//   u8  spare  0                             u32 hip   HIP 编号（0 = 无）
//   u32 tyc    TYC 编号的紧凑编码 TYC1<<17 | TYC2<<3 | TYC3（0 = 无）
//
// 文件头 52 字节：魔数 “XTS1”、u16 像素号、u8 HEALPix 阶、u8 记录长度、u32 记录数、10 × u32 星等档累计数。
// 亮星文件 bright.bin 的像素号为 0xffff、阶为 0。

export const STAR_MAGIC = 'XTS1';
export const STAR_RECORD_SIZE = 28;
export const STAR_HEADER_SIZE = 52;
export const STAR_MAG_BIN_COUNT = 10;
/** 亮星文件收集的星等上限（V）；块文件只含比它暗的星。 */
export const STAR_BRIGHT_LIMIT = 8;
/** 块内累计计数的星等档上限（V）；最后一项为全部。 */
export const STAR_MAG_BINS: readonly number[] = [8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, Infinity];
/** 亮星文件头里的像素号。 */
export const STAR_BRIGHT_PIXEL = 0xffff;

export const STAR_FLAGS = {
  /** 历元为 J1991.25（Hipparcos），否则为 J2000.0 */
  EPOCH_1991: 1 << 0,
  /** B−V 为估计值（只有一个测光波段） */
  BV_ESTIMATED: 1 << 1,
  /** 视差来自 Hipparcos */
  PLX_HIP: 1 << 2,
} as const;

export interface StarRecord {
  /** ICRS 赤经、赤纬（度），历元 2000.0 或 1991.25（见 flags） */
  ra: number;
  dec: number;
  /** μα*、μδ（mas/年） */
  pmRa: number;
  pmDec: number;
  /** 视差（mas），0 = 未知 */
  plx: number;
  /** V 星等 */
  mag: number;
  /** B−V 色指数 */
  bv: number;
  flags: number;
  /** Hipparcos 编号，0 = 无 */
  hip: number;
  /** TYC 编号的紧凑编码（见 packTyc），0 = 无 */
  tyc: number;
}

/** TYC1、TYC2 各占 14 位（≤ 16383），TYC3 占 3 位；全表 TYC1 ≤ 9537、TYC2 ≤ 12121。 */
export function packTyc(t1: number, t2: number, t3: number): number {
  if (t1 < 0 || t1 > 16383 || t2 < 0 || t2 > 16383 || t3 < 0 || t3 > 7) throw new Error(`TYC ${t1}-${t2}-${t3} 超出编码范围`);
  return ((t1 << 17) | (t2 << 3) | t3) >>> 0;
}

export function unpackTyc(code: number): { t1: number; t2: number; t3: number } {
  return { t1: code >>> 17, t2: (code >>> 3) & 16383, t3: code & 7 };
}

export interface StarFileHeader {
  ipix: number;
  order: number;
  recordSize: number;
  count: number;
  /** 各星等档的累计星数，长度恒为 STAR_MAG_BIN_COUNT，末项 = count */
  cumulative: number[];
}

const RA_SCALE = 4294967296;
const DEC_SCALE = 2147483647;
const MAG_OFFSET = 4;
const MAG_SCALE = 100;
const BV_SCALE = 100;

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

export function decodeStarRecord(view: DataView, offset: number): StarRecord {
  return {
    ra: (view.getUint32(offset, true) / RA_SCALE) * 360,
    dec: (view.getInt32(offset + 4, true) / DEC_SCALE) * 90,
    pmRa: view.getInt16(offset + 8, true),
    pmDec: view.getInt16(offset + 10, true),
    plx: view.getInt16(offset + 12, true) / 10,
    mag: view.getUint16(offset + 14, true) / MAG_SCALE - MAG_OFFSET,
    bv: view.getInt16(offset + 16, true) / BV_SCALE,
    flags: view.getUint8(offset + 18) ?? 0,
    hip: view.getUint32(offset + 20, true),
    tyc: view.getUint32(offset + 24, true),
  };
}

export function encodeStarRecord(view: DataView, offset: number, rec: StarRecord): void {
  view.setUint32(offset, Math.round((rec.ra / 360) * RA_SCALE) >>> 0, true);
  view.setInt32(offset + 4, Math.round((rec.dec / 90) * DEC_SCALE), true);
  view.setInt16(offset + 8, clamp(Math.round(rec.pmRa), -32768, 32767), true);
  view.setInt16(offset + 10, clamp(Math.round(rec.pmDec), -32768, 32767), true);
  view.setInt16(offset + 12, clamp(Math.round(rec.plx * 10), -32768, 32767), true);
  view.setUint16(offset + 14, clamp(Math.round((rec.mag + MAG_OFFSET) * MAG_SCALE), 0, 65535), true);
  view.setInt16(offset + 16, clamp(Math.round(rec.bv * BV_SCALE), -32768, 32767), true);
  view.setUint8(offset + 18, rec.flags & 255);
  view.setUint8(offset + 19, 0);
  view.setUint32(offset + 20, rec.hip >>> 0, true);
  view.setUint32(offset + 24, rec.tyc >>> 0, true);
}


export function decodeStarHeader(view: DataView): StarFileHeader {
  let magic = '';
  for (let i = 0; i < 4; i++) magic += String.fromCharCode(view.getUint8(i) ?? 0);
  if (magic !== STAR_MAGIC) throw new Error(`不是星表分块文件（魔数 ${JSON.stringify(magic)}）`);
  const recordSize = view.getUint8(7) ?? 0;
  if (recordSize !== STAR_RECORD_SIZE) throw new Error(`星表记录长度 ${recordSize} 与预期 ${STAR_RECORD_SIZE} 不符`);
  const cumulative: number[] = [];
  for (let k = 0; k < STAR_MAG_BIN_COUNT; k++) cumulative.push(view.getUint32(12 + 4 * k, true));
  return {
    ipix: view.getUint16(4, true),
    order: view.getUint8(6) ?? 0,
    recordSize,
    count: view.getUint32(8, true),
    cumulative,
  };
}

export function encodeStarHeader(view: DataView, header: StarFileHeader): void {
  for (let i = 0; i < 4; i++) view.setUint8(i, STAR_MAGIC.charCodeAt(i));
  view.setUint16(4, header.ipix, true);
  view.setUint8(6, header.order);
  view.setUint8(7, header.recordSize);
  view.setUint32(8, header.count, true);
  for (let k = 0; k < STAR_MAG_BIN_COUNT; k++) view.setUint32(12 + 4 * k, header.cumulative[k] ?? 0, true);
}

/** 按星等上限取块内应绘制的记录数（记录已按星等升序）。 */
export function starCountBrighterThan(header: StarFileHeader, magLimit: number): number {
  // 最后一个档位是“全部”，只在前面的有限档位都不够时才用到
  for (let k = 0; k < STAR_MAG_BIN_COUNT - 1; k++) {
    if (magLimit <= STAR_MAG_BINS[k]!) return header.cumulative[k]!;
  }
  return header.count;
}

/** TYC 编码 → “TYC 1-2-3”。 */
export function formatTyc(tyc: number): string | null {
  if (tyc === 0) return null;
  const { t1, t2, t3 } = unpackTyc(tyc);
  return `TYC ${t1}-${t2}-${t3}`;
}
