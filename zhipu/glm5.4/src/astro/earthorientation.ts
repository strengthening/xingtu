// 地球定向：IAU 2006 岁差 + IAU 2000A 章动、格林尼治恒星时。
//
// 实现与 SOFA/ERFA 的同名函数逐式对应（erfaPfw06、erfaNut00a、erfaNut06a、
// eraFw2m、eraPnm06a、eraGmst82），系数来自 ERFA 源码并由
// scripts/build-tables.ts 机械抽取到 data/build/web/tables/（见 tables.ts），
// 运行时经 requireTables() 取用，因此可以直接拿 ERFA 的官方测试向量来验证。
//
// 坐标系约定（与 SOFA 一致）：
//   GCRS   地心天球参考系（与 ICRS 轴向一致）
//   真赤道-真春分点（日期）：npbMatrix 把 GCRS 向量变到该参考系
//   旋转矩阵 r 满足 v(新系) = r · v(旧系)

import { type Mat3, mat3Mul, rotX, rotZ } from './vector.ts';
import { type NutationArgName, NUTATION_ARGS, requireTables } from './tables.ts';

export const DAS2R = Math.PI / 648000; // 角秒 → 弧度
export const D2PI = Math.PI * 2;
export const DD2R = Math.PI / 180;
const DJ00 = 2451545.0;
const DJC = 36525;
const DAYSEC = 86400;

/** Horner 法求多项式（系数按 t 升幂）。 */
export function polyVal(p: ArrayLike<number>, t: number): number {
  let r = 0;
  for (let i = p.length - 1; i >= 0; i--) r = r * t + p[i]!;
  return r;
}

/** 归一化到 [0, 2π)。 */
export function anp(a: number): number {
  const w = a % D2PI;
  return w >= 0 ? w : w + D2PI;
}

/** 归一化到 (−π, π]。 */
export function anpm(a: number): number {
  const w = anp(a);
  return w >= Math.PI ? w - D2PI : w;
}

/** 两部分儒略日 → 自 J2000 的儒略世纪数（与 ERFA 相同的写法以保留精度）。 */
export function centuries(date1: number, date2: number): number {
  return (date1 - DJ00 + date2) / DJC;
}

export type { NutationArgName };
export type NutationArgs = Record<NutationArgName, number>;

/** IAU 2000A 章动用到的全部基本辐角（弧度，已归一化）。 */
export function nutationArgs(t: number): NutationArgs {
  const { argPolys } = requireTables().earthOrientation;
  const out = {} as NutationArgs;
  for (const k of NUTATION_ARGS) {
    out[k] = anp(polyVal(argPolys[k], t));
  }
  return out;
}

/** IAU 2000A 日月章动 + 行星章动（弧度）。 */
export function nut00a(
  t: number,
  args: NutationArgs = nutationArgs(t),
): { dpsi: number; deps: number } {
  const { nutLs: ls, nutPl: pl } = requireTables().earthOrientation;
  const u2r = DAS2R / 1e7;
  let dp = 0;
  let de = 0;
  for (let i = 0; i < ls.length; i += 11) {
    const arg =
      ls[i]! * args.l +
      ls[i + 1]! * args.lp +
      ls[i + 2]! * args.f +
      ls[i + 3]! * args.d +
      ls[i + 4]! * args.om;
    const s = Math.sin(arg);
    const c = Math.cos(arg);
    dp += (ls[i + 5]! + ls[i + 6]! * t) * s + ls[i + 7]! * c;
    de += (ls[i + 8]! + ls[i + 9]! * t) * c + ls[i + 10]! * s;
  }
  const dpsils = dp * u2r;
  const depsls = de * u2r;

  dp = 0;
  de = 0;
  // 行星项的辐角：l F D Ω + 八个行星平黄经 + 总岁差（ERFA 用的是与日月项相同的 el、f、d、om）
  for (let i = 0; i < pl.length; i += 17) {
    const arg =
      pl[i]! * args.l +
      pl[i + 1]! * args.f +
      pl[i + 2]! * args.d +
      pl[i + 3]! * args.om +
      pl[i + 4]! * args.me +
      pl[i + 5]! * args.ve +
      pl[i + 6]! * args.ea +
      pl[i + 7]! * args.ma +
      pl[i + 8]! * args.ju +
      pl[i + 9]! * args.sa +
      pl[i + 10]! * args.ur +
      pl[i + 11]! * args.ne +
      pl[i + 12]! * args.apa;
    const s = Math.sin(arg);
    const c = Math.cos(arg);
    dp += pl[i + 13]! * s + pl[i + 14]! * c;
    de += pl[i + 15]! * s + pl[i + 16]! * c;
  }
  return { dpsi: dpsils + dp * u2r, deps: depsls + de * u2r };
}

