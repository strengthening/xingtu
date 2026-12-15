import { describe, expect, it } from 'vitest';
import { NATURAL_SKY_LUMINANCE } from '@/astro/atmosphere.ts';
import { DARK_DISPLAY, exposureForSkyLuminance, starLuminanceScale, toneMap } from './tone.ts';
import { starAppearance } from './star-appearance.ts';

describe('曝光与色调映射', () => {
  it('自然夜空显示为深蓝灰（DARK_DISPLAY）', () => {
    const e = exposureForSkyLuminance(NATURAL_SKY_LUMINANCE);
    expect(toneMap(NATURAL_SKY_LUMINANCE, e)).toBeCloseTo(1 - Math.exp(-DARK_DISPLAY), 12);
    expect(toneMap(NATURAL_SKY_LUMINANCE, e)).toBeLessThan(0.07);
  });

  it('天空变亮时显示亮度单调上升，白昼不溢出到纯白太多', () => {
    let prev = 0;
    for (const ratio of [1e-3, 1, 10, 100, 1e3, 1e4, 1e5, 1e6, 2e7]) {
      const lum = NATURAL_SKY_LUMINANCE * ratio;
      const d = toneMap(lum, exposureForSkyLuminance(lum));
      expect(d).toBeGreaterThan(prev);
      prev = d;
    }
    const day = toneMap(
      NATURAL_SKY_LUMINANCE * 2e7,
      exposureForSkyLuminance(NATURAL_SKY_LUMINANCE * 2e7),
    );
    expect(day).toBeGreaterThan(0.97);
    expect(day).toBeLessThan(1);
  });

  it('恒星亮度系数补偿曝光自适应：starLuminanceScale · exposure ≡ DARK_DISPLAY', () => {
    const L = NATURAL_SKY_LUMINANCE;
    for (const ratio of [0.5, 1, 7, 100, 1e4, 2e7]) {
      const lum = L * ratio;
      expect(starLuminanceScale(lum) * exposureForSkyLuminance(lum)).toBeCloseTo(DARK_DISPLAY, 9);
    }
  });

  it('暗星随天光变亮而淡出，亮星在月光下依然明亮', () => {
    const L = NATURAL_SKY_LUMINANCE;
    // 恒星的光叠加在天光上：对比度 = 显示(天光 + 星) − 显示(天光)
    const contrast = (mag: number, ratio: number): number => {
      const lum = L * ratio;
      const e = exposureForSkyLuminance(lum);
      const star = starAppearance(mag).intensity * starLuminanceScale(lum);
      return toneMap(lum + star, e) - toneMap(lum, e);
    };
    // 深夜：暗星是肉眼可见的微弱点，6.5 等星明显更亮
    expect(contrast(12.5, 1)).toBeGreaterThan(0.02);
    expect(contrast(6.5, 1)).toBeGreaterThan(0.3);
    // 满月（16 倍天光）：亮星（3 等、天狼星）依旧明亮；暗星靠星等上限下降而淡出
    expect(contrast(3, 16)).toBeGreaterThan(0.6);
    expect(contrast(-1.5, 16)).toBeGreaterThan(0.85);
    // 白昼：恒星淹没在天光里（天狼星也只比天空亮约 2%，经 sRGB 编码后不到 1 个灰阶）
    expect(contrast(-1.5, 2e7)).toBeLessThan(0.03);
    expect(contrast(3, 2e7)).toBeLessThan(0.03);
  });
});
