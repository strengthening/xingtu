// VSOP87 行星理论（Bretagnon & Francou 1988，CDS VI/81）的运行时求值。
//
// 系数表由 scripts/build-tables.ts 从 CDS 原始文件截断生成：
//   VSOP87A.*  八大行星日心日动黄道 J2000 直角坐标（AU）
//   VSOP87E.sun 太阳质心坐标（AU）
// 每个变量 = Σ_k T^k Σ A·cos(B + C·T)，T 为自 J2000（JD 2451545.0，TDB）的儒略千年数
// （VSOP87 的 T 以 365250 天为单位，不是世纪！）。

import type { Vec3 } from './vector.ts';
import {
  VSOP_EAR,
  VSOP_JUP,
  VSOP_MAR,
  VSOP_MER,
  VSOP_NEP,
  VSOP_SAT,
  VSOP_SUN,
  VSOP_URA,
  VSOP_VEN,
} from './tables/vsop87.ts';

const TERMS: Record<VsopBody, Float64Array> = {
  mer: VSOP_MER,
  ven: VSOP_VEN,
  ear: VSOP_EAR,
  mar: VSOP_MAR,
  jup: VSOP_JUP,
  sat: VSOP_SAT,
  ura: VSOP_URA,
  nep: VSOP_NEP,
  sun: VSOP_SUN,
};

/** VSOP87 时间单位的长度：一儒略千年（把每千年的速度换算成每天）。 */
export const VSOP_DAYS_PER_UNIT = 365_250;

/** TDB 儒略日 → VSOP87 的时间参数 T（儒略千年数，自 J2000）。 */
export function vsopTime(jdTdb: number): number {
  return (jdTdb - 2451545.0) / VSOP_DAYS_PER_UNIT;
}

/**
 * 表内按 [ic, it, A, B, C] 存放，顺序与原始文件相同：先按变量 ic 分段，每段内 it 自 0 起单调不减。
 */
export function evaluateVsop(
  terms: Float64Array,
  t: number,
  withVelocity: boolean,
): { p: Vec3; v: Vec3 } {
  // x、y、z 三个分量各自的累加器
  const p = [0, 0, 0];
  const v = [0, 0, 0];
  let curIc = -1;
  let k = 0; // 当前的 T 的幂
  let tp = 1; // t^k
  let tpm1 = 1; // t^(k-1)（k ≥ 1 时有效）
  for (let i = 0; i < terms.length; i += 5) {
    const ic = terms[i]! - 1; // 表里变量编号 1..3 = x/y/z
    const it = terms[i + 1]!;
    if (ic !== curIc) {
      curIc = ic;
      k = 0;
      tp = 1;
    }
    if (it < k) throw new Error('VSOP87 表每个变量内的 T 的幂必须单调不减');
    while (k < it) {
      tpm1 = tp;
      tp *= t;
      k++;
    }
    const a = terms[i + 2]!;
    const c = terms[i + 4]!;
    const u = terms[i + 3]! + c * t;
    const cu = Math.cos(u);
    p[ic] = p[ic]! + tp * a * cu;
    if (withVelocity) {
      // d/dT [T^k A cos(B + C T)] = k T^(k-1) A cos u − T^k A C sin u
      v[ic] = v[ic]! + (k > 0 ? k * tpm1 * a * cu : 0) - tp * a * c * Math.sin(u);
    }
  }
  const f = withVelocity ? 1 / VSOP_DAYS_PER_UNIT : 0;
  return {
    p: [p[0]!, p[1]!, p[2]!],
    v: [v[0]! * f, v[1]! * f, v[2]! * f],
  };
}

/**
 * 日心（sun 为质心）位置，日动黄道与 J2000 春分点，单位 AU。
 * @param t 自 J2000 的儒略千年数（TDB），见 vsopTime
 */
/** VSOP87A 的八个行星 + VSOP87E 的太阳。 */
export type VsopBody = 'mer' | 'ven' | 'ear' | 'mar' | 'jup' | 'sat' | 'ura' | 'nep' | 'sun';

export function vsopPosition(body: VsopBody, t: number): Vec3 {
  return evaluateVsop(TERMS[body], t, false).p;
}

/** 位置（AU）与速度（AU/天）。 */
export function vsopState(body: VsopBody, t: number): { p: Vec3; v: Vec3 } {
  return evaluateVsop(TERMS[body], t, true);
}
