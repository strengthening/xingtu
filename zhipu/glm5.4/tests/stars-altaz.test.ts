// 用 pyerfa 标准链（pmsafe → atci13 → atio13）计算的恒星地平坐标核对恒星视位置全链路：
// 自行 + 视差 + 光行差 + 引力偏转（Hipparcos-2 参数）→ 岁差章动 → 极移与地球自转 → 站点地平坐标。
// 参考数据见 data/tmp/astropy/ref.py（生成 tests/fixtures/stars-altaz.json，不随仓库分发）。
import { describe, expect, it } from 'vitest';
import { requireTables } from '@/astro/tables.ts';
import { type Observer, createSite } from '@/astro/observer.ts';
import { type StarAstro, starHorizontal } from '@/astro/stars.ts';
import { calendarToJd, createTimeScales, timeFromUtc } from '@/astro/time.ts';
import { readJson } from './lib/fixtures.ts';

const DEG = Math.PI / 180;

interface Ref {
  alt: number;
  az: number;
  dut1: number;
  /** 极移 x、y（角秒） */
  xp: number;
  yp: number;
}

// Hipparcos-2（J1991.25）：α, δ（弧度），μα*, μδ（mas/年），ϖ（mas），视向速度（km/s）
const STARS: Record<string, StarAstro> = {
  sirius: {
    ra: 1.7678185359,
    dec: -0.2916993748,
    pmRa: -546.01,
    pmDec: -1223.07,
    parallax: 379.21,
    radialVelocity: -5.5,
    epoch: 1991.25,
  },
  barnard: {
    ra: 4.7028598776,
    dec: 0.0814769927,
    pmRa: -798.58,
    pmDec: 10328.12,
    parallax: 548.31,
    radialVelocity: -110.5,
    epoch: 1991.25,
  },
  proxima: {
    ra: 3.7952000878,
    dec: -1.0939959696,
    pmRa: -3775.75,
    pmDec: 765.54,
    parallax: 771.64,
    radialVelocity: -22.4,
    epoch: 1991.25,
  },
  // HIP 91262（牧夫座 γ 附近的远星）：视差 0.26 mas，自行小，检验无近似分支
  hip91262: {
    ra: 4.8735545728,
    dec: 0.6768909262,
    pmRa: 200.94,
    pmDec: 286.23,
    parallax: 0.26,
    radialVelocity: 0,
    epoch: 1991.25,
  },
};

const SITES: Record<string, Observer> = {
  shanghai: { latDeg: 31.23, lonDeg: 121.47, elevationM: 10 },
  sydney: { latDeg: -33.87, lonDeg: 151.21, elevationM: 58 },
  cape: { latDeg: -33.93, lonDeg: 18.42, elevationM: 20 },
};

function jdOfIso(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(iso);
  if (!m) throw new Error(`无法解析时刻 ${iso}`);
  const [, y, mo, d, h, mi, s] = m;
  return calendarToJd(Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s));
}

const refs = readJson<Record<string, Ref>>('stars-altaz.json');

describe('恒星地平坐标 vs astropy', () => {
  it('参考数据覆盖 4 颗星 × 3 个站点 × 4 个时刻', () => {
    expect(Object.keys(refs).length).toBe(48);
    expect(
      Object.keys(STARS).every((s) => Object.keys(refs).some((k) => k.startsWith(`${s}|`))),
    ).toBe(true);
  });

  for (const [key, ref] of Object.entries(refs)) {
    it(`${key}：高度/方位误差 < 0.02″`, () => {
      const [starId, siteId, iso] = key.split('|') as [string, string, string];
      const jdUtc = jdOfIso(iso);
      // 用与参考计算相同的 UT1−UTC 与极移（2050 年的外推值两边可能不同，故显式传入）
      const leapSeconds = requireTables().eop.leapSeconds.map(([mjd, offset]) => ({ mjd, offset }));
      const mjd = jdUtc - 2400000.5;
      const scales = createTimeScales(leapSeconds, [
        { mjd: mjd - 1, delta: ref.dut1 },
        { mjd: mjd + 1, delta: ref.dut1 },
      ]);
      const site = createSite(timeFromUtc(jdUtc, scales), SITES[siteId]!, {
        x: (ref.xp / 3600) * DEG,
        y: (ref.yp / 3600) * DEG,
      });
      const { alt, az } = starHorizontal(site, STARS[starId]!);
      const altDeg = alt / DEG;
      const azDeg = az / DEG;
      // 地平坐标下的角距离（球面）
      const dAz =
        Math.abs(Math.atan2(Math.sin((azDeg - ref.az) * DEG), Math.cos((azDeg - ref.az) * DEG))) /
        DEG;
      const err =
        Math.hypot((altDeg - ref.alt) * Math.cos(alt), dAz * Math.cos(ref.alt * DEG)) * 3600;
      expect(
        err,
        `alt ${altDeg.toFixed(6)} vs ${ref.alt}，az ${azDeg.toFixed(6)} vs ${ref.az}`,
      ).toBeLessThan(0.02);
    });
  }
});
