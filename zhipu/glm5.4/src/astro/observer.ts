// 观测者与地球定向：把某一时刻的观测地点变成一组矩阵与位置/速度，
// 供恒星视位置、太阳系天体与地平坐标换算共用。
//
// 坐标系（均为右手系，矩阵把列向量从旧系变到新系）：
//   GCRS / ICRS  地心天球参考系（与 ICRS 轴向一致）
//   真赤道-真春分点（日期）：npbMatrix 把 GCRS 向量变到该系
//   地平系 (N, Up, E)：x 指向北、y 指向天顶、z 指向东；方位角 az = atan2(E, N) 自北向东量度
//   VSOP87 日动黄道 J2000：黄道 → 赤道的旋转单独给出（与 ICRS 的差 < 0.1″，见 README）

import type { Mat3, Vec3 } from './vector.ts';
import {
  add,
  cross,
  dirFromRaDec,
  mat3Apply,
  mat3Mul,
  mat3Transpose,
  rotX,
  rotY,
  rotZ,
} from './vector.ts';
import { gast, npbMatrix } from './earthorientation.ts';
import { type AstroTime, MJD_JD_OFFSET } from './time.ts';
import { vsopState, vsopTime } from './vsop87.ts';
import { requireTables } from './tables.ts';
import {
  ARCSEC_PER_RAD,
  AU_KM,
  OBLIQUITY_J2000,
  SIDEREAL_RATE,
  WGS84_A_KM,
  WGS84_FLATTENING,
} from './constants.ts';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const scale3 = (v: Vec3, k: number): Vec3 => [v[0]! * k, v[1]! * k, v[2]! * k];

/** 归一化到 [0, 2π)。 */
export const anp = (a: number): number => {
  const w = a % TAU;
  return w >= 0 ? w : w + TAU;
};

export interface Observer {
  /** 纬度（度，北正） */
  latDeg: number;
  /** 经度（度，东正） */
  lonDeg: number;
  /** 海拔（米） */
  elevationM: number;
}

export interface SiteState {
  observer: Observer;
  time: AstroTime;
  /** GCRS → 真赤道与真春分点（日期） */
  npb: Mat3;
  /** 格林尼治真恒星时（弧度） */
  gast: number;
  /** 地方恒星时（弧度，[0, 2π)） */
  lst: number;
  /** 真赤道-真春分点 → 地平系 (N, Up, E) */
  trueToHorizon: Mat3;
  /** GCRS → 地平系 */
  gcrsToHorizon: Mat3;
  /** VSOP87 日动黄道 J2000 → GCRS（赤道） */
  eclToGcrs: Mat3;
  /** 观测者的地心位置与速度（AU、AU/天；速度含地球自转与公转） */
  posGcrs: Vec3;
  velGcrs: Vec3;
  /** 地球的质心位置与速度（AU、AU/天，GCRS 轴向） */
  earthBaryPos: Vec3;
  earthBaryVel: Vec3;
  /** 太阳的质心位置（AU，GCRS 轴向）：恒星光线引力偏转用 */
  sunBaryPos: Vec3;
  /** 极移 x、y（弧度，IERS） */
  polarMotion: PolarMotion;
  /** 观测者的质心位置与速度（AU、AU/天）：恒星视差与光行差用 */
  posBary: Vec3;
  velBary: Vec3;
}

/** 极移（弧度）。 */
export interface PolarMotion {
  x: number;
  y: number;
}

/**
 * IERS 极移 x、y（弧度）：由 30 天采样的表线性插值；
 * 早于 1973 年（无数据）或晚于表尾时取最近的端点值（量级 0.1–0.3″，对显示足够）。
 */