/** IAU 2006/2000A 章动（弧度）：在 IAU 2000A 结果上叠加 P03 修正。 */
export function nutation(t: number): { dpsi: number; deps: number } {
  const { dpsipi, fj2: f } = requireTables().earthOrientation.nutInfo;
  const fj2 = f * t;
  const { dpsi, deps } = nut00a(t);
  return { dpsi: dpsi + dpsi * (dpsipi + fj2), deps: deps + deps * fj2 };
}

export interface FwAngles {
  /** γ̄（弧度） */
  gamb: number;
  /** φ̄（弧度） */
  phib: number;
  /** ψ̄（弧度） */
  psib: number;
  /** εA 平交角（弧度） */
  epsa: number;
}

/** Fukushima-Williams 四个岁差角（IAU 2006，含框架偏差）。系数表已是弧度。 */
export function fwAngles(t: number): FwAngles {
  const { fwPolys: p } = requireTables().earthOrientation;
  return {
    gamb: polyVal(p.gamb, t),
    phib: polyVal(p.phib, t),
    psib: polyVal(p.psib, t),
    epsa: polyVal(p.epsa, t),
  };
}

/** IAU 2006 平交角（弧度）。 */
export function obliquity(t: number): number {
  return polyVal(requireTables().earthOrientation.fwPolys.epsa, t);
}

/**
 * 由四个 F-W 角构造矩阵，与 ERFA eraFw2m 逐式一致。
 * ERFA 的 eraRx(φ)/eraRz(ψ) 作用在矩阵上是“左乘一个被动的轴旋转”，换成 vector.ts 里
 * 主动旋转（旋转向量）的记号就是：r = Rx(ε)·Rz(ψ)·Rx(−φ̄)·Rz(−γ̄)。
 */
export function fw2m(gamb: number, phib: number, psi: number, eps: number): Mat3 {
  return mat3Mul(mat3Mul(mat3Mul(rotX(eps), rotZ(psi)), rotX(-phib)), rotZ(-gamb));
}

/**
 * 偏差-岁差-章动矩阵 NPB（IAU 2006/2000A）：
 *   v(真赤道与真春分点 of date) = NPB · v(GCRS)
 */
export function npbMatrix(t: number): Mat3 {
  const a = fwAngles(t);
  const n = nutation(t);
  return fw2m(a.gamb, a.phib, a.psib + n.dpsi, a.epsa + n.deps);
}

/** 仅偏差-岁差（平赤道与平春分点 of date）矩阵。 */
export function precessionBiasMatrix(t: number): Mat3 {
  const a = fwAngles(t);
  return fw2m(a.gamb, a.phib, a.psib, a.epsa);
}

/**
 * 格林尼治平恒星时（IAU 1982，弧度）。UT1 以两部分儒略日给出。
 * 与 ERFA eraGmst82 逐式一致。
 */
export function gmst82(dj1: number, dj2: number): number {
  const d1 = dj1 < dj2 ? dj1 : dj2;
  const d2 = dj1 < dj2 ? dj2 : dj1;
  const t = (d1 + (d2 - DJ00)) / DJC;
  const f = DAYSEC * ((d1 % 1) + (d2 % 1));
  const { a: ga, b, c, d } = requireTables().earthOrientation.gmst82;
  const a = ga - DAYSEC / 2;
  const seconds = a + (b + (c + d * t) * t) * t + f;
  return anp(seconds * (D2PI / DAYSEC));
}

