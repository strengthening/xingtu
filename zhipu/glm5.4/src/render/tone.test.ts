import { describe, expect, it } from 'vitest';
import { NATURAL_SKY_LUMINANCE } from '@/astro/atmosphere.ts';
import { DARK_DISPLAY, exposureForSkyLuminance, toneMap } from './tone.ts';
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

  it('暗星随天光变亮而淡出：12.5 等星在夜里可见、在满月下变暗、白昼不可见', () => {
    const night = exposureForSkyLuminance(NATURAL_SKY_LUMINANCE);
    const star = starAppearance(12.5).intensity; // 倍 L_night
    // 恒星的光叠加在天光上：对比度 = 显示(天光 + 星) − 显示(天光)
    const L = NATURAL_SKY_LUMINANCE;
    const contrast = (e: number): number => toneMap((1 + star) * L, e) - toneMap(L, e);
    const cNight = contrast(night);
    const cMoon = contrast(exposureForSkyLuminance(NATURAL_SKY_LUMINANCE * 16));
    const cDay = contrast(exposureForSkyLuminance(NATURAL_SKY_LUMINANCE * 2e7));
    // 深夜：比天空亮约 6/255，肉眼可见的暗点
    expect(cNight).toBeGreaterThan(0.015);
    // 6.5 等星明显更亮
    const bright = starAppearance(6.5).intensity;
    expect(toneMap((1 + bright) * L, night) - toneMap(L, night)).toBeGreaterThan(0.15);
    expect(cMoon).toBeLessThan(cNight);
    expect(cDay).toBeLessThan(0.002);
  });
});
