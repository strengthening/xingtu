// 色调映射与曝光：HDR 缓冲里是线性亮度（天光用 cd/m²，恒星用“自然夜天亮度”为单位），
// 显示值 = 1 − exp(−曝光·亮度)。曝光随天光亮度做部分自适应：
//   E = DARK_DISPLAY / L_night · (Y_sky / L_night)^(ADAPT − 1)，0 < ADAPT < 1
// Y_sky = L_night 时夜空正好显示为 DARK_DISPLAY（深蓝灰）；天光变亮时显示亮度按 ADAPT 次幂上升，
// 不会像完全自动曝光那样把白昼天空压成中灰，也不会像固定曝光那样让晨昏蒙影一片惨白。
// 恒星的亮度以 L_night 为单位标定，因此天空变亮时暗星自然淡出，只剩亮星——与肉眼一致。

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

/** 显示值（线性，0–1）。 */
export function toneMap(linear: number, exposure: number): number {
  return 1 - Math.exp(-linear * exposure);
}
