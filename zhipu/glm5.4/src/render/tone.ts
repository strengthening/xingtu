// 色调映射与曝光：HDR 缓冲里是线性亮度（天光用 cd/m²，恒星用“自然夜天亮度”为单位），
// 显示值 = 1 − exp(−曝光·亮度)。曝光随天光亮度做部分自适应：
//   E = DARK_DISPLAY / L_night · (Y_sky / L_night)^(ADAPT − 1)，0 < ADAPT < 1
// Y_sky = L_night 时夜空正好显示为 DARK_DISPLAY（深蓝灰）；天光变亮时显示亮度按 ADAPT 次幂上升，
// 不会像完全自动曝光那样把白昼天空压成中灰，也不会像固定曝光那样让晨昏蒙影一片惨白。
// 恒星的亮度以 L_night 为单位标定，写入 HDR 缓冲时预先补偿曝光的自适应（starLuminanceScale）：
// 亮星在月光下依然明亮，而暗星因为叠加在更亮的背景上、对比度下降而淡出——与肉眼一致。

import { NATURAL_SKY_LUMINANCE } from '@/astro/atmosphere.ts';

/** 夜空在屏幕上的显示值（线性）。 */
export const DARK_DISPLAY = 0.035;
/** 自适应指数：0 = 固定曝光，1 = 完全自动曝光。 */
export const SKY_ADAPTATION = 0.28;

export function exposureForSkyLuminance(skyLuminance: number): number {
  const y = Math.max(skyLuminance, NATURAL_SKY_LUMINANCE * 1e-3);
  const ratio = y / NATURAL_SKY_LUMINANCE;
  return (DARK_DISPLAY / NATURAL_SKY_LUMINANCE) * ratio ** (SKY_ADAPTATION - 1);
}

/**
 * 恒星对“天光变亮”的补偿比例：0 = 完全跟着曝光变暗（满月下亮星也变得很暗），
 * 1 = 完全不随天光变化。取 1：恒星的显示亮度只取决于自身强度，天光变亮时暗星靠
 * “星等上限随天光下降”（planetarium.ts）淡出，而不是整体变暗——与肉眼所见一致。
 */
export const STAR_SKY_COMPENSATION = 1;

/**
 * 恒星强度（以 L_night 为单位）→ HDR 缓冲里的亮度（cd/m²）所乘的系数。
 * 部分补偿曝光随天光的自适应：自然夜空下 starLuminanceScale · exposure = DARK_DISPLAY；
 * 天光变亮 R 倍时恒星的显示亮度只按 R^(−(1−ADAPT)·(1−补偿)) 变暗。
 */
export function starLuminanceScale(skyLuminance: number): number {
  const ratio = Math.max(skyLuminance, NATURAL_SKY_LUMINANCE * 1e-3) / NATURAL_SKY_LUMINANCE;
  return NATURAL_SKY_LUMINANCE * ratio ** ((1 - SKY_ADAPTATION) * STAR_SKY_COMPENSATION);
}

/** 显示值（线性，0–1）。 */
export function toneMap(linear: number, exposure: number): number {
  return 1 - Math.exp(-linear * exposure);
}
