// 用 JPL Horizons（DE 星历）的地心星历核对太阳、月球与行星的视位置。
// 参考文件由 scripts/fetch-test-refs.ts 生成（tests/fixtures/horizons/*.txt）。
import { describe, expect, it } from 'vitest';
import { calendarToJd, timeFromUtc } from '@/astro/time.ts';
import { anp, createSite } from '@/astro/observer.ts';
import { aberrate } from '@/astro/stars.ts';
import { type BodyId, computeBodies } from '@/astro/solarsystem.ts';
import { mat3Apply, raDecFromDir } from '@/astro/vector.ts';
import { listFixtures, readFixture } from './lib/fixtures.ts';

const DEG = Math.PI / 180;
const ARCSEC = (180 / Math.PI) * 3600;
const MONTHS: Record<string, number> = {
  Jan: 1,
  Feb: 2,
  Mar: 3,
  Apr: 4,
  May: 5,
  Jun: 6,
  Jul: 7,
  Aug: 8,
  Sep: 9,
  Oct: 10,
  Nov: 11,
  Dec: 12,
};
// 观测者在地面也无妨：下面比对的是地心方向 geoDirGcrs
const GEOCENTRIC = { latDeg: 0, lonDeg: 0, elevationM: 0 };

interface Ref {
  jdUtc: number;
  astrometricRa: number;
  astrometricDec: number;
  apparentRa: number;
  apparentDec: number;
  deltaAu: number;
}

function parse(file: string): Ref {
  const text = readFixture(`horizons/${file}`);
  const m =
    /^\s*(\d{4})-(\w{3})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.e+-]+)\s+([-\d.e+-]+)/m.exec(
      text,
    );
  if (!m) throw new Error(`无法解析 ${file}`);
  const [, y, mo, d, h, mi, s, raA, decA, raAp, decAp, delta] = m;
  return {
    jdUtc: calendarToJd(Number(y), MONTHS[mo!]!, Number(d), Number(h), Number(mi), Number(s)),
    astrometricRa: Number(raA),
    astrometricDec: Number(decA),
    apparentRa: Number(raAp),
    apparentDec: Number(decAp),
    deltaAu: Number(delta),
  };
}

function separationArcsec(ra1: number, dec1: number, ra2: number, dec2: number): number {
  const c = Math.sin(dec1) * Math.sin(dec2) + Math.cos(dec1) * Math.cos(dec2) * Math.cos(ra1 - ra2);
  return Math.acos(Math.min(1, Math.max(-1, c))) * ARCSEC;
}

/** 各天体相对 DE 星历的容差（角秒）：来自 VSOP87 / ELP2000-82B 自身相对数值历表的误差。 */
const TOLERANCE_ARCSEC: Record<BodyId, number> = {
  sun: 0.5,
  mercury: 0.5,
  venus: 0.5,
  moon: 3,
  mars: 0.5,
  jupiter: 1.5,
  saturn: 1.5,
  uranus: 3,
  neptune: 5,
};

const files = listFixtures('horizons').filter((f) => f.endsWith('.txt'));

describe('太阳系天体视位置 vs JPL Horizons（1900–2100）', () => {
  it('有全部 9 个天体的参考文件', () => {
    const ids = new Set(files.map((f) => f.split('-')[0]));
    for (const id of Object.keys(TOLERANCE_ARCSEC)) expect(ids.has(id)).toBe(true);
    expect(files.length).toBeGreaterThanOrEqual(45);
  });

  for (const file of files) {
    const id = file.split('-')[0] as BodyId;
    it(`${file}：天测量位置与视位置均在容差内`, () => {
      const ref = parse(file);
      const site = createSite(timeFromUtc(ref.jdUtc), GEOCENTRIC);
      const body = computeBodies(site).find((b) => b.id === id)!;
      const tol = TOLERANCE_ARCSEC[id];

      // 量 1：天测量 RA/DEC（ICRF，含光行时）
      const astro = raDecFromDir(body.geoDirGcrs);
      const eAstro = separationArcsec(
        anp(astro.ra),
        astro.dec,
        ref.astrometricRa * DEG,
        ref.astrometricDec * DEG,
      );
      expect(eAstro, `astrometric ${eAstro.toFixed(3)}″`).toBeLessThan(tol);

      // 量 2：视位置（真赤道与真春分点，含光行差与岁差章动）
      const apparent = raDecFromDir(mat3Apply(site.npb, aberrate(body.geoDirGcrs, site.velBary)));
      const eApp = separationArcsec(
        anp(apparent.ra),
        apparent.dec,
        ref.apparentRa * DEG,
        ref.apparentDec * DEG,
      );
      expect(eApp, `apparent ${eApp.toFixed(3)}″`).toBeLessThan(tol + 1);

      // 距离
      expect(Math.abs(body.geoDistAu - ref.deltaAu) * 149_597_870.7).toBeLessThan(
        id === 'moon' ? 50 : 2e6,
      );
    });
  }
});
