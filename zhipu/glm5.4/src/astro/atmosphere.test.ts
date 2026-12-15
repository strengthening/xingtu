import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ATMOSPHERE,
  NATURAL_SKY_LUMINANCE,
  airmass,
  extinctionMagnitudes,
  luminanceFromMagnitude,
  refractionFromApparent,
  refraction,
  refractedAltitude,
  refractedDirection,
  scatteringPhase,
  SCATTERING_PHASE_MAX,
  skyBrightness,
  trueAltitude,
} from './atmosphere.ts';

const DEG = Math.PI / 180;
const ARCMIN = DEG / 60;

describe('大气折射（Bennett 1982，1010 毫巴 10 °C）', () => {
  it.each([
    [0, 28.2, 1.5],
    [10, 5.3, 0.4],
    [30, 1.7, 0.2],
    [45, 1.0, 0.1],
    [90, 0, 0.01],
  ])('视高度 %s° 时折射约 %s′', (hDeg, rArcmin, tol) => {
    const r = refractionFromApparent(hDeg * DEG) / ARCMIN;
    expect(Math.abs(r - rArcmin)).toBeLessThan(tol);
  });

  it('真高度 ↔ 视高度 互逆', () => {
    for (const h of [0.01, 0.3, 1.1]) {
      const apparent = refractedAltitude(h);
      expect(apparent).toBeGreaterThan(h);
      expect(trueAltitude(apparent)).toBeCloseTo(h, 10);
    }
  });

  it('气压与气温：高海拔折射更小', () => {
    const sea = refractionFromApparent(5 * DEG, DEFAULT_ATMOSPHERE);
    const high = refractionFromApparent(5 * DEG, { ...DEFAULT_ATMOSPHERE, pressureMbar: 600 });
    expect(high / sea).toBeCloseTo(600 / 1010, 3);
  });
});

describe('大气质量与消光', () => {
  it('Kasten–Young：天顶 1，地平约 38', () => {
    expect(airmass(90 * DEG)).toBeCloseTo(1, 6);
    expect(airmass(30 * DEG)).toBeCloseTo(1.995, 2);
    expect(airmass(0 * DEG)).toBeCloseTo(37.92, 1);
  });

  it('消光：k = 0.2 时天顶 0.2 等、真高度 30° 约 0.4 等、真地平约 6.4 等', () => {
    expect(extinctionMagnitudes(90 * DEG)).toBeCloseTo(0.2, 6);
    expect(extinctionMagnitudes(30 * DEG)).toBeCloseTo(0.4, 2);
    // 真地平处视线已穿过约 0.5° 的折射大气（视高度 ≈ 0.5°，大气质量 ≈ 32）
    expect(extinctionMagnitudes(0 * DEG)).toBeCloseTo(0.2 * 32.2, 0);
    // 地平以下公式已不适用：视高度低于 −1° 时折射与大气质量都不再变化
    expect(extinctionMagnitudes(-5 * DEG)).toBeCloseTo(extinctionMagnitudes(-1.5 * DEG), 6);
  });
});

