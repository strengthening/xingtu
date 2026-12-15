import { describe, expect, it } from 'vitest';
import { angleBetween, mat3Apply } from '@/astro/vector.ts';
import { timeFromDate } from '@/astro/time.ts';
import { createSite, type Observer } from '@/astro/observer.ts';
import { starApparentApprox, starApparentGcrs, type StarAstro } from '@/astro/stars.ts';
import type { StarRecord } from '@/data/star-format.ts';
import { STAR_FLAGS } from '@/data/star-format.ts';
import { gpuStarDirection, mat3ColumnMajor, starFrame } from './star-frame.ts';

const ARCSEC = 206264.80624709636;
const shanghai: Observer = { latDeg: 31.23, lonDeg: 121.47, elevationM: 10 };

const astroOf = (rec: StarRecord): StarAstro => ({
  ra: (rec.ra * Math.PI) / 180,
  dec: (rec.dec * Math.PI) / 180,
  pmRa: rec.pmRa,
  pmDec: rec.pmDec,
  parallax: rec.plx,
  radialVelocity: 0,
  epoch: rec.flags & STAR_FLAGS.EPOCH_1991 ? 1991.25 : 2000,
});

const base: StarRecord = {
  ra: 0,
  dec: 0,
  pmRa: 0,
  pmDec: 0,
  plx: 0,
  mag: 9,
  bv: 0.6,
  flags: 0,
  hip: 0,
  tyc: 1,
};
const stars: Array<[string, StarRecord]> = [
  [
    '天狼星（Hipparcos，大自行、近距）',
    {
      ...base,
      ra: 101.03,
      dec: -16.73,
      pmRa: -546,
      pmDec: -1223,
      plx: 379.2,
      flags: STAR_FLAGS.EPOCH_1991 | STAR_FLAGS.PLX_HIP,
      hip: 32349,
      mag: -1.46,
    },
  ],
  [
    '巴纳德星（10″/年）',
    {
      ...base,
      ra: 269.45,
      dec: 4.69,
      pmRa: -802,
      pmDec: 10337,
      plx: 549,
      flags: STAR_FLAGS.EPOCH_1991 | STAR_FLAGS.PLX_HIP,
      hip: 87937,
      mag: 9.5,
    },
  ],
  [
    '北极星',
    {
      ...base,
      ra: 37.95,
      dec: 89.26,
      pmRa: 44,
      pmDec: -15,
      plx: 7.5,
      flags: STAR_FLAGS.EPOCH_1991,
      hip: 11767,
      mag: 1.98,
    },
  ],
  [
    '南天暗星（Tycho，J2000）',
    { ...base, ra: 312.1234, dec: -68.9876, pmRa: 23, pmDec: -11, mag: 10.4 },
  ],
  [
    '无自行的观测位置星',
    { ...base, ra: 200.5, dec: 30.25, flags: STAR_FLAGS.EPOCH_1991, mag: 11.2 },
  ],
  ['赤道附近的星', { ...base, ra: 123.4567, dec: 0.0001, pmRa: 100, pmDec: 100, mag: 12.8 }],
];

describe('GPU 着色器数学镜像', () => {
  it('双精度镜像与 starApparentApprox 一致', () => {
    const site = createSite(timeFromDate(Date.UTC(2026, 0, 1, 18)), shanghai);
    const f = starFrame(site);
    for (const [, rec] of stars) {
      const a = starApparentApprox(
        astroOf(rec),
        site.time.yearsJ2000,
        site.posBary,
        site.velBary,
        site.sunBaryPos,
      );
      // 近似版返回 ICRS 方向，镜像返回地平系方向：把近似版也转到地平系比较
      const ah = mat3Apply(site.gcrsToHorizon, a);
      const m = gpuStarDirection(rec, f);
      const err = angleBetween(ah, m) * ARCSEC;
      expect(err, rec.hip ? `HIP ${rec.hip}` : `${rec.ra}`).toBeLessThan(1e-6);
    }
  });

  it('float32 模拟的误差远小于 1° 视场的像素尺度（< 0.1″）', () => {
    for (const ms of [
      Date.UTC(2026, 0, 1, 18),
      Date.UTC(1980, 2, 1, 12),
      Date.UTC(2000, 6, 15, 3, 30),
    ]) {
      const site = createSite(timeFromDate(ms), shanghai);
      const f = starFrame(site);
      let worst = 0;
      for (const [, rec] of stars) {
        const exact = starApparentGcrs(
          astroOf(rec),
          site.time.yearsJ2000,
          site.posBary,
          site.velBary,
          site.sunBaryPos,
        );
        const eh = mat3Apply(site.gcrsToHorizon, exact);
        const m = gpuStarDirection(rec, f, Math.fround);
        const err = angleBetween(eh, m) * ARCSEC;
        worst = Math.max(worst, err);
      }
      expect(worst).toBeLessThan(0.1);
    }
  });

  it('矩阵按列主序输出', () => {
    const site = createSite(timeFromDate(Date.UTC(2026, 0, 1, 18)), shanghai);
    const m = site.gcrsToHorizon;
    const col = mat3ColumnMajor(m);
    expect([...col]).toEqual(
      [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]].map((x) => Math.fround(x)),
    );
  });

  it('frame 中的速度与距离量级正确', () => {
    const site = createSite(timeFromDate(Date.UTC(2026, 0, 1, 18)), shanghai);
    const f = starFrame(site);
    const beta = Math.hypot(...f.beta);
    // 地球公转 29.8 km/s / c ≈ 9.9e-5，加上自转（上海 0.4 km/s）
    expect(beta).toBeGreaterThan(9e-5);
    expect(beta).toBeLessThan(1.1e-4);
    expect(f.deflectK).toBeCloseTo(3.9479e-8, 3);
    expect(f.dt1991 - f.dt2000).toBeCloseTo(8.75, 12);
    expect(Math.hypot(...f.sunDir)).toBeCloseTo(1, 12);
  });
});