/**
 * 地球自转角 ERA（弧度）。UT1 以两部分儒略日给出。
 * 与 ERFA eraEra00 逐式一致（IAU 2000 决议 B1.8 的定义式）。
 */
export function earthRotationAngle(dj1: number, dj2: number): number {
  const d1 = dj1 < dj2 ? dj1 : dj2;
  const d2 = dj1 < dj2 ? dj2 : dj1;
  const days = d1 + (d2 - DJ00);
  const f = (d1 % 1) + (d2 % 1);
  return anp(D2PI * (f + 0.779057273264 + 0.00273781191135448 * days));
}

/**
 * CIO 定位参数 s（弧度；IAU 2006，Lambert & Mathis 2009），与 ERFA eraS06 逐式一致。
 * x、y 为天球中间极 CIP 在 GCRS 中的坐标。
 */
export function cioLocator(t: number, x: number, y: number): number {
  const fa = [0, 0, 0, 0, 0, 0, 0, 0];
  const args = nutationArgs(t);
  fa[0] = args.l;
  fa[1] = args.lp;
  fa[2] = args.f;
  fa[3] = args.d;
  fa[4] = args.om;
  fa[5] = args.ve;
  fa[6] = args.ea;
  fa[7] = args.apa;
  const s06 = requireTables().earthOrientation.s06;
  const w = s06.sp.slice();
  for (let k = 0; k < 5; k++) {
    const tab = s06.terms[k]!;
    for (let i = 0; i < tab.length; i += 10) {
      let a = 0;
      for (let j = 0; j < 8; j++) a += tab[i + j]! * fa[j]!;
      w[k] = w[k]! + tab[i + 8]! * Math.sin(a) + tab[i + 9]! * Math.cos(a);
    }
  }
  const series =
    (w[0]! + (w[1]! + (w[2]! + (w[3]! + (w[4]! + w[5]! * t) * t) * t) * t) * t) * DAS2R;
  return series - (x * y) / 2;
}

/**
 * 原点方程 EO（弧度）。rnpb 为偏差-岁差-章动矩阵，s 为 CIO 定位参数。
 * 与 ERFA eraEors 逐式一致（Wallace & Capitaine 2006 式 16）；
 * 按该式的符号约定 GAST = ERA − EO（见 ERFA eraGst06）。
 */
export function equationOfOrigins(rnpb: Mat3, s: number): number {
  const x = rnpb[6]!;
  const ax = x / (1 + rnpb[8]!);
  const xs = 1 - ax * x;
  const ys = -ax * rnpb[7]!;
  const zs = -x;
  const p = rnpb[0]! * xs + rnpb[1]! * ys + rnpb[2]! * zs;
  const q = rnpb[3]! * xs + rnpb[4]! * ys + rnpb[5]! * zs;
  return p !== 0 || q !== 0 ? s - Math.atan2(q, p) : s;
}

/**
 * 格林尼治真恒星时 GAST = ERA − EO（弧度），与 ERFA eraGst06/eraGst06a 逐式一致：
 * 采用 IAU 2006/2000A 岁差章动与 CIO 定位参数，与 npbMatrix 的真赤道-真春分点参考系自洽。
 * UT1、TT 均以儒略日给出。
 */
export function gast(jdUt1: number, jdTt: number): number {
  const ut1 = Math.floor(jdUt1);
  const tt = Math.floor(jdTt);
  return gast06a(ut1, jdUt1 - ut1, tt, jdTt - tt);
}

/** 两部分儒略日版本（ERFA eraGst06a 的签名），用于与官方测试向量逐位对比。 */
export function gast06a(ut11: number, ut12: number, tt1: number, tt2: number): number {
  const t = centuries(tt1, tt2);
  const r = npbMatrix(t);
  const s = cioLocator(t, r[6], r[7]);
  return anp(earthRotationAngle(ut11, ut12) - equationOfOrigins(r, s));
}
