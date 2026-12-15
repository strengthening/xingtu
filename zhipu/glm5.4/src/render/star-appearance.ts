// 恒星的外观：由（含消光的）星等得到精灵尺寸、亮度与光晕强度。JS 与 GLSL 两份实现必须保持一致
// （src/render/shaders.ts 里的 starVertexGpu / starVertexPoints）。
//
// 亮度：人眼与显示器的动态范围远小于恒星的亮度范围（−1.5 到 13 等相差 10⁵ 倍），用压缩响应
//   核心 I = INTENSITY_GAIN · 10^(−0.4·INTENSITY_EXP·(m − MAG_REFERENCE))
// 以自然夜天亮度为单位：6.5 等星（暗夜肉眼极限）的核心亮度是夜空的 INTENSITY_GAIN 倍，12.5 等约 0.63 倍，
// 亮星的核心经色调映射后饱和为白色。亮星另加光晕：振幅 A = HALO_GAIN · clamp(0.125 − 0.1 (m − 6.5), 0, 0.8)，
// 它不随核心亮度无限增长，所以光晕保持恒星的颜色（参宿四的橙色晕、参宿七的蓝色晕），范围随亮度扩大。
// 核心尺寸随亮度缓慢增长；最暗的星保持约 1 像素的点。

export interface StarAppearance {
  /** 核心半径（CSS 像素） */
  size: number;
  /** 核心的线性亮度（自然夜天亮度单位） */
  intensity: number;
  /** 光晕的线性振幅（自然夜天亮度单位），0 = 无光晕 */
  halo: number;
  /** 光晕相对振幅（0–0.8），决定精灵大小 */
  haloRelative: number;
}

/** 参考星等：亮度的单位点。 */
export const MAG_REFERENCE = 6.5;
/** 参考星等恒星的亮度（自然夜天亮度的倍数）。 */
export const INTENSITY_GAIN = 32;
/** 亮度响应指数（≈ 0.45：人眼感觉的压缩，使 6.5–12.5 等都可见而亮星中心饱和）。 */
export const INTENSITY_EXP = 0.45;
/** 核心半径：SIZE_BASE_PX × 10^(−0.4·SIZE_EXP·(m − MAG_REFERENCE))。 */
export const SIZE_BASE_PX = 1.1;
export const SIZE_EXP = 0.18;
export const MIN_SIZE_PX = 0.6;
export const MAX_HALO = 0.8;
/** 光晕相对振幅在参考星等处的值与随星等的增长率。 */
const HALO_AT_REFERENCE = 0.125;
const HALO_SLOPE = 0.1;
/** 光晕振幅的总体倍率（自然夜天亮度单位）。 */
export const HALO_GAIN = 20;
/** 精灵半宽 = 核心半径 × (1 + HALO_EXTENT × 光晕相对振幅)。 */
export const HALO_EXTENT = 4;

export function starAppearance(mag: number, extinctionMag = 0): StarAppearance {
  const m = mag + extinctionMag;
  const flux = 10 ** (-0.4 * (m - MAG_REFERENCE));
  const haloRel = Math.max(
    0,
    Math.min(MAX_HALO, HALO_AT_REFERENCE - HALO_SLOPE * (m - MAG_REFERENCE)),
  );
  return {
    size: Math.max(MIN_SIZE_PX, SIZE_BASE_PX * flux ** SIZE_EXP),
    intensity: INTENSITY_GAIN * flux ** INTENSITY_EXP,
    halo: HALO_GAIN * haloRel,
    haloRelative: haloRel,
  };
}

/** 核心 σ 与像素下限（设备像素）：σ = 0.4 时 2πσ² ≈ 1，最小精灵的中心像素亮度正好等于核心亮度。 */
export const SIGMA_RATIO = 0.6;
export const SIGMA_MIN_PX = 0.4;

/** 核心 σ（设备像素）。 */
export function coreSigmaPx(sizeCss: number, dpr: number): number {
  return Math.max(SIGMA_MIN_PX, SIGMA_RATIO * sizeCss * dpr);
}

/** 精灵半宽（设备像素）：容纳光晕，且至少覆盖核心的 ±3σ 加半个像素。 */
export function spriteHalfPx(a: StarAppearance, dpr: number): number {
  const size = a.size * dpr;
  return Math.max(size * (1 + HALO_EXTENT * a.haloRelative), 3 * coreSigmaPx(a.size, dpr) + 0.5);
}

/** 消光后的星等增量：按真高度角的简单大气质量（Kasten & Young，与 GLSL 一致）。 */
export function quickExtinction(sinAlt: number, k: number): number {
  if (k <= 0) return 0;
  const h = Math.max(0, Math.asin(Math.min(1, Math.max(-1, sinAlt)))) * (180 / Math.PI);
  const x = Math.max(1, 1 / (Math.sin((h * Math.PI) / 180) + 0.50572 * (h + 6.07995) ** -1.6364));
  return k * x;
}
