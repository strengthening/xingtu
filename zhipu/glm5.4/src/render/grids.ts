// 网格与天空线条的几何生成：返回地平系方向组成的折线，投影后交给 LineBatch。
// 纯数学，不依赖 WebGL。只生成视锥（加余量）内的部分，采样间距随视场角自适应，
// 保证大圆弧的矢高远小于 1 像素；折线在视锥边界外多取一个采样点，屏幕边缘不留缺口。

import { type Mat3, type Vec3, mat3Apply, mat3Transpose } from '@/astro/vector.ts';
import { dirFromAltAz } from '@/astro/observer.ts';
import type { SiteState } from '@/astro/observer.ts';
import { refractionFromApparent } from '@/astro/atmosphere.ts';

export type Polyline = Vec3[];

const DEG = Math.PI / 180;

/** 网格间距（度）：随视场角变细。 */
export function gridStepDeg(fovDeg: number): number {
  if (fovDeg >= 45) return 15;
  if (fovDeg >= 12) return 5;
  if (fovDeg >= 2.5) return 1;
  if (fovDeg >= 0.6) return 0.2;
  return 0.05;
}

/** 采样间距（度）：折线段弦长，使矢高 ≪ 像素。 */
export function segmentStepDeg(fovDeg: number, stepDeg: number): number {
  return Math.min(stepDeg / 6, Math.max(fovDeg / 40, 0.002));
}

export interface ConeSpec {
  /** 视线中心（地平系） */
  center: Vec3;
  /** 锥角半径（弧度） */
  radius: number;
  fovDeg: number;
}

/** 纬度圈（纬度 latDeg）与视锥相交时，视心经度两侧可见的经度半宽（度）；整圈可见时为 180。 */
export function longitudeHalfSpanDeg(
  centerLatDeg: number,
  latDeg: number,
  radiusDeg: number,
): number {
  // 视线上任一点与纬度圈上一点的夹角 θ 满足 cos θ = sin φc·sin φ + cos φc·cos φ·cos Δλ
  const base = Math.sin(centerLatDeg * DEG) * Math.sin(latDeg * DEG);
  const amp = Math.cos(centerLatDeg * DEG) * Math.cos(latDeg * DEG);
  if (amp < 1e-12) return 180;
  const c = (Math.cos(radiusDeg * DEG) - base) / amp;
  if (c >= 1) return 0;
  if (c <= -1) return 180;
  return Math.acos(c) / DEG;
}

/** 沿参数 t ∈ [t0, t1] 采样，输出落在锥内的连续段（两端各多带一个锥外的点）。 */
function sampleArc(
  point: (t: number) => Vec3,
  t0: number,
  t1: number,
  dt: number,
  spec: ConeSpec,
  out: Polyline[],
): void {
  if (t1 <= t0) return;
  const c = spec.center;
  const coneCos = Math.cos(spec.radius);
  let run: Vec3[] = [];
  let prev: Vec3 | null = null;
  let prevIn = false;
  const n = Math.max(1, Math.ceil((t1 - t0) / dt));
  for (let i = 0; i <= n; i++) {
    const t = t0 + ((t1 - t0) * i) / n;
    const p = point(t);
    const inside = p[0] * c[0] + p[1] * c[1] + p[2] * c[2] >= coneCos;
    if (inside) {
      if (run.length === 0 && prev && !prevIn) run.push(prev);
      run.push(p);
    } else if (run.length > 0) {
      run.push(p);
      out.push(run);
      run = [];
    }
    prev = p;
    prevIn = inside;
  }
  if (run.length > 1) out.push(run);
}

function clampLat(v: number): number {
  return Math.max(-89.9999, Math.min(89.9999, v));
}

export interface GridSpec extends ConeSpec {
  site: SiteState;
  /** 显示折射后的坐标（仅地平网格与地平线有效） */
  refracted: boolean;
}

