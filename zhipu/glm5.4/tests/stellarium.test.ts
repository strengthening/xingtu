// 任务要求：至少验证一个已知时刻某颗亮星（天狼星）的地平坐标与 Stellarium 结果误差在 0.1° 以内。
// 参考值来自 Stellarium Web 的对象信息面板（tests/fixtures/stellarium-sirius.json）。
import { describe, expect, it } from 'vitest';
import { refractedAltitude } from '@/astro/atmosphere.ts';
import { angleBetweenDirs, createSite, dirFromAltAz, type Observer } from '@/astro/observer.ts';
import { type StarAstro, starHorizontal } from '@/astro/stars.ts';
import { calendarToJd, timeFromUtc } from '@/astro/time.ts';
import { readJson } from './lib/fixtures.ts';

const DEG = Math.PI / 180;

// Hipparcos-2：天狼星
const SIRIUS: StarAstro = {
  ra: 1.7678185359,
  dec: -0.2916993748,
  pmRa: -546.01,
  pmDec: -1223.07,
  parallax: 379.21,
  radialVelocity: -5.5,
  epoch: 1991.25,
};

interface Ref {
  utc: string;
  observer: Observer;
  azDeg: number;
  altDeg: number;
}

const ref = readJson<Ref>('stellarium-sirius.json');
const DEFAULT_SITE: Observer = { latDeg: 31.23, lonDeg: 121.47, elevationM: 10 };

function jdOfIso(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(iso);
  if (!m) throw new Error(`无法解析时刻 ${iso}`);
  const [, y, mo, d, h, mi, s] = m;
  return calendarToJd(Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s));
}

/** 本实现在给定地点的视高度角（含大气折射）与方位角，和与 Stellarium 值的角距（度）。 */
function separationFromStellarium(observer: Observer): {
  altDeg: number;
  azDeg: number;
  sepDeg: number;
} {
  const site = createSite(timeFromUtc(jdOfIso(ref.utc)), observer);
  const { alt, az } = starHorizontal(site, SIRIUS);
  const apparent = refractedAltitude(alt);
  const sep = angleBetweenDirs(
    dirFromAltAz(apparent, az),
    dirFromAltAz(ref.altDeg * DEG, ref.azDeg * DEG),
  );
  return { altDeg: apparent / DEG, azDeg: az / DEG, sepDeg: sep / DEG };
}

describe('天狼星地平坐标 vs Stellarium Web（2026-01-01T18:00:00Z，上海）', () => {
  it('在 Stellarium 所用的观测地点，视高度角与方位角误差 < 0.1°', () => {
    const { altDeg, azDeg, sepDeg } = separationFromStellarium(ref.observer);
    expect(
      sepDeg,
      `alt ${altDeg.toFixed(5)} vs ${ref.altDeg}，az ${azDeg.toFixed(5)} vs ${ref.azDeg}`,
    ).toBeLessThan(0.1);
    // 实测约 2″：两边的大气折射模型（1010 mbar、10 °C）也一致
    expect(sepDeg).toBeLessThan(0.01);
  });

  it('在本项目默认观测地（31.23°N, 121.47°E，海拔 10 m）误差同样 < 0.1°', () => {
    const { sepDeg } = separationFromStellarium(DEFAULT_SITE);
    expect(sepDeg).toBeLessThan(0.1);
  });

  it('不含折射的真高度角比 Stellarium 的视高度角低约 1.5′（折射量）', () => {
    const site = createSite(timeFromUtc(jdOfIso(ref.utc)), ref.observer);
    const { alt } = starHorizontal(site, SIRIUS);
    const refractionArcmin = (ref.altDeg - alt / DEG) * 60;
    expect(refractionArcmin).toBeGreaterThan(1);
    expect(refractionArcmin).toBeLessThan(2);
  });
});
