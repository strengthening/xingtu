import { describe, expect, it } from 'vitest';
import {
  COLOR_LUT_BV_MAX,
  COLOR_LUT_BV_MIN,
  COLOR_LUT_SIZE,
  buildColorLut,
  bvToTemperature,
  colorLutCoord,
  planckianChromaticity,
  sampleColorLut,
  starColor,
} from './star-color.ts';

describe('恒星颜色', () => {
  it('B−V → 温度（Ballesteros 2012）：太阳型、热星、红星', () => {
    expect(Math.abs(bvToTemperature(0.65) - 5780)).toBeLessThan(60);
    expect(bvToTemperature(-0.3)).toBeGreaterThan(15000);
    expect(bvToTemperature(-0.3)).toBeLessThan(18000);
    expect(Math.abs(bvToTemperature(1.5) - 3800)).toBeLessThan(100);
    // 单调递减
    let prev = Infinity;
    for (let bv = -0.4; bv <= 2; bv += 0.1) {
      const t = bvToTemperature(bv);
      expect(t).toBeLessThan(prev);
      prev = t;
    }
  });

  it('普朗克轨迹色度与 CIE 标准值一致（A 光源 2856 K、6500 K）', () => {
    const a = planckianChromaticity(2856);
    expect(Math.abs(a.x - 0.44757)).toBeLessThan(0.004);
    expect(Math.abs(a.y - 0.40745)).toBeLessThan(0.004);
    const d = planckianChromaticity(6500);
    expect(Math.abs(d.x - 0.3135)).toBeLessThan(0.004);
    expect(Math.abs(d.y - 0.3237)).toBeLessThan(0.004);
  });

  it('热星偏蓝、红星偏红、太阳型近白；分量在 [0, 1] 且最大值为 1', () => {
    const hot = starColor(-0.3);
    const sun = starColor(0.65);
    const cool = starColor(1.8);
    expect(hot[2]).toBeGreaterThan(hot[0] + 0.05);
    expect(cool[0]).toBeGreaterThan(cool[2] + 0.3);
    expect(Math.min(...sun)).toBeGreaterThan(0.8);
    for (const c of [hot, sun, cool]) {
      expect(Math.max(...c)).toBeCloseTo(1, 12);
      for (const v of c) expect(v).toBeGreaterThanOrEqual(0);
    }
    // 蓝色分量随 B−V 单调下降
    let prev = Infinity;
    for (let bv = -0.4; bv <= 3; bv += 0.1) {
      const b = starColor(bv)[2];
      expect(b).toBeLessThanOrEqual(prev + 1e-12);
      prev = b;
    }
  });

  it('查色表与逐点计算一致', () => {
    const lut = buildColorLut();
    expect(lut.length).toBe(COLOR_LUT_SIZE * 4);
    for (let i = 0; i < lut.length; i += 4) expect(lut[i + 3]).toBe(255);
    for (const bv of [-0.3, 0, 0.65, 1.2, 2.4]) {
      const s = sampleColorLut(lut, colorLutCoord(bv));
      const c = starColor(bv);
      for (let k = 0; k < 3; k++) expect(Math.abs(s[k]! - c[k]!)).toBeLessThan(0.01);
    }
    expect(colorLutCoord(COLOR_LUT_BV_MIN)).toBe(0);
    expect(colorLutCoord(COLOR_LUT_BV_MAX)).toBe(1);
    expect(colorLutCoord(-9)).toBe(0);
    expect(colorLutCoord(99)).toBe(1);
  });
});
