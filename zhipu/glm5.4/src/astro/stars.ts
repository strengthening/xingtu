// 恒星视位置：自行、周年视差、（周年 + 周日）光行差，再到真赤道-真春分点与地平坐标。
//
// 星表（Hipparcos / Tycho-2，ICRS）给出的是历元时刻的天测量方向及其变化率（自行）。
// 因此把它外推到另一时刻时，直接沿自行方向外推即可，光行时已含在历元位置与自行里；
// 这里额外做的只是：按质心速度做三维外推（含距离变化带来的二阶项）、
// 用观测者的质心位置做周年视差、用观测者的质心速度做光行差。
//
// 不含：太阳引力光线偏转（< 0.02″）、GCRS 度规的 ρ⁻¹ 项（µas 量级）。

import {
  type Vec3,
  addScaled,
  dirFromRaDec,
  dot,
  mat3Apply,
  normalize,
  scale,
  tangentFrame,
} from './vector.ts';
import {
  C_AU_PER_DAY,
  C_AU_PER_YEAR,
  KMS_TO_AU_PER_YEAR,
  MAS_PER_RAD,
  SUN_LIGHT_DEFLECTION_AU,
} from './constants.ts';
import { anp, type Horizontal, type SiteState } from './observer.ts';

/** 星表天测参数。角度为弧度，自行单位 mas/年，视差 mas。 */
export interface StarAstro {
  /** ICRS 赤经（历元） */
  ra: number;
  /** ICRS 赤纬（历元） */
  dec: number;
  /** 赤经自行 μα* = dα/dt·cos δ（mas/年） */
  pmRa: number;
  /** 赤纬自行（mas/年） */
  pmDec: number;
  /** 视差（mas）；≤ 0 视为无穷远 */
  parallax: number;
  /** 视向速度（km/s，离开为正）；未知时取 0 */
  radialVelocity: number;
  /** 历元（儒略年，如 1991.25、2000.0） */
  epoch: number;
}

/**
 * 光行差（狭义相对论的精确形式）。
 * @param n 来光方向（单位向量，自观测者指向光源，GCRS/ICRS 轴向）
 * @param vel 观测者速度（AU/天）
 * @returns 视方向
 */
export function aberrate(n: Vec3, vel: Vec3): Vec3 {
  const beta = scale(vel, 1 / C_AU_PER_DAY);
  const b2 = dot(beta, beta);
  const gamma = 1 / Math.sqrt(1 - b2);
  const bn = dot(beta, n);
  // n' = [n/γ + β + (γ/(γ+1))(β·n)β] / (1 + β·n)；分母为正，归一化即可
  return normalize(
    addScaled(addScaled(scale(n, 1 / gamma), beta, 1), beta, (gamma / (gamma + 1)) * bn),
  );
}

/**
 * 太阳引力造成的光线偏转（一阶，仅太阳；ERFA ab 之前的 ld 一级近似）。
 * 位移方向背离太阳，量值 (4GM/c²)·(1 + cosψ)/(2·D·sinψ)，ψ 为视线与太阳的夹角：
 * ψ = 90° 时 4 mas，ψ = 30° 时 16 mas，太阳边缘 1.75″。
 * @param n 来光方向（单位向量）
 * @param obsPos 观测者质心位置（AU）
 * @param sunPos 太阳质心位置（AU）
 */
export function deflectBySun(n: Vec3, obsPos: Vec3, sunPos: Vec3): Vec3 {
  const s: Vec3 = [sunPos[0]! - obsPos[0]!, sunPos[1]! - obsPos[1]!, sunPos[2]! - obsPos[2]!];
  const d = Math.hypot(s[0]!, s[1]!, s[2]!);
  if (d < 1e-9) return n;
  const su = scale(s, 1 / d);
  const c = dot(n, su);
  const sin2 = 1 - c * c;
  if (sin2 < 1e-6) return n; // 距太阳 < 0.06°：一阶公式失效（白天也看不到）
  const k = ((SUN_LIGHT_DEFLECTION_AU / d) * (1 + c)) / (2 * sin2);
  return normalize(addScaled(n, addScaled(n, su, -c), k));
}

/**
 * 恒星在时刻 t 的视方向（GCRS 轴向，未做岁差章动）：自行（含光行时与透视加速）→ 周年视差
 * → 太阳引力偏转 → 周年与周日光行差。
 *
 * @param star 星表参数
 * @param yearsJ2000 TT 自 J2000 的儒略年数
 * @param obsPos 观测者的质心位置（AU）
 * @param obsVel 观测者的质心速度（AU/天，含周日自转）
 * @param sunPos 太阳的质心位置（AU）；省略时取质心（与太阳相差 < 0.01 AU，对偏转无影响）
 */
