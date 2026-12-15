import { describe, expect, it } from 'vitest';
import { angleBetween } from '@/astro/vector.ts';
import { createSite, dirFromAltAz } from '@/astro/observer.ts';
import { timeFromDate } from '@/astro/time.ts';
import { computeBodies } from '@/astro/solarsystem.ts';
import { refractedDirection } from '@/astro/atmosphere.ts';
import {
  buildBodyInstances,
  hexToLinear,
  surfaceLuminance,
  BODY_INSTANCE_FLOATS,
} from './bodies.ts';
import { gpuRefractDir } from './star-frame.ts';
import { viewBasis } from './projection.ts';

const DEG = Math.PI / 180;

describe('surfaceLuminance', () => {
  it('太阳圆面约 2×10^9 cd/m²，满月约 10^4 cd/m² 量级', () => {
    const sun = surfaceLuminance(-26.74, 959.2 / 206264.8);
    expect(sun).toBeGreaterThan(1.5e9);
    expect(sun).toBeLessThan(3.5e9);
    const moon = surfaceLuminance(-12.74, 932 / 206264.8);
    expect(moon).toBeGreaterThan(3000);
    expect(moon).toBeLessThan(12000);
  });
  it('hexToLinear', () => {
    expect(hexToLinear('#000000')).toEqual([0, 0, 0]);
    expect(hexToLinear('#ffffff')).toEqual([1, 1, 1]);
    expect(hexToLinear('#808080')[0]).toBeCloseTo(0.2158, 3);
  });
});

describe('gpuRefractDir', () => {
  it('float32 镜像与双精度 refractedDirection 在 −3°…89° 内相差 < 1″', () => {
    for (let alt = -3; alt <= 89; alt += 2.5) {
      for (const az of [0, 1.1, 2.9, 4.4]) {
        const d = dirFromAltAz(alt * DEG, az);
        const ref = refractedDirection(d, {
          pressureMbar: 1010,
          temperatureC: 10,
          extinction: 0.2,
          skyGlowScale: 1,
        });
        const g = gpuRefractDir(d, 1, Math.fround);
        expect(angleBetween(ref, g) * 206264.8).toBeLessThan(1);
        expect(Math.hypot(g[0], g[1], g[2])).toBeCloseTo(1, 6);
      }
    }
  });
});

describe('buildBodyInstances', () => {
  it('视线对准月亮时月亮实例在屏幕中心，圆面半径与视场角成反比', () => {
    const site = createSite(timeFromDate(Date.UTC(2026, 11, 15, 12, 0, 0)), {
      latDeg: 31.23,
      lonDeg: 121.47,
      elevationM: 10,
    });
    const bodies = computeBodies(site);
    const moon = bodies.find((b) => b.id === 'moon')!;
    const basis = viewBasis(moon.dirHor, [0, 1, 0]);
    const data = new Float32Array(BODY_INSTANCE_FLOATS * 16);
    const scaleOf = (fov: number) => 1 / (2 * Math.tan((fov * Math.PI) / 360));
    const count = buildBodyInstances(
      {
        bodies,
        basis,
        scale: scaleOf(10),
        widthPx: 1000,
        heightPx: 800,
        dpr: 1,
        intensityScale: 0.035,
        extinction: 0,
        refract: (d) => d,
        sunHalo: 1,
      },
      data,
    );
    expect(count).toBeGreaterThanOrEqual(1);
    // 实例按 bodies 顺序写入（跳过屏幕外的）；找到月亮（类别 1）
    let idx = -1;
    for (let i = 0; i < count; i++) if (data[i * BODY_INSTANCE_FLOATS + 15] === 1) idx = i;
    expect(idx).toBeGreaterThanOrEqual(0);
    const o = idx * BODY_INSTANCE_FLOATS;
    expect(Math.hypot(data[o]!, data[o + 1]!)).toBeLessThan(0.02);
    const discPx = data[o + 4]!;
    expect(discPx).toBeGreaterThan(10);
    expect(discPx).toBeLessThan(20);
    const half = data[o + 2]!;
    expect(half * 500).toBeGreaterThanOrEqual(discPx);
    // 照亮方向：单位向量
    const s = [data[o + 7]!, data[o + 8]!, data[o + 9]!] as [number, number, number];
    expect(Math.hypot(...s)).toBeCloseTo(1, 5);
    // 放大三倍视场角，圆面像素半径缩小到约 1/3
    const data2 = new Float32Array(BODY_INSTANCE_FLOATS * 16);
    buildBodyInstances(
      {
        bodies,
        basis,
        scale: scaleOf(30),
        widthPx: 1000,
        heightPx: 800,
        dpr: 1,
        intensityScale: 0.035,
        extinction: 0,
        refract: (d) => d,
        sunHalo: 1,
      },
      data2,
    );
    expect(data2[o + 4]! / discPx).toBeGreaterThan(0.3);
    expect(data2[o + 4]! / discPx).toBeLessThan(0.34);
  });
});