describe('天光亮度', () => {
  const dark = { sunAlt: -30 * DEG, moonAlt: -30 * DEG, moonIlluminated: 0 };

  it('无月夜天顶约 21.7 等/平方角秒，地平更亮，白昼远亮于夜间', () => {
    const z = skyBrightness(90 * DEG, 3, 3, dark);
    expect(z.luminance).toBeCloseTo(NATURAL_SKY_LUMINANCE, 12);
    expect(z.magPerArcsec2).toBeCloseTo(21.7, 2);
    const h = skyBrightness(5 * DEG, 3, 3, dark);
    expect(h.luminance).toBeGreaterThan(z.luminance);
    const day = skyBrightness(90 * DEG, 1.0, 3, {
      sunAlt: 40 * DEG,
      moonAlt: -30 * DEG,
      moonIlluminated: 0,
    });
    expect(day.luminance / z.luminance).toBeGreaterThan(1e6);
    expect(day.color[2]).toBeGreaterThan(day.color[0]);
  });

  it('满月在天顶、距月 90° 时约 18.3 等/平方角秒；越靠近月亮越亮', () => {
    const cond = { sunAlt: -30 * DEG, moonAlt: 90 * DEG, moonIlluminated: 1 };
    const s = skyBrightness(90 * DEG, 3, 90 * DEG, cond);
    expect(s.magPerArcsec2).toBeCloseTo(18.3, 2);
    expect(skyBrightness(90 * DEG, 3, 20 * DEG, cond).luminance).toBeGreaterThan(3 * s.luminance);
    expect(
      skyBrightness(90 * DEG, 3, 90 * DEG, { ...cond, moonIlluminated: 0.25 }).luminance,
    ).toBeLessThan(s.luminance);
  });

  it('月亮在地平以下时没有月光；晨昏蒙影随太阳高度单调', () => {
    const below = skyBrightness(90 * DEG, 3, 10 * DEG, {
      sunAlt: -30 * DEG,
      moonAlt: -5 * DEG,
      moonIlluminated: 1,
    });
    expect(below.luminance).toBeCloseTo(NATURAL_SKY_LUMINANCE, 12);
    const l = (sunAltDeg: number): number =>
      skyBrightness(90 * DEG, 90 * DEG, 3, {
        sunAlt: sunAltDeg * DEG,
        moonAlt: -30 * DEG,
        moonIlluminated: 0,
      }).luminance;
    expect(l(-18)).toBeCloseTo(NATURAL_SKY_LUMINANCE, 12);
    expect(l(-12)).toBeGreaterThan(l(-15));
    expect(l(-6)).toBeGreaterThan(l(-12));
    expect(l(0)).toBeGreaterThan(l(-6));
    // 向太阳一侧更亮
    const dusk = { sunAlt: -8 * DEG, moonAlt: -30 * DEG, moonIlluminated: 0 };
    expect(skyBrightness(20 * DEG, 20 * DEG, 3, dusk).luminance).toBeGreaterThan(
      skyBrightness(20 * DEG, 140 * DEG, 3, dusk).luminance,
    );
  });

  it('skyGlowScale = 0 时天光为零（关闭天光）', () => {
    const s = skyBrightness(
      45 * DEG,
      3,
      3,
      { sunAlt: 10 * DEG, moonAlt: 40 * DEG, moonIlluminated: 1 },
      { ...DEFAULT_ATMOSPHERE, skyGlowScale: 0 },
    );
    expect(s.luminance).toBe(0);
    expect(luminanceFromMagnitude(s.magPerArcsec2)).toBe(0);
  });

  it('消光系数为 0 时天光仍是有限值（没有 0/0），且月光比有消光时更亮', () => {
    const cond = { sunAlt: -30 * DEG, moonAlt: 30 * DEG, moonIlluminated: 0.5 };
    const noExt = { ...DEFAULT_ATMOSPHERE, extinction: 0 };
    const a = skyBrightness(45 * DEG, 3, 60 * DEG, cond, noExt);
    expect(Number.isFinite(a.luminance)).toBe(true);
    expect(Number.isFinite(a.magPerArcsec2)).toBe(true);
    // 消光趋近 0 时与极小消光系数连续
    const tiny = skyBrightness(45 * DEG, 3, 60 * DEG, cond, {
      ...DEFAULT_ATMOSPHERE,
      extinction: 1e-9,
    });
    expect(a.luminance / tiny.luminance).toBeCloseTo(1, 6);
    // 月光不再被大气吸收：比 k = 0.2 时亮
    const k02 = skyBrightness(45 * DEG, 3, 60 * DEG, cond);
    expect(a.luminance).toBeGreaterThan(k02.luminance);
  });
});

describe('refractedDirection', () => {
  it('真地平上的点被抬升（模型值约 25.6′），方位不变', () => {
    const d = refractedDirection([Math.cos(0.1), 0, Math.sin(0.1)]);
    expect(Math.asin(d[1])).toBeCloseTo(refraction(0), 12);
    expect(Math.asin(d[1]) / (Math.PI / 180)).toBeCloseTo(0.4258, 3);
    expect(Math.atan2(d[2], d[0])).toBeCloseTo(0.1, 12);
    expect(Math.hypot(d[0], d[1], d[2])).toBeCloseTo(1, 12);
  });
  it('真高度角 −R(0)（视地平）的点折射到视高度角 0；与 trueAltitude 互逆', () => {
    const h = -refractionFromApparent(0);
    expect(h / (Math.PI / 180)).toBeCloseTo(-0.483, 3);
    const d = refractedDirection([Math.cos(h), Math.sin(h), 0]);
    expect(d[1]).toBeCloseTo(0, 9);
    const up = refractedDirection([
      Math.cos(0.5 * (Math.PI / 180)),
      Math.sin(0.5 * (Math.PI / 180)),
      0,
    ]);
    expect(trueAltitude(Math.asin(up[1]))).toBeCloseTo(0.5 * (Math.PI / 180), 12);
  });
  it('地平以下的折射量连续衰减到 0', () => {
    const r1 =
      Math.asin(refractedDirection([Math.cos(-Math.PI / 180), Math.sin(-Math.PI / 180), 0])[1]) +
      Math.PI / 180;
    const r2 =
      Math.asin(
        refractedDirection([Math.cos(-2 * (Math.PI / 180)), Math.sin(-2 * (Math.PI / 180)), 0])[1],
      ) +
      2 * (Math.PI / 180);
    expect(r2 / r1).toBeCloseTo(0.5, 6);
    expect(
      refractedDirection([
        Math.cos(-3.1 * (Math.PI / 180)),
        Math.sin(-3.1 * (Math.PI / 180)),
        0,
      ])[1],
    ).toBeCloseTo(Math.sin(-3.1 * (Math.PI / 180)), 12);
  });
});

describe('scatteringPhase', () => {
  it('90° 处归一化为 1，朝向月亮方向封顶，0–75° 随角距单调递减', () => {
    const d = Math.PI / 180;
    expect(scatteringPhase(90 * d)).toBeCloseTo(1, 12);
    expect(scatteringPhase(0)).toBe(SCATTERING_PHASE_MAX);
    // 0–75° 单调递减（最小值在 77° 附近，之后有后向散射回升）
    let prev = Infinity;
    for (let rho = 0; rho <= 75; rho += 2) {
      const v = scatteringPhase(rho * d);
      expect(v).toBeLessThanOrEqual(prev + 1e-12);
      prev = v;
    }
    expect(scatteringPhase(10 * d)).toBe(SCATTERING_PHASE_MAX);
    expect(scatteringPhase(45 * d)).toBeGreaterThan(1);
  });
});