export function starApparentGcrs(
  star: StarAstro,
  yearsJ2000: number,
  obsPos: Vec3,
  obsVel: Vec3,
  sunPos: Vec3 = [0, 0, 0],
): Vec3 {
  const dt = yearsJ2000 - (star.epoch - 2000);
  const u0 = dirFromRaDec(star.ra, star.dec);
  const { u: east, v: north } = tangentFrame(u0);
  const pmRa = star.pmRa / MAS_PER_RAD; // rad/年（已是 μα*）
  const pmDec = star.pmDec / MAS_PER_RAD;

  let n: Vec3;
  if (star.parallax > 1e-4) {
    // 距离与空间速度（AU、AU/年）。观测到的自行是“接收时刻”的角速度：光行时随距离变化
    // （dτ/dt = V_r/c）会使它比几何角速度快或慢 (1 − V_r/c) 倍，反推质心速度时要除掉这个因子
    // （ERFA starpv 的相对论修正；对巴纳德星约 3.7e-4，60 年外推差 0.2″）。
    const d = MAS_PER_RAD / star.parallax;
    const vRadial = star.radialVelocity * KMS_TO_AU_PER_YEAR;
    const doppler = 1 - vRadial / C_AU_PER_YEAR;
    const v: Vec3 = scale(
      addScaled(addScaled(scale(east, d * pmRa), north, d * pmDec), u0, vRadial),
      1 / doppler,
    );
    // 历元方向指向的是 t0 − τ0 时刻发出的光，因此历元时星的位置是 d·u0，
    // 之后沿直线运动；观测时刻 t 收到的光发出于 t − τ。
    const tau0 = d / C_AU_PER_YEAR;
    let tau = tau0;
    for (let i = 0; i < 3; i++) {
      const emitted = addScaled([d * u0[0], d * u0[1], d * u0[2]], v, dt - tau + tau0);
      tau =
        Math.hypot(emitted[0] - obsPos[0], emitted[1] - obsPos[1], emitted[2] - obsPos[2]) /
        C_AU_PER_YEAR;
    }
    const emitted = addScaled([d * u0[0], d * u0[1], d * u0[2]], v, dt - tau + tau0);
    n = normalize([emitted[0] - obsPos[0], emitted[1] - obsPos[1], emitted[2] - obsPos[2]]);
  } else {
    // 距离未知：只做自行外推与光行差，无周年视差
    const mu = Math.hypot(pmRa, pmDec);
    const theta = mu * dt;
    if (mu === 0) {
      n = u0;
    } else {
      const dir = addScaled(scale(east, pmRa / mu), north, pmDec / mu);
      // 沿过 u0 的大圆移动 θ：一阶外推的精确化，对大自行星（如巴纳德星）误差 < 1″/世纪
      n = normalize(addScaled(scale(u0, Math.cos(theta)), dir, Math.sin(theta)));
    }
  }
  return aberrate(deflectBySun(n, obsPos, sunPos), obsVel);
}

/** 恒星视方向 → 地平坐标（真高度角与方位角，未含大气折射）。 */
export function starHorizontal(site: SiteState, star: StarAstro): Horizontal {
  const gcrs = starApparentGcrs(
    star,
    site.time.yearsJ2000,
    site.posBary,
    site.velBary,
    site.sunBaryPos,
  );
  const dir = mat3Apply(site.gcrsToHorizon, gcrs);
  return {
    alt: Math.asin(Math.max(-1, Math.min(1, dir[1]!))),
    az: anp(Math.atan2(dir[2]!, dir[0]!)),
    dir,
  };
}

/**
 * 渲染用的近似（与逐星精确计算相差 < 0.005″，近距离大自行星的透视加速除外）：自行沿大圆移动、周年视差取一阶切平面位移、
 * 光行差取一阶。供 GPU 侧逐星计算，结果在 ICRS 轴向上。
 * @param obsPos 观测者的质心位置（AU）
 * @param vel 观测者速度（AU/天）
 * @param sunPos 太阳的质心位置（AU）
 */
export function starApparentApprox(
  star: StarAstro,
  yearsJ2000: number,
  obsPos: Vec3,
  vel: Vec3,
  sunPos: Vec3 = [0, 0, 0],
): Vec3 {
  const beta = scale(vel, 1 / C_AU_PER_DAY);
  const dt = yearsJ2000 - (star.epoch - 2000);
  const u0 = dirFromRaDec(star.ra, star.dec);
  const { u: east, v: north } = tangentFrame(u0);
  const pmRa = star.pmRa / MAS_PER_RAD;
  const pmDec = star.pmDec / MAS_PER_RAD;
  const mu = Math.hypot(pmRa, pmDec);
  let n: Vec3 = u0;
  if (mu > 0) {
    const dir = addScaled(scale(east, pmRa / mu), north, pmDec / mu);
    const theta = mu * dt;
    n = normalize(addScaled(scale(u0, Math.cos(theta)), dir, Math.sin(theta)));
  }
  if (star.parallax > 1e-4) {
    // Δn = −ϖ·E⊥
    const parallax = star.parallax / MAS_PER_RAD;
    const eDot = dot(obsPos, n);
    n = normalize(addScaled(n, addScaled(obsPos, n, -eDot), -parallax));
  }
  n = deflectBySun(n, obsPos, sunPos);
  // 一阶光行差：Δn = β − (β·n)n
  const bn = dot(beta, n);
  return normalize(addScaled(n, addScaled(beta, n, -bn), 1));
}
