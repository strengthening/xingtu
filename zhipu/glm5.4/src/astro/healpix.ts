// HEALPix 嵌套（Nest）方案的纯 TS 实现。
//
// 星表分块与 HiPS 瓦片都用 HEALPix：12 个基础面，每提高一阶每块细分为 4。
// 本文件只需要“方向 ↔ 像素”两个映射和一个锥形范围查询。
//
// 几何公式参考 Astrometry.net（BSD-3）中的实现（healpix.c），并按
// Górski et al. 2005, ApJ 622, 759 的定义重新组织。
// 像素编号采用 HEALPix 官方的嵌套（Nest）方案：
//   ipix = face·nside² + Σ_k [ x_k << 2k | y_k << (2k+1) ]
// 其中 x_k、y_k 是面内坐标的第 k 位（赤道面上 x 沿东北方向增加，y 沿西北方向增加）。
// 因此一个像素的 4 个子像素编号连续：4p、4p+1、4p+2、4p+3。
// CDS 的 HiPS 瓦片文件名用的就是这套编号；瓦片图像的行列与面内坐标的对应见 tileUvToVec。
//
// 坐标系：输入输出都是 ICRS 方向的单位向量，x 指向赤经 0，z 指向北天极。

import { type Vec3, angleBetween, dirFromRaDec } from './vector.ts';

const PI = Math.PI;
const TWO_PI = 2 * PI;
const HALF_PI = PI / 2;
const TWO_THIRDS = 2 / 3;
const SQRT3 = Math.sqrt(3);

export const FACE_COUNT = 12;

/** 极区与赤道区的分界：|z| ≥ 2/3。 */
export const POLAR_Z = TWO_THIRDS;

const CORNERS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
];

/** 阶数 → nside。阶数 k 共有 12·4^k 个像素。 */
export function nsideOf(order: number): number {
  return 1 << order;
}

export function npixOf(order: number): number {
  return FACE_COUNT * (1 << (2 * order));
}

/** 每个像素的平均角尺度（弧度），用于按屏幕尺度挑选阶数。 */
export function meanPixelScale(order: number): number {
  // 等面积：每像素立体角 = 4π / npix；近似为圆，取其半径。
  return Math.sqrt((4 * PI) / npixOf(order) / PI);
}

/** 把一个整数的各个二进制位展开到偶数位（第 k 位 → 第 2k 位）。 */
function spreadBits(v: number): number {
  let x = (v | 0) & 0xffff;
  x = (x | (x << 8)) & 0x00ff00ff;
  x = (x | (x << 4)) & 0x0f0f0f0f;
  x = (x | (x << 2)) & 0x33333333;
  x = (x | (x << 1)) & 0x55555555;
  return x >>> 0;
}

/** spreadBits 的逆运算：把偶数位压缩回连续位。 */
function compactBits(v: number): number {
  let x = (v | 0) & 0x55555555;
  x = (x ^ (x >>> 1)) & 0x33333333;
  x = (x ^ (x >>> 2)) & 0x0f0f0f0f;
  x = (x ^ (x >>> 4)) & 0x00ff00ff;
  x = (x ^ (x >>> 8)) & 0x0000ffff;
  return x >>> 0;
}

export function nestIndex(order: number, face: number, ix: number, iy: number): number {
  const n = nsideOf(order);
  return face * n * n + spreadBits(ix) + 2 * spreadBits(iy);
}

export function nestDecompose(
  order: number,
  ipix: number,
): { face: number; ix: number; iy: number } {
  const n = nsideOf(order);
  const ns2 = n * n;
  const face = Math.floor(ipix / ns2);
  const local = ipix - face * ns2;
  return { face, ix: compactBits(local), iy: compactBits(local >>> 1) };
}

/** 该像素的子像素编号（阶数 +1），顺序为 (x,y) 增量 (0,0)(1,0)(0,1)(1,1)。 */
export function children(ipix: number): [number, number, number, number] {
  const base = ipix << 2;
  return [base, base + 1, base + 2, base + 3];
}

/** 从 fromOrder 阶的像素编号得到 toOrder 阶（更低）祖先的编号。 */
export function ancestorAt(ipix: number, fromOrder: number, toOrder: number): number {
  return ipix >>> (2 * (fromOrder - toOrder));
}

