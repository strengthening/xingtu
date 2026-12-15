// 大气模型：折射、大气质量、消光，以及天光（自然夜天光 + 月光 + 晨昏蒙影）的亮度估计。
//
// 折射用 Bennett（1982）公式并按气压、气温缩放，地平以上精度约 0.02′；
// 大气质量用 Kasten & Young（1989）。
// 天光亮度是一个面向显示的简化模型（不是 Krisciunas & Schaefer 1991 的完整模型）：
//   自然夜天光   21.7 等/平方角秒（天顶），向地平方向随大气质量缓慢变亮；
//   月光         ∝ 月相被照比例 · 月光消光 · 视线方向散射柱 · 散射相函数（双 Henyey–Greenstein），
//                归一化到“满月在天顶、距月 90°、消光 0.2 等/大气质量”时 18.3 等/平方角秒；
//   晨昏蒙影     随太阳高度角的经验曲线，向太阳一侧与地平方向更亮。
// 用户界面的“大气”控制最终只是缩放这些量，见 README 的精度说明。

import { LUMINANCE_PER_MAG0 } from './constants.ts';
import { type Vec3 } from './vector.ts';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

export interface AtmosphereConfig {
  /** 气压（毫巴） */
  pressureMbar: number;
  /** 气温（°C） */
  temperatureC: number;
  /** 天顶消光系数（V 波段，星等/大气质量）。晴朗海平面约 0.2，高原更好 */
  extinction: number;
  /** 天光亮度倍率（1 = 模型值；0 = 完全关闭天光） */
  skyGlowScale: number;
}

export const DEFAULT_ATMOSPHERE: AtmosphereConfig = {
  pressureMbar: 1010,
  temperatureC: 10,
  extinction: 0.2,
  skyGlowScale: 1,
};

/** 自然夜天光在天顶的亮度（cd/m²），21.7 等/平方角秒。 */
export const NATURAL_SKY_LUMINANCE = LUMINANCE_PER_MAG0 * 10 ** (-0.4 * 21.7);
/**
 * 满月在天顶、距月 90°、消光 0.2 等/大气质量时天光总亮度（cd/m²），18.3 等/平方角秒。
 * 归一化时扣掉自然夜天光与天顶方向的月光消光，得到“未消光的满月月光”基准亮度。
 */
export const MOON_GLOW_LUMINANCE =
  (LUMINANCE_PER_MAG0 * 10 ** (-0.4 * 18.3) - NATURAL_SKY_LUMINANCE) / 10 ** (-0.4 * 0.2);

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/** 气压气温对折射的缩放因子（1010 毫巴、10 °C 时为 1）。 */
export function refractionScalePt(pressureMbar: number, temperatureC: number): number {
  return (pressureMbar / 1010) * (283 / (273 + temperatureC));
}

function refractionScale(cfg: AtmosphereConfig): number {
  return refractionScalePt(cfg.pressureMbar, cfg.temperatureC);
}

/**
 * 由“视高度角”（已含折射）求折射量（弧度）。Bennett (1982)。
 * 低于 −1° 时按 −1° 取值（公式在此已不准，而且地平线以下本就被地面遮挡）。
 */
export function refractionFromApparent(
  hApparent: number,
  cfg: AtmosphereConfig = DEFAULT_ATMOSPHERE,
): number {
  const h = clamp(hApparent / DEG, -1, 90);
  const rArcmin = 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG);
  return (rArcmin / 60) * DEG * refractionScale(cfg);
}

/** 由真高度角求折射量（弧度）：解 h_app = h_true + R(h_app)，不动点迭代到收敛。 */
export function refraction(hTrue: number, cfg: AtmosphereConfig = DEFAULT_ATMOSPHERE): number {
  let r = refractionFromApparent(hTrue, cfg);
  for (let i = 0; i < 20; i++) {
    const next = refractionFromApparent(hTrue + r, cfg);
    if (Math.abs(next - r) < 1e-12) return next;
    r = next;
  }
  return r;
}

