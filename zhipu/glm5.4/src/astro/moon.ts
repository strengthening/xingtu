// ELP2000-82B 月球理论（Chapront-Touzé & Chapront，CDS VI/79）的运行时求值，
// 与官方 Fortran 子程序 ELP82B 逐式对应。
//
// 系数表由 scripts/lib/parse-elp.ts 从 CDS 的 36 个数据文件截断、
// 并按 Fortran 的规则把常数修正并入幅度后，由 scripts/build-tables.ts 生成到
// data/build/web/tables/（见 tables.ts），运行时经 requireTables() 取用。
//
// 输出：月球地心位置，参考系为 J2000 平动黄道与 J2000 惯性春分点，单位 km。

import type { Vec3 } from './vector.ts';
import { polyVal } from './earthorientation.ts';
import { requireTables } from './tables.ts';

const RAD = 648000 / Math.PI; // 每弧度的角秒数
const TAU = Math.PI * 2;
export const ELP_T0 = 2451545.0;

export interface ElpSeries {
  /** 主问题：经度 / 纬度 / 距离，每行 [i1,i2,i3,i4,幅度] */
  main: readonly [Float64Array, Float64Array, Float64Array];
  /** 地球形状、潮汐、相对论、太阳偏心率项，每行 9 个数 [iv,iz,i1..i4,相位,幅度,时间幂] */
  other: Float64Array;
  /** 行星摄动项，每行 16 个数 [iv,a1..a11,相位,幅度,表号,时间幂] */
  planetary: Float64Array;
}

/** 当前系数表里的 ELP 序列。 */
export function elpSeries(): ElpSeries {
  const e = requireTables().elp;
  return { main: [e.mainLon, e.mainLat, e.mainDist], other: e.other, planetary: e.planetary };
}

/**
 * ELP82B 求和：返回经度（″）、纬度（″）、距离（km）三者的周期项之和
 * （未加月球平黄经，距离未乘 a0/ath）。
 */
export function elpSum(series: ElpSeries, jdTdb: number): [number, number, number] {
  const t = (jdTdb - ELP_T0) / 36525;
  const c = requireTables().elp.constants;
  const tp = [1, t, t * t, t * t * t, t * t * t * t];

  // Delaunay 辐角 del[i][k]：i = 0 D、1 太阳近点角 M′、2 F、3 Ω；k = 0..4 对应 t^k
  const del: [number[], number[], number[], number[]] = [
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
  ];
  for (let k = 0; k < 5; k++) {
    const w1 = c.w[0]![k]!;
    del[0][k] = w1 - c.eart[k]! + (k === 0 ? Math.PI : 0);
    del[1][k] = c.eart[k]! - c.peri[k]!;
    del[2][k] = w1 - c.w[1]![k]!;
    del[3][k] = w1 - c.w[2]![k]!;
  }

  let r1 = 0;
  let r2 = 0;
  let r3 = 0;

  // 主问题
  for (let n = 0; n < 3; n++) {
    const tab = series.main[n]!;
    let s = 0;
    for (let i = 0; i < tab.length; i += 5) {
      let y = 0;
      for (let k = 0; k < 5; k++) {
        y +=
          (tab[i]! * del[0][k]! +
            tab[i + 1]! * del[1][k]! +
            tab[i + 2]! * del[2][k]! +
            tab[i + 3]! * del[3][k]!) *
          tp[k]!;
      }
      if (n === 2) y += Math.PI / 2; // 距离项是余弦
      s += tab[i + 4]! * Math.sin(y % TAU);
    }
    if (n === 0) r1 += s;
    else if (n === 1) r2 += s;
    else r3 += s;
  }

  // 地球形状 / 潮汐 / 相对论 / 太阳偏心率
  {
    const zeta = [c.w[0]![0]!, c.w[0]![1]! + c.preces];
    const tab = series.other;
    for (let i = 0; i < tab.length; i += 9) {
      let y = tab[i + 6]!;
      for (let k = 0; k < 2; k++) {
        y +=
          (tab[i + 1]! * zeta[k]! +
            tab[i + 2]! * del[0][k]! +
            tab[i + 3]! * del[1][k]! +
            tab[i + 4]! * del[2][k]! +
            tab[i + 5]! * del[3][k]!) *
          tp[k]!;
      }
      const term = tab[i + 7]! * tp[tab[i + 8]!]! * Math.sin(y % TAU);
      const iv = tab[i]!;
      if (iv === 1) r1 += term;
      else if (iv === 2) r2 += term;
      else r3 += term;
    }
  }

  // 行星摄动
  {
    const tab = series.planetary;
    for (let i = 0; i < tab.length; i += 16) {
      let y = tab[i + 12]!;
      if (tab[i + 14] === 1) {
        for (let k = 0; k < 2; k++) {
          let a =
            (tab[i + 9]! * del[0][k]! + tab[i + 10]! * del[2][k]! + tab[i + 11]! * del[3][k]!) *
            tp[k]!;
          for (let j = 0; j < 8; j++) a += tab[i + 1 + j]! * c.p[j]![k]! * tp[k]!;
          y += a;
        }
      } else {
        for (let k = 0; k < 2; k++) {
          let a = 0;
          for (let j = 0; j < 4; j++) a += tab[i + 8 + j]! * del[j]![k]! * tp[k]!;
          for (let j = 0; j < 7; j++) a += tab[i + 1 + j]! * c.p[j]![k]! * tp[k]!;
          y += a;
        }
      }
      const term = tab[i + 13]! * tp[tab[i + 15]!]! * Math.sin(y % TAU);
      const iv = tab[i]!;
      if (iv === 1) r1 += term;
      else if (iv === 2) r2 += term;
      else r3 += term;
    }
  }

  return [r1, r2, r3];
}