/** 从 fromOrder 阶的像素编号下钻到 toOrder 阶（更高）后，局部 (x,y) 偏移对应的编号。 */
export function descendantAt(
  ipix: number,
  fromOrder: number,
  toOrder: number,
  x: number,
  y: number,
): number {
  return (ipix << (2 * (toOrder - fromOrder))) + spreadBits(x) + 2 * spreadBits(y);
}

/**
 * 基础面（order 0）的编号 → 类别。
 * 0–3：北天极区；4–7：赤道区；8–11：南天极区。
 */
export function faceKind(face: number): 'north' | 'equatorial' | 'south' {
  if (face <= 3) return 'north';
  if (face <= 7) return 'equatorial';
  return 'south';
}

const isNorth = (face: number): boolean => face <= 3;
const isSouth = (face: number): boolean => face >= 8;

/**
 * 面内坐标（像素单位，范围 [0, nside]）→ 单位向量。HEALPix 投影的正向映射。
 */
function facePlaneToVec(face: number, x: number, y: number, n: number): Vec3 {
  // 赤道型映射适用范围：赤道面整块；北面 x+y ≤ n 的部分；南面 x+y ≥ n 的部分。
  let equatorial = true;
  let zfactor = 1;
  if (isNorth(face) && x + y > n) {
    equatorial = false;
  } else if (isSouth(face) && x + y < n) {
    equatorial = false;
    zfactor = -1;
  }

  let z: number;
  let phi: number;
  let rad: number;

  if (equatorial) {
    const ux = x / n;
    const uy = y / n;
    let zoff = 0;
    let phioff = 0;
    let f = face;
    if (isNorth(face)) {
      phioff = 1;
    } else if (face <= 7) {
      zoff = -1;
      f = face - 4;
    } else {
      phioff = 1;
      zoff = -2;
      f = face - 8;
    }
    z = TWO_THIRDS * (ux + uy + zoff);
    phi = (PI / 4) * (ux - uy + phioff + 2 * f);
    rad = Math.sqrt(Math.max(0, 1 - z * z));
  } else {
    // 极区：以极点所在的角为原点，沿两条边量距离 X、Y（像素单位）。
    let sx = x;
    let sy = y;
    if (zfactor === -1) {
      const t = sx;
      sx = n - sy;
      sy = n - t;
    }
    const bigX = n - sx;
    const bigY = n - sy;
    const sum = bigX + bigY;
    const phiT = sum === 0 ? 0 : (PI * bigY) / (2 * sum);
    // z = 1 - vv²，vv = (X + Y)/√3
    const vv = sum / SQRT3 / n;
    z = 1 - vv * vv;
    rad = Math.sqrt(Math.max(0, 1 + z)) * vv;
    z *= zfactor;
    phi = HALF_PI * (face - (isSouth(face) ? 8 : 0)) + phiT;
  }

  if (phi < 0) phi += TWO_PI;
  return [rad * Math.cos(phi), rad * Math.sin(phi), z];
}

/**
 * 像素内任意一点的单位向量。(dx, dy) 是面内偏移，像素中心为 (0.5, 0.5)，
 * 四角为 0 与 1。
 */
export function pixToVec(order: number, ipix: number, dx = 0.5, dy = 0.5): Vec3 {
  const n = nsideOf(order);
  const { face, ix, iy } = nestDecompose(order, ipix);
  return facePlaneToVec(face, ix + dx, iy + dy, n);
}

/** 像素的外接冠半径（弧度）：中心到四角的最大角距。 */
export function pixelRadius(order: number, ipix: number): number {
  const c = pixToVec(order, ipix);
  let r = 0;
  for (const [dx, dy] of CORNERS) {
    r = Math.max(r, angleBetween(c, pixToVec(order, ipix, dx, dy)));
  }
  return r;
}

/**
 * 单位向量 → 嵌套像素编号，同时返回像素内的偏移 (dx, dy)，范围 [0,1)。
 * HEALPix 投影的逆映射。
 */