/** 真高度角 → 视高度角。 */
export function refractedAltitude(
  hTrue: number,
  cfg: AtmosphereConfig = DEFAULT_ATMOSPHERE,
): number {
  return hTrue + refraction(hTrue, cfg);
}

/** 视高度角 → 真高度角。Bennett 公式的自变量就是视高度角，无需迭代。 */
export function trueAltitude(
  hApparent: number,
  cfg: AtmosphereConfig = DEFAULT_ATMOSPHERE,
): number {
  return hApparent - refractionFromApparent(hApparent, cfg);
}

/** 大气质量（Kasten & Young 1989），由视高度角计算；地平以下按 0° 取值，天顶取 1。 */
export function airmass(hApparent: number): number {
  const h = clamp(hApparent / DEG, 0, 90);
  return Math.max(1, 1 / (Math.sin(h * DEG) + 0.50572 * (h + 6.07995) ** -1.6364));
}

/**
 * 地平系方向的大气折射（真位置 → 视位置）。真高度角 −28′（视地平）处的点被抬到视高度角 0；
 * 地平以下按连续的方式逐渐撤去折射量（−1° 以下到 −3° 线性衰减到 0）。
 */
export function refractedDirection(dir: Vec3, cfg: AtmosphereConfig = DEFAULT_ATMOSPHERE): Vec3 {
  const alt = Math.asin(Math.max(-1, Math.min(1, dir[1])));
  const az = Math.atan2(dir[2], dir[0]);
  let r = refraction(Math.max(alt, -DEG), cfg);
  if (alt < -DEG) r *= Math.max(0, 1 - (-DEG - alt) / (2 * DEG));
  const h = alt + r;
  const cosH = Math.cos(h);
  return [cosH * Math.cos(az), Math.sin(h), cosH * Math.sin(az)];
}

/** 消光（星等）：真高度角处穿过的大气造成的星等增量。 */
export function extinctionMagnitudes(
  hTrue: number,
  cfg: AtmosphereConfig = DEFAULT_ATMOSPHERE,
): number {
  return cfg.extinction * airmass(refractedAltitude(hTrue, cfg));
}

/** 星等 → 相对光通量。 */
export const magToFlux = (m: number): number => 10 ** (-0.4 * m);

export interface SkyConditions {
  /** 太阳真高度角（弧度） */
  sunAlt: number;
  /** 月亮真高度角（弧度）；在地平以下时按无月光处理 */
  moonAlt: number;
  /** 月亮被照亮的比例 0–1 */
  moonIlluminated: number;
}

export interface SkyBrightness {
  /** 亮度（cd/m²） */
  luminance: number;
  /** 线性 RGB 颜色倍率（各分量 ≤ 1），乘以亮度得到三通道线性辐射值 */
  color: readonly [number, number, number];
  /** 等/平方角秒 */
  magPerArcsec2: number;
}

/**
 * 双 Henyey–Greenstein 散射相函数，归一化到 ρ = 90° 处为 1；峰值（朝向月亮方向）封顶为
 * SCATTERING_PHASE_MAX。纯 HG(0.8) 在月亮近旁（ρ → 0）会到 60 以上，整个小视场都会被冲成白色，
 * 封顶后月亮周围是一圈渐弱的光晕而不是一片白。
 */
export const SCATTERING_PHASE_MAX = 12;

export function scatteringPhase(rho: number): number {
  const hg = (g: number, cosT: number): number =>
    (1 - g * g) / (4 * Math.PI * (1 + g * g - 2 * g * cosT) ** 1.5);
  const f = (c: number): number => 0.5 * hg(0.8, c) + 0.5 * hg(-0.5, c);
  return Math.min(SCATTERING_PHASE_MAX, f(Math.cos(rho)) / f(0));
}

