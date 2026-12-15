import { describe, expect, it } from 'vitest';
import {
  calendarToJd,
  createTimeScales,
  deltaTApproxSeconds,
  isoToJdUtc,
  jdToIsoUtc,
  taiMinusUtc,
  timeFromUtc,
  ut1MinusUtc,
} from './time.ts';

describe('时间尺度', () => {
  it('UTC → TAI：闰秒在当天 0 时生效', () => {
    // 2017-01-01 闰秒：之前 36 s，之后 37 s
    const before = calendarToJd(2016, 12, 31, 23, 59, 59);
    const after = calendarToJd(2017, 1, 1, 0, 0, 0);
    expect(taiMinusUtc(before - 2400000.5)).toBe(36);
    expect(taiMinusUtc(after - 2400000.5)).toBe(37);
    const t = timeFromUtc(calendarToJd(2026, 1, 1, 0, 0, 0));
    expect((t.jdTai - t.jdUtc) * 86400).toBeCloseTo(37, 6);
    expect((t.jdTt - t.jdTai) * 86400).toBeCloseTo(32.184, 3); // 儒略日的双精度分辨率约 40 µs
  });

  it('UT1−UTC：闰秒处是阶跃而不是斜坡', () => {
    // 2006-01-01：前一天 −0.661 s，当天 +0.339 s
    const mjdLeap = 53736;
    const justBefore = ut1MinusUtc(mjdLeap - 1e-3)!;
    const justAfter = ut1MinusUtc(mjdLeap + 1e-3)!;
    expect(justBefore).toBeLessThan(-0.5);
    expect(justAfter).toBeGreaterThan(0.2);
    expect(ut1MinusUtc(mjdLeap - 0.5)!).toBeLessThan(-0.5);
    expect(ut1MinusUtc(mjdLeap + 0.5)!).toBeGreaterThan(0.2);
  });

  it('UT1−UTC：与 IERS 最终值一致（线性插值误差 < 5 ms）', () => {
    // 取自 finals2000A.all 的几行
    const samples: [number, number][] = [
      [53736, 0.3388174],
      [57754, 0.5912821],
      [60000, -0.015147],
      [44299, 0.4974059],
      [41684, 0.8084178],
    ];
    for (const [mjd, expected] of samples) {
      const got = ut1MinusUtc(mjd)!;
      expect(Math.abs(got - expected)).toBeLessThan(0.005);
    }
  });

  it('未来日期：UT1−UTC 线性外推且限制在 ±0.9 s 内', () => {
    const far = ut1MinusUtc(80000)!;
    expect(Math.abs(far)).toBeLessThanOrEqual(0.9);
    const scales = createTimeScales([], []);
    expect(ut1MinusUtc(60000, scales)).toBeUndefined();
  });

  it('1972 年以前：输入时刻按 UT1 解释，TT = UT1 + ΔT', () => {
    const jd = calendarToJd(1900, 1, 1, 0, 0, 0);
    const t = timeFromUtc(jd);
    expect(t.jdUt1).toBe(jd);
    expect((t.jdTt - t.jdUt1) * 86400).toBeCloseTo(deltaTApproxSeconds(1900), 1);
  });

  it('ΔT 近似多项式：几个已知量级', () => {
    expect(deltaTApproxSeconds(2000)).toBeCloseTo(63.8, 0);
    expect(deltaTApproxSeconds(1900)).toBeCloseTo(-2.3, 0);
    expect(deltaTApproxSeconds(1950)).toBeCloseTo(29.1, 0);
    expect(deltaTApproxSeconds(0)).toBeGreaterThan(10000);
  });

  it('儒略日 ↔ ISO 互逆', () => {
    const iso = '2026-01-01T18:00:00Z';
    const jd = isoToJdUtc(iso);
    expect(jdToIsoUtc(jd)).toBe(iso);
    expect(calendarToJd(2000, 1, 1, 12) - 2451545).toBe(0);
    expect(jdToIsoUtc(2451545.0)).toBe('2000-01-01T12:00:00Z');
  });
});