/** 赤道网格（ICRS/J2000，忽略光行差）：返回地平系折线。 */
export function equatorialGrid(spec: GridSpec): Polyline[] {
  const m = spec.site.gcrsToHorizon;
  const mt = mat3Transpose(m);
  const cc = mat3Apply(mt, spec.center);
  const decC = Math.asin(Math.max(-1, Math.min(1, cc[2]))) / DEG;
  const raC = Math.atan2(cc[1], cc[0]) / DEG;
  const step = gridStepDeg(spec.fovDeg);
  const dt = segmentStepDeg(spec.fovDeg, step);
  const radiusDeg = (spec.radius * 180) / Math.PI;
  const out: Polyline[] = [];

  // 赤纬圈
  for (let dec = -90 + step; dec < 90 - 1e-9; dec += step) {
    const d = Math.round(dec / step) * step;
    const half = longitudeHalfSpanDeg(decC, d, radiusDeg);
    if (half <= 0) continue;
    const cosDec = Math.cos(d * DEG);
    const sinDec = Math.sin(d * DEG);
    const colat = (90 - Math.abs(d)) * DEG;
    const stepDeg = Math.min(dt, Math.max(0.002, (colat * 180) / Math.PI / 10));
    sampleArc(
      (ra) => mat3Apply(m, [cosDec * Math.cos(ra * DEG), cosDec * Math.sin(ra * DEG), sinDec]),
      raC - half,
      raC + half,
      stepDeg / Math.max(0.05, cosDec),
      spec,
      out,
    );
  }
  // 赤经圈（过天极的大圆）
  const half = longitudeHalfSpanDeg(decC, clampLat(decC), radiusDeg);
  const decLo = Math.max(-90, decC - radiusDeg * 1.1);
  const decHi = Math.min(90, decC + radiusDeg * 1.1);
  for (let k = Math.ceil((raC - half) / step); k * step <= raC + half; k++) {
    if (decHi - decLo < 1e-9) continue;
    const ra = k * step;
    const cosRa = Math.cos(ra * DEG);
    const sinRa = Math.sin(ra * DEG);
    sampleArc(
      (dec) =>
        mat3Apply(m, [
          Math.cos(dec * DEG) * cosRa,
          Math.cos(dec * DEG) * sinRa,
          Math.sin(dec * DEG),
        ]),
      decLo,
      decHi,
      dt,
      spec,
      out,
    );
  }
  return out;
}

/** 真高度角（弧度）：折射开启时把视高度角换算为真高度角。 */
function trueAlt(altAppDeg: number, refracted: boolean): number {
  const h = altAppDeg * DEG;
  return refracted ? h - refractionFromApparent(h) : h;
}

/** 地平网格（视高度角圈与方位角圈）：返回地平系折线（真坐标，与折射后的恒星位置一致）。 */
export function azimuthalGrid(spec: GridSpec, includeHorizon = false): Polyline[] {
  const altC = Math.asin(Math.max(-1, Math.min(1, spec.center[1]))) / DEG;
  const azC = Math.atan2(spec.center[2], spec.center[0]) / DEG;
  const step = gridStepDeg(spec.fovDeg);
  const dt = segmentStepDeg(spec.fovDeg, step);
  const radiusDeg = (spec.radius * 180) / Math.PI;
  const out: Polyline[] = [];

  for (let alt = -90 + step; alt < 90 - 1e-9; alt += step) {
    const a = Math.round(alt / step) * step;
    const half = longitudeHalfSpanDeg(altC, a, radiusDeg);
    if (half <= 0) continue;
    const h = trueAlt(a, spec.refracted);
    const cosH = Math.max(0.05, Math.cos(h));
    const colat = (90 - Math.abs(a)) * DEG;
    const stepDeg = Math.min(dt, Math.max(0.002, (colat * 180) / Math.PI / 10));
    sampleArc((az) => dirFromAltAz(h, az * DEG), azC - half, azC + half, stepDeg / cosH, spec, out);
  }
  const half = longitudeHalfSpanDeg(altC, altC, radiusDeg);
  const altLo = Math.max(-90, altC - radiusDeg * 1.1);
  const altHi = Math.min(90, altC + radiusDeg * 1.1);
  for (let k = Math.ceil((azC - half) / step); k * step <= azC + half; k++) {
    if (altHi - altLo < 1e-9) continue;
    const az = k * step;
    sampleArc(
      (alt) => dirFromAltAz(trueAlt(alt, spec.refracted), az * DEG),
      altLo,
      altHi,
      dt,
      spec,
      out,
    );
  }
  if (includeHorizon) out.push(...horizonCircle(spec));
  return out;
}

/** 地平线（视高度角 0° 的大圆；折射开启时真高度角约 −29′）。 */
export function horizonCircle(spec: GridSpec): Polyline[] {
  const h = trueAlt(0, spec.refracted);
  const azC = Math.atan2(spec.center[2], spec.center[0]) / DEG;
  const radiusDeg = (spec.radius * 180) / Math.PI;
  const half = longitudeHalfSpanDeg(
    Math.asin(Math.max(-1, Math.min(1, spec.center[1]))) / DEG,
    0,
    radiusDeg,
  );
  const out: Polyline[] = [];
  if (half <= 0) return out;
  sampleArc(
    (az) => dirFromAltAz(h, az * DEG),
    azC - half,
    azC + half,
    Math.max(0.5, spec.fovDeg / 40),
    spec,
    out,
  );
  return out;
}

/** 四个（或八个）方位点：视高度角 0°、方位角 azDeg 的地平系方向（真坐标）。 */
export function cardinalDirs(spec: GridSpec): Array<{ azDeg: number; dir: Vec3 }> {
  const h = trueAlt(0, spec.refracted);
  const out: Array<{ azDeg: number; dir: Vec3 }> = [];
  for (const azDeg of [0, 45, 90, 135, 180, 225, 270, 315]) {
    out.push({ azDeg, dir: dirFromAltAz(h, azDeg * DEG) });
  }
  return out;
}

export type { Mat3 };
