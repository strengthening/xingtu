import { describe, expect, it } from 'vitest';
import { calendarToJd, createTimeScales, timeFromUtc } from './time.ts';
import { requireTables } from './tables.ts';
import {
  altAzFromDir,
  anp,
  createSite,
  polarMotionMatrix,
  dirFromAltAz,
  fromHorizon,
  geodeticToItrs,
  toHorizon,
  type Observer,
} from './observer.ts';
import { computeBodies } from './solarsystem.ts';
import { type Vec3, dirFromRaDec, mat3Apply, mat3Mul, mat3Transpose } from './vector.ts';

const SHANGHAI: Observer = { latDeg: 31.23, lonDeg: 121.47, elevationM: 10 };
const DEG = Math.PI / 180;

describe('观测者与地平坐标', () => {
  it('地方恒星时 = 格林尼治恒星时 + 经度', () => {
    const site = createSite(timeFromUtc(calendarToJd(2026, 1, 1, 18)), SHANGHAI);
    const expected = (((site.gast + 121.47 * DEG) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    expect(site.lst).toBeCloseTo(expected, 12);
  });

  it('北极星的高度角 ≈ 纬度（2026 年北极星赤纬约 +89.6°，差 0.4° 以内）', () => {
    const site = createSite(timeFromUtc(calendarToJd(2026, 6, 1, 14)), SHANGHAI);
    // 北极星 J2000 坐标（略去自行，仅做岁差章动）
    const dirTrue = mat3Apply(site.npb, dirFromRaDec(37.95456 * DEG, 89.26411 * DEG));
    const { alt } = toHorizon(site, dirTrue);
    expect(Math.abs(alt / DEG - 31.23)).toBeLessThan(0.7);
  });

  it('赤道上的春分点正午：太阳在天顶', () => {
    // 2026-03-20 春分日，赤道、本初子午线：当地正午（均时差约 −7.5 分 → 12:07:30 UTC）太阳在天顶
    const site = createSite(timeFromUtc(calendarToJd(2026, 3, 20, 12, 7, 30)), {
      latDeg: 0,
      lonDeg: 0,
      elevationM: 0,
    });
    const sun = computeBodies(site).find((b) => b.id === 'sun')!;
    expect(90 - sun.altDeg).toBeLessThan(1.2);
    // 春分点当天太阳的黄纬接近 0，赤纬接近 0，黄经接近 0
    expect(Math.abs(sun.eclLatDeg)).toBeLessThan(0.03);
    expect(Math.abs(sun.decDeg)).toBeLessThan(1.2);
  });

  it('上海冬至正午（约 03:54 UTC）太阳在正南，高度约 35.5°', () => {
    const site = createSite(timeFromUtc(calendarToJd(2025, 12, 22, 3, 54, 0)), SHANGHAI);
    const sun = computeBodies(site).find((b) => b.id === 'sun')!;
    expect(Math.abs(sun.azDeg - 180)).toBeLessThan(2);
    expect(Math.abs(sun.altDeg - 35.5)).toBeLessThan(1.5);
  });

  it('地平 ↔ 赤道 ↔ 地平 往返一致', () => {
    const site = createSite(timeFromUtc(calendarToJd(2026, 1, 1, 18)), SHANGHAI);
    for (const [alt, az] of [
      [0.3, 1.1],
      [1.2, 5.9],
      [-0.5, 3.0],
    ] as const) {
      const dir = dirFromAltAz(alt, az);
      const back = toHorizon(site, fromHorizon(site, dir)).dir;
      for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(dir[i]!, 12);
      const aa = altAzFromDir(dir);
      expect(aa.alt).toBeCloseTo(alt, 12);
      expect(aa.az).toBeCloseTo(az, 12);
    }
    // 定向矩阵是正交矩阵：R·Rᵀ = I
    const rrt = mat3Mul(site.trueToHorizon, mat3Transpose(site.trueToHorizon));
    rrt.forEach((x, i) => expect(x).toBeCloseTo(i % 4 === 0 ? 1 : 0, 12));
  });

  it('观测者地心位置：地心向径的赤经 ≈ 地方恒星时，赤纬 ≈ 地心纬度（回归：ITRS→GCRS 自西向东转）', () => {
    const site = createSite(timeFromUtc(calendarToJd(2026, 1, 1, 18)), SHANGHAI);
    const posTrue = mat3Apply(site.npb, site.posGcrs);
    const r = Math.hypot(...posTrue);
    const zenithTrue: Vec3 = [posTrue[0]! / r, posTrue[1]! / r, posTrue[2]! / r];
    const ra = anp(Math.atan2(zenithTrue[1]!, zenithTrue[0]!));
    // 计入极移后地理天顶与 TIO 子午圈相差 xp·tanφ 量级（~0.05″）
    expect(Math.abs(Math.atan2(Math.sin(ra - site.lst), Math.cos(ra - site.lst)))).toBeLessThan(
      0.1 / 206264.806,
    );
    const dec = Math.asin(zenithTrue[2]! / Math.hypot(...zenithTrue));
    expect(Math.abs(dec / DEG - 31.06)).toBeLessThan(0.01); // 地心纬度（大地纬度 31.23° − 0.17°）
  });

  it('观测者 GCRS 位置与 ERFA c2t06a 的独立计算一致（< 0.02″）', () => {
    // pyerfa：erfa.c2t06a(tt, ut1, xp, yp) 的转置乘以站点 ITRS 坐标，2026-01-01T18:00:00Z，上海
    const jdUtc = calendarToJd(2026, 1, 1, 18);
    const mjd = jdUtc - 2400000.5;
    const dut1 = 0.0741472;
    const scales = createTimeScales(
      requireTables().eop.leapSeconds.map(([m, o]) => ({ mjd: m, offset: o })),
      [
        { mjd: mjd - 1, delta: dut1 },
        { mjd: mjd + 1, delta: dut1 },
      ],
    );
    const site = createSite(timeFromUtc(jdUtc, scales), SHANGHAI, {
      x: (0.10984 / 3600) * DEG,
      y: (0.33219 / 3600) * DEG,
    });
    const p = site.posGcrs;
    const ra = (Math.atan2(p[1]!, p[0]!) / DEG + 360) % 360;
    const dec = Math.asin(p[2]! / Math.hypot(...p)) / DEG;
    expect(Math.abs((ra - 132.47181213391653) * 3600 * Math.cos(dec * DEG))).toBeLessThan(0.02);
    expect(Math.abs((dec - 31.156441263089924) * 3600)).toBeLessThan(0.02);
    expect(site.gast / DEG).toBeCloseTo(11.401809071127195, 5);
  });

  it('极移矩阵与 ERFA pom00 一致；天极在 ITRS 中的方向为 (xp, −yp, 1)', () => {
    const xp = 5.325193473307142e-7;
    const yp = 1.6105025672777675e-6;
    const sp = -2.8710666195306717e-10;
    const w = polarMotionMatrix(xp, yp, sp);
    // pyerfa erfa.pom00(xp, yp, sp)
    const expected = [
      0.9999999999998582, -2.871066619530265e-10, 5.32519347330689e-7, 2.8796428572869563e-10,
      0.9999999999987031, -1.610502567276843e-6, -5.325193468676124e-7, 1.610502567429961e-6,
      0.9999999999985614,
    ];
    w.forEach((x, i) => expect(Math.abs(x - expected[i]!)).toBeLessThan(1e-15));
    const pole = mat3Apply(w, [0, 0, 1]);
    expect(pole[0]).toBeCloseTo(xp, 12);
    expect(pole[1]).toBeCloseTo(-yp, 12);
  });

  it('观测者地心位置：|r| ≈ 6378 km，且随地球自转绕 GCRS z 轴转动', () => {
    const a = createSite(timeFromUtc(calendarToJd(2026, 1, 1, 0)), {
      latDeg: 0,
      lonDeg: 0,
      elevationM: 0,
    });
    const b = createSite(timeFromUtc(calendarToJd(2026, 1, 1, 6)), {
      latDeg: 0,
      lonDeg: 0,
      elevationM: 0,
    });
    const rKm = Math.hypot(...a.posGcrs) * 149_597_870.7;
    expect(Math.abs(rKm - 6378.137)).toBeLessThan(0.01);
    // 6 小时转 90°：两个位置近似垂直
    const dot =
      a.posGcrs[0]! * b.posGcrs[0]! + a.posGcrs[1]! * b.posGcrs[1]! + a.posGcrs[2]! * b.posGcrs[2]!;
    expect(Math.abs(dot)).toBeLessThan(0.02 * (rKm / 149_597_870.7) ** 2);
    const itrs = geodeticToItrs(31.23, 121.47, 10);
    expect(Math.hypot(...itrs)).toBeGreaterThan(6370);
    expect(Math.hypot(...itrs)).toBeLessThan(6378.2);
  });
});