export function polarMotion(mjd: number): PolarMotion {
  const t = requireTables().eop.polarMotion;
  const r = ARCSEC_PER_RAD;
  const of = (row: readonly [number, number, number] | undefined): PolarMotion =>
    row ? { x: row[1]! / r, y: row[2]! / r } : { x: 0, y: 0 };
  if (t.length === 0 || mjd <= t[0]![0]) return of(t[0]);
  const last = t[t.length - 1]!;
  if (mjd >= last[0]) return of(last);
  let lo = 0;
  let hi = t.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t[mid]![0] <= mjd) lo = mid;
    else hi = mid;
  }
  const a = t[lo]!;
  const b = t[hi]!;
  const f = (mjd - a[0]) / (b[0] - a[0]);
  return { x: (a[1]! + (b[1]! - a[1]!) * f) / r, y: (a[2]! + (b[2]! - a[2]!) * f) / r };
}

/**
 * 极移矩阵 W（ERFA pom00，这里用主动旋转记号）：v_ITRS = W·v_TIRS，
 * 即 ERFA 的 rx(−yp)·ry(−xp)·rz(sp)。sp 为 TIO 定位因子 s′ ≈ −47 µas ×（自 J2000 的世纪数）。
 */
export function polarMotionMatrix(xp: number, yp: number, sp = 0): Mat3 {
  return mat3Mul(mat3Mul(rotX(yp), rotY(xp)), rotZ(-sp));
}

/** TIO 定位因子 s′（弧度），IAU 2000：−47 µas × t。 */
export const tioLocator = (ttCenturies: number): number => (-47e-6 / ARCSEC_PER_RAD) * ttCenturies;

/** 测地坐标 → 地心地固坐标（ITRS，km）。 */
export function geodeticToItrs(latDeg: number, lonDeg: number, elevationM: number): Vec3 {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  const e2 = WGS84_FLATTENING * (2 - WGS84_FLATTENING);
  const n = WGS84_A_KM / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  const h = elevationM / 1000;
  return [
    (n + h) * Math.cos(lat) * Math.cos(lon),
    (n + h) * Math.cos(lat) * Math.sin(lon),
    (n * (1 - e2) + h) * Math.sin(lat),
  ];
}

/** 黄道 J2000 → 赤道 J2000：v_eq = Rx(ε0)·v_ecl。 */
export function eclipticToEquatorialMatrix(): Mat3 {
  return rotX(OBLIQUITY_J2000);
}

/**
 * 计算某一时刻、某一地点的全部定向量与位置/速度。
 * @param polarOverride 替代 IERS 表的极移（弧度），仅用于与参考计算比对
 */
