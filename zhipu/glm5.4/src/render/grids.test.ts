import { describe, expect, it } from 'vitest';
import { angleBetween, mat3Transpose, raDecFromDir, type Vec3 } from '@/astro/vector.ts';
import { createSite, dirFromAltAz } from '@/astro/observer.ts';
import { timeFromDate } from '@/astro/time.ts';
import {
  azimuthalGrid,
  cardinalDirs,
  equatorialGrid,
  gridStepDeg,
  horizonCircle,
  longitudeHalfSpanDeg,
  type GridSpec,
} from './grids.ts';

const DEG = Math.PI / 180;
const site = createSite(timeFromDate(Date.UTC(2026, 0, 15, 12, 0, 0)), {
  latDeg: 31.23,
  lonDeg: 121.47,
  elevationM: 10,
});

function spec(center: Vec3, radiusDeg: number, fovDeg: number, refracted = false): GridSpec {
  return { site, center, radius: radiusDeg * DEG, fovDeg, refracted };
}

describe('longitudeHalfSpanDeg', () => {
  it('赤道上等于锥角半径；高纬按 1/cos φ 放大', () => {
    expect(longitudeHalfSpanDeg(0, 0, 10)).toBeCloseTo(10, 6);
    expect(longitudeHalfSpanDeg(30, 30, 10)).toBeCloseTo(11.55, 1);
    expect(longitudeHalfSpanDeg(-60, -60, 25)).toBeCloseTo(51.3, 1);
  });
  it('不相交时为 0，整圈可见时为 180，相切时为 90', () => {
    expect(longitudeHalfSpanDeg(0, 30, 10)).toBe(0);
    expect(longitudeHalfSpanDeg(80, 89.9, 30)).toBe(180);
    expect(longitudeHalfSpanDeg(80, 89.9, 10)).toBeCloseTo(89.7, 0);
  });
  it('锥内有极点时几乎全部经度可见', () => {
    expect(longitudeHalfSpanDeg(89.5, 89.5, 1)).toBeGreaterThan(150);
    expect(longitudeHalfSpanDeg(89.5, 89.5, 1)).toBeLessThan(180);
  });
});

describe('gridStepDeg', () => {
  it('随视场角变细', () => {
    expect(gridStepDeg(120)).toBe(15);
    expect(gridStepDeg(30)).toBe(5);
    expect(gridStepDeg(5)).toBe(1);
    expect(gridStepDeg(1)).toBe(0.2);
    expect(gridStepDeg(0.1)).toBe(0.05);
  });
});

describe('equatorialGrid', () => {
  it('所有点都在锥内（允许一个采样步长的外延），且每条折线是等赤纬或等赤经圈', () => {
    const mt = mat3Transpose(site.gcrsToHorizon);
    const back = (p: Vec3) =>
      raDecFromDir([
        mt[0]! * p[0] + mt[1]! * p[1] + mt[2]! * p[2],
        mt[3]! * p[0] + mt[4]! * p[1] + mt[5]! * p[2],
        mt[6]! * p[0] + mt[7]! * p[1] + mt[8]! * p[2],
      ]);
    for (const [az, alt, fov] of [
      [170, 38, 70],
      [0, 90, 120],
      [45, -20, 180],
      [200, 10, 5],
      [300, 60, 0.5],
    ] as const) {
      const center = dirFromAltAz(alt * DEG, az * DEG);
      const lines = equatorialGrid(spec(center, fov, fov));
      expect(lines.length).toBeGreaterThan(0);
      const dt = Math.max(fov / 40, 0.002) * 1.01;
      for (const line of lines) {
        for (const p of line) {
          expect(angleBetween(center, p)).toBeLessThanOrEqual(fov * DEG + dt);
        }
        const inner = line.filter((p) => Math.abs(back(p).dec) < 89.9999 * DEG);
        const first = back(inner[0]!);
        for (const p of inner) {
          const rd = back(p);
          const dDec = Math.abs(rd.dec - first.dec) / DEG;
          let dRa = Math.abs(rd.ra - first.ra) / DEG;
          dRa = Math.min(dRa, 360 - dRa);
          expect(Math.min(dDec, dRa)).toBeLessThan(1e-6);
        }
      }
    }
  });
  it('天顶附近的小视场：赤纬圈与赤经圈都有', () => {
    const center = dirFromAltAz(90 * DEG, 0);
    const lines = equatorialGrid(spec(center, 0.3, 0.3));
    const mt = mat3Transpose(site.gcrsToHorizon);
    const decOf = (p: Vec3) => Math.asin(mt[6]! * p[0] + mt[7]! * p[1] + mt[8]! * p[2]);
    const kinds = new Set(
      lines.map((line) => (Math.abs(decOf(line[0]!) - decOf(line[1]!)) < 1e-9 ? 'dec' : 'ra')),
    );
    expect(kinds.has('dec')).toBe(true);
    expect(kinds.has('ra')).toBe(true);
  });
});

