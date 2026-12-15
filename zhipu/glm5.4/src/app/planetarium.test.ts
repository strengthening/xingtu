import { describe, expect, it } from 'vitest';
import { NATURAL_SKY_LUMINANCE } from '@/astro/atmosphere.ts';
import { labelMagLimit, magLimitForFov, magLossForSkyLuminance } from './planetarium.ts';

describe('magLimitForFov', () => {
  it('广视场只画亮星，放大时逐渐放宽', () => {
    expect(magLimitForFov(180)).toBe(8);
    expect(magLimitForFov(70)).toBe(8.8);
    expect(magLimitForFov(0.5)).toBe(13.5);
    expect(magLimitForFov(4)).toBeGreaterThan(magLimitForFov(40));
  });
});

describe('magLossForSkyLuminance', () => {
  it('自然夜空不损失；满月（16 倍）约 2.3 等；白昼超过 10 等', () => {
    expect(magLossForSkyLuminance(NATURAL_SKY_LUMINANCE)).toBe(0);
    expect(magLossForSkyLuminance(NATURAL_SKY_LUMINANCE * 0.5)).toBe(0);
    expect(magLossForSkyLuminance(NATURAL_SKY_LUMINANCE * 16)).toBeCloseTo(2.3, 1);
    expect(magLossForSkyLuminance(NATURAL_SKY_LUMINANCE * 2e7)).toBeGreaterThan(10);
  });
});

describe('labelMagLimit', () => {
  it('默认 2 等，放大时放宽，最多 7 等', () => {
    expect(labelMagLimit(90)).toBe(2);
    expect(labelMagLimit(6)).toBeCloseTo(4.2, 1);
    expect(labelMagLimit(0.01)).toBe(7);
  });
});