export function createSite(
  time: AstroTime,
  observer: Observer,
  polarOverride?: PolarMotion,
): SiteState {
  const npb = npbMatrix(time.tt);
  const gastAngle = gast(time.jdUt1, time.jdTt);
  const lst = anp(gastAngle + observer.lonDeg * DEG);

  // 地平系 (N, Up, E)：N = −sinφ·x + cosφ·z，Up = cosφ·x + sinφ·z，E = y，
  // 其中 (x, y, z) 是“子午圈坐标”：x 指向子午圈与赤道的交点，y 指向东，z 指向天极。
  const phi = observer.latDeg * DEG;
  const lon = observer.lonDeg * DEG;
  const toHorizon: Mat3 = [
    -Math.sin(phi),
    0,
    Math.cos(phi),
    Math.cos(phi),
    0,
    Math.sin(phi),
    0,
    1,
    0,
  ];
  const itrsToHorizon = mat3Mul(toHorizon, rotZ(-lon));

  // 真赤道-真春分点 → ITRS：v_ITRS = W·Rz(GAST)·v_TRUE（ERFA c2t06a：Rz(ERA)·c2i = Rz(GAST)·NPB），
  // 这里 rotZ 为主动旋转，故 Rz_passive(GAST) 写作 rotZ(−GAST)。无极移时 W = I，
  // trueToHorizon 退化为 toHorizon·rotZ(−LST)。
  const polar = polarOverride ?? polarMotion(time.jdUtc - MJD_JD_OFFSET);
  const polarM = polarMotionMatrix(polar.x, polar.y, tioLocator(time.tt));
  const trueToItrs = mat3Mul(polarM, rotZ(-gastAngle));
  const trueToHorizon = mat3Mul(itrsToHorizon, trueToItrs);
  const gcrsToHorizon = mat3Mul(trueToHorizon, npb);

  // 地球与太阳（VSOP87，黄道 J2000）→ GCRS
  const tVsop = vsopTime(time.jdTdb); // VSOP87 用儒略千年数，不是世纪数
  const earth = vsopState('ear', tVsop);
  const sun = vsopState('sun', tVsop);
  const eclToGcrs = eclipticToEquatorialMatrix();
  const earthBaryPos = mat3Apply(eclToGcrs, add(earth.p, sun.p));
  const earthBaryVel = mat3Apply(eclToGcrs, add(earth.v, sun.v));
  const sunBaryPos = mat3Apply(eclToGcrs, sun.p);

  // 观测者的地心位置：ITRS → GCRS = (W·Rz(GAST)·NPB) 的逆，自西向东加 GAST
  const itrsKm = geodeticToItrs(observer.latDeg, observer.lonDeg, observer.elevationM);
  const itrs: Vec3 = [itrsKm[0] / AU_KM, itrsKm[1] / AU_KM, itrsKm[2] / AU_KM];
  const posGcrs = mat3Apply(mat3Mul(mat3Transpose(npb), mat3Transpose(trueToItrs)), itrs);

  // 自转速度 ω × r：自转轴是天极（CIP），在 GCRS 中即 NPB 的第三行
  const omega = TAU * SIDEREAL_RATE; // 弧度/天
  const axis: Vec3 = [npb[6]!, npb[7]!, npb[8]!];
  const velGcrs = add(earthBaryVel, cross(scale3(axis, omega), posGcrs));

  return {
    observer,
    time,
    npb,
    gast: gastAngle,
    lst,
    trueToHorizon,
    gcrsToHorizon,
    eclToGcrs,
    posGcrs,
    velGcrs,
    earthBaryPos,
    earthBaryVel,
    sunBaryPos,
    polarMotion: polar,
    posBary: add(earthBaryPos, posGcrs),
    velBary: velGcrs,
  };
}

export interface Horizontal {
  /** 高度角（真，未含大气折射，弧度） */
  alt: number;
  /** 方位角（弧度，自北向东，[0, 2π)） */
  az: number;
  /** 地平系 (N, Up, E) 方向向量 */
  dir: Vec3;
}

/** 真赤道-真春分点方向 → 地平坐标。 */
export function toHorizon(site: SiteState, dirTrue: Vec3): Horizontal {
  const dir = mat3Apply(site.trueToHorizon, dirTrue);
  return {
    alt: Math.asin(Math.max(-1, Math.min(1, dir[1]))),
    az: anp(Math.atan2(dir[2], dir[0])),
    dir,
  };
}

/** 地平系 (N, Up, E) 方向 → 真赤道-真春分点方向。 */
export function fromHorizon(site: SiteState, dir: Vec3): Vec3 {
  return mat3Apply(mat3Transpose(site.trueToHorizon), dir);
}

/** 由高度角、方位角得到地平系方向。 */
export function dirFromAltAz(alt: number, az: number): Vec3 {
  const c = Math.cos(alt);
  return [c * Math.cos(az), Math.sin(alt), c * Math.sin(az)];
}

/** 方向向量 → (高度角, 方位角)。 */
export function altAzFromDir(dir: Vec3): { alt: number; az: number } {
  return {
    alt: Math.asin(Math.max(-1, Math.min(1, dir[1]))),
    az: anp(Math.atan2(dir[2], dir[0])),
  };
}

/** 两个单位方向之间的夹角。 */
export function angleBetweenDirs(a: Vec3, b: Vec3): number {
  const d = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  return Math.acos(Math.max(-1, Math.min(1, d)));
}

/** 赤经赤纬 → 单位方向。 */
export { dirFromRaDec };