describe('azimuthalGrid', () => {
  it('点在锥内；折线是等高或等方位圈（真坐标）', () => {
    for (const [az, alt, fov] of [
      [170, 38, 70],
      [0, 5, 100],
      [45, -20, 180],
      [200, 10, 5],
    ] as const) {
      const center = dirFromAltAz(alt * DEG, az * DEG);
      const lines = azimuthalGrid(spec(center, fov, fov));
      expect(lines.length).toBeGreaterThan(0);
      const dt = Math.max(fov / 40, 0.002) * 1.01;
      for (const line of lines) {
        for (const p of line) {
          expect(angleBetween(center, p)).toBeLessThanOrEqual(fov * DEG + dt);
          const a = Math.asin(line[0]![1]);
          const b = Math.asin(p[1]);
          const azA = Math.atan2(line[0]![2], line[0]![0]);
          const azB = Math.atan2(p[2], p[0]);
          expect(Math.min(Math.abs(a - b), Math.abs(azA - azB))).toBeLessThan(1e-9);
        }
      }
    }
  });
  it('折射开启时地平网格的 0° 圈在真高度角约 −29′', () => {
    const center = dirFromAltAz(0.5 * DEG, 180 * DEG);
    const lines = azimuthalGrid({ ...spec(center, 30, 30), refracted: true });
    const hz = lines.filter((line) =>
      line.every((p) => Math.abs(Math.asin(p[1]) / DEG + 0.483) < 0.01),
    );
    expect(hz.length).toBeGreaterThan(0);
  });
});

describe('horizonCircle 与 cardinalDirs', () => {
  it('不折射时地平线高度角为 0；折射时约 −29′', () => {
    const center = dirFromAltAz(30 * DEG, 0);
    for (const p of horizonCircle(spec(center, 80, 80)).flat())
      expect(Math.abs(p[1])).toBeLessThan(1e-12);
    for (const p of horizonCircle({ ...spec(center, 80, 80), refracted: true }).flat())
      expect(Math.asin(p[1]) / DEG).toBeCloseTo(-0.483, 2);
  });
  it('地平线在地平以下时没有折线', () => {
    const center = dirFromAltAz(30 * DEG, 0);
    expect(horizonCircle(spec(center, 20, 20)).length).toBe(0);
  });
  it('方位点：北在 +x、东在 +z', () => {
    const dirs = cardinalDirs(spec(dirFromAltAz(20 * DEG, 0), 60, 60));
    expect(dirs).toHaveLength(8);
    const n = dirs.find((d) => d.azDeg === 0)!;
    const e = dirs.find((d) => d.azDeg === 90)!;
    expect(n.dir[0]).toBeGreaterThan(0.999);
    expect(Math.abs(n.dir[2])).toBeLessThan(1e-9);
    expect(e.dir[2]).toBeGreaterThan(0.999);
  });
});