/** 月球地心球坐标（J2000 平动黄道）：经度、纬度（弧度），距离（km）。 */
export function elpToSpherical(
  sums: [number, number, number],
  t: number,
): { lon: number; lat: number; dist: number } {
  const c = requireTables().elp.constants;
  const lon = (sums[0] / RAD + polyVal(c.w[0]!, t)) % TAU;
  return { lon: lon < 0 ? lon + TAU : lon, lat: sums[1] / RAD, dist: sums[2] * (c.a0 / c.ath) };
}

/** 把 J2000 平动黄道（瞬时黄道经 p、q 旋转）的球坐标变成直角坐标（km）。 */
export function elpToRectangular(lon: number, lat: number, dist: number, t: number): Vec3 {
  const cb = Math.cos(lat);
  let x1 = dist * cb;
  const x2 = x1 * Math.sin(lon);
  x1 *= Math.cos(lon);
  const x3 = dist * Math.sin(lat);

  const { rotP, rotQ } = requireTables().elp.constants;
  const pw0 = polyVal(rotP, t) * t;
  const qw0 = polyVal(rotQ, t) * t;
  const ra = 2 * Math.sqrt(1 - pw0 * pw0 - qw0 * qw0);
  const pwqw = 2 * pw0 * qw0;
  const pw2 = 1 - 2 * pw0 * pw0;
  const qw2 = 1 - 2 * qw0 * qw0;
  const pw = pw0 * ra;
  const qw = qw0 * ra;
  return [
    pw2 * x1 + pwqw * x2 + pw * x3,
    pwqw * x1 + qw2 * x2 - qw * x3,
    -pw * x1 + qw * x2 + (pw2 + qw2 - 1) * x3,
  ];
}

/** 月球地心直角坐标（km，J2000 平动黄道与惯性春分点）。 @param jdTdb TDB 儒略日 */
export function moonGeocentric(jdTdb: number): Vec3 {
  const t = (jdTdb - ELP_T0) / 36525;
  const s = elpToSpherical(elpSum(elpSeries(), jdTdb), t);
  return elpToRectangular(s.lon, s.lat, s.dist, t);
}

/** 月球地心球坐标。 @param jdTdb TDB 儒略日 */
export function moonSpherical(jdTdb: number): { lon: number; lat: number; dist: number } {
  return elpToSpherical(elpSum(elpSeries(), jdTdb), (jdTdb - ELP_T0) / 36525);
}