export function vecToPix(order: number, v: Vec3): { ipix: number; dx: number; dy: number } {
  const n = nsideOf(order);
  const norm = Math.hypot(v[0], v[1], v[2]);
  const vz = v[2] / norm;

  let phi = Math.atan2(v[1], v[0]);
  if (phi < 0) phi += TWO_PI;
  const phiT = phi % HALF_PI;
  const sector = Math.round((phi - phiT) / HALF_PI) % 4;

  let face: number;
  let x: number;
  let y: number;

  if (Math.abs(vz) >= POLAR_Z) {
    const north = vz >= 0;
    const az = Math.abs(vz);
    const rho = Math.sqrt(Math.max(0, 1 - az * az));
    // 极区逆映射：k = (ρ/√(1+z))·√3·比例
    const kk = (rho / Math.sqrt(1 + az)) * SQRT3;
    const kx = kk * Math.abs((n * (2 * phiT - PI)) / PI);
    const ky = (kk * n * 2 * phiT) / PI;
    if (north) {
      x = n - kx;
      y = n - ky;
    } else {
      x = ky;
      y = kx;
    }
    face = north ? sector : 8 + sector;
  } else {
    // 先投到 z∈[-2/3,2/3]、φ∈[0,π/2] 的单位方块，再转成对角坐标。
    const zunits = (vz + TWO_THIRDS) / (4 / 3);
    const phiunits = phiT / HALF_PI;
    let xx = (zunits + phiunits) * n;
    let yy = (zunits - phiunits + 1) * n;
    if (xx >= n) {
      xx -= n;
      if (yy >= n) {
        yy -= n;
        face = sector;
      } else {
        face = ((sector + 1) % 4) + 4;
      }
    } else if (yy >= n) {
      yy -= n;
      face = sector + 4;
    } else {
      face = 8 + sector;
    }
    x = xx;
    y = yy;
  }

  const ix = clampInt(Math.floor(x), n);
  const iy = clampInt(Math.floor(y), n);
  return { ipix: nestIndex(order, face, ix, iy), dx: x - ix, dy: y - iy };
}

function clampInt(v: number, n: number): number {
  return v < 0 ? 0 : v >= n ? n - 1 : v;
}

export function vecToPixIndex(order: number, v: Vec3): number {
  return vecToPix(order, v).ipix;
}

export function raDecToPixIndex(order: number, ra: number, dec: number): number {
  return vecToPix(order, dirFromRaDec(ra, dec)).ipix;
}

/**
 * 与给定圆锥（方向 center、角半径 radius）相交的全部像素编号（升序）。
 *
 * 做法：从 12 个基础面出发做四叉树下降，用每个像素的外接球冠
 * （中心 + 到四角的最大角距）与圆锥求交。结果是一个安全超集：
 * 保证不漏掉任何相交像素，只可能多含少量贴边像素。
 */
export function queryCone(order: number, center: Vec3, radius: number): number[] {
  const result: number[] = [];
  let level: number[] = [];
  for (let f = 0; f < FACE_COUNT; f++) level.push(f);
  for (let k = 0; ; k++) {
    const next: number[] = [];
    for (const p of level) {
      const c = pixToVec(k, p);
      let bound = 0;
      for (const [dx, dy] of CORNERS) {
        bound = Math.max(bound, angleBetween(c, pixToVec(k, p, dx, dy)));
      }
      const sep = Math.acos(Math.max(-1, Math.min(1, dot(c, center))));
      if (sep > radius + bound) continue;
      if (k === order) {
        result.push(p);
      } else {
        const base = p << 2;
        next.push(base, base + 1, base + 2, base + 3);
      }
    }
    if (k === order) break;
    level = next;
  }
  result.sort((a, b) => a - b);
  return result;
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * 图像瓦片内的像素 → 单位向量（HiPS 瓦片的存储约定）。
 * (u, v) ∈ [0,1]² 是瓦片图像坐标：u 为列（从左到右），v 为行（从上到下）。
 * HiPS 瓦片不是“上北下南”的矩形截图，而是 HEALPix 面内坐标轴与图像行列对齐的菱形：
 *   图像的行 ↔ 面内 x（赤道面上指向东北），图像的列 ↔ 面内 y（指向西北）。
 * 于是赤道面（order 0）的四角是：左下 = 南点、右下 = 北点、左上 = 东点、右上 = 西点。
 * 这组对应关系用 CDS DSS colored 的实际瓦片核对过（天狼星、参宿七、五车二在瓦片内的位置），
 * 见 healpix.test.ts。
 */
export function tileUvToVec(order: number, ipix: number, u: number, v: number): Vec3 {
  return pixToVec(order, ipix, v, u);
}