/** 太阳高度角（度）→ 天顶相对自然夜天光的亮度比的对数。经验曲线，见文件头。 */
function twilightLogRatio(sunAltDeg: number): number {
  if (sunAltDeg >= 0) return 7.34 + 0.006 * sunAltDeg;
  if (sunAltDeg >= -14) return 0.0413 * sunAltDeg * sunAltDeg + 1.081 * sunAltDeg + 7.34;
  if (sunAltDeg >= -18) return (0.3 * (sunAltDeg + 18)) / 4;
  return 0;
}

/**
 * 天光亮度。alt 为视线方向的高度角，rhoSun / rhoMoon 为视线方向与太阳 / 月亮的角距（弧度）。
 */
export function skyBrightness(
  alt: number,
  rhoSun: number,
  rhoMoon: number,
  cond: SkyConditions,
  cfg: AtmosphereConfig = DEFAULT_ATMOSPHERE,
): SkyBrightness {
  const k = cfg.extinction;
  const x = airmass(alt);
  const lum = (mag: number): number => LUMINANCE_PER_MAG0 * 10 ** (-0.4 * mag);

  // 自然夜天光：随大气质量略增
  const natural = lum(21.7) * (0.7 + 0.3 * x);

  // 月光
  let moon = 0;
  const moonUp = clamp(cond.moonAlt / DEG, -1, 90) >= -0.5;
  if (moonUp && cond.moonIlluminated > 0) {
    const xm = airmass(Math.max(cond.moonAlt, 0));
    // 视线方向散射柱，天顶为 1（k → 0 时极限为大气质量 x，直接相除会得到 0/0）
    const scatter = k > 1e-6 ? (1 - 10 ** (-0.4 * k * x)) / (1 - 10 ** (-0.4 * k)) : x;
    moon =
      MOON_GLOW_LUMINANCE *
      cond.moonIlluminated *
      10 ** (-0.4 * k * xm) *
      scatter *
      scatteringPhase(rhoMoon);
  }

  // 晨昏蒙影与白昼：在天顶、距太阳 90° 处，亮度相对自然夜天光抬高 twilightRatio 倍；
  // 向太阳一侧与地平方向再增强。只加“超出自然夜天光的部分”，夜里（ratio = 1）该项为零。
  const sunAltDeg = cond.sunAlt / DEG;
  const twilightRatio = 10 ** twilightLogRatio(sunAltDeg);
  const towardSun = 1 + 2 * Math.exp(-rhoSun / (40 * DEG));
  const horizonBoost = 1.12 / (Math.sin(clamp(alt, 0, Math.PI / 2)) + 0.12);
  const twilight = lum(21.7) * (twilightRatio - 1) * towardSun * horizonBoost;

  const total = natural + moon + twilight;

  // 颜色：夜/月光偏蓝，晨昏蒙影偏暖，白昼为天空蓝
  const daylight = clamp((Math.log10(twilightRatio) - 1) / 5, 0, 1); // 0 夜 → 1 昼
  const warm =
    clamp(1 - daylight, 0, 1) *
    clamp((Math.log10(twilightRatio) - 0.5) / 4, 0, 1) *
    clamp((towardSun - 1) / 2, 0, 1);
  const nightColor: readonly [number, number, number] = [0.72, 0.82, 1.0];
  const dayColor: readonly [number, number, number] = [0.42, 0.64, 1.0];
  const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
  const color = [
    mix(mix(nightColor[0], 1.0, warm), dayColor[0], daylight),
    mix(mix(nightColor[1], 0.8, warm), dayColor[1], daylight),
    mix(nightColor[2], dayColor[2], daylight),
  ] as const;

  const luminance = total * cfg.skyGlowScale;
  return { luminance, color, magPerArcsec2: -2.5 * Math.log10(luminance / LUMINANCE_PER_MAG0) };
}

/** 等/平方角秒 ↔ cd/m²。 */
export const luminanceFromMagnitude = (magPerArcsec2: number): number =>
  LUMINANCE_PER_MAG0 * 10 ** (-0.4 * magPerArcsec2);

export { TAU };
