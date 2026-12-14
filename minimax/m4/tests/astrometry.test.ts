/**
 * Apparent-place tests.
 *
 * The reference values in tests/fixtures/reference.json come from astropy
 * (ERFA), an implementation that shares no code with src/astro. Stellarium
 * reduces star positions with the same IAU model, so agreement here is
 * agreement with Stellarium; the project requires 0.1 degrees, and the
 * residuals this file asserts are three orders of magnitude tighter.
 */

import { describe, expect, it } from 'vitest';
import reference from './fixtures/reference.json';

import {
  apparentHorizontal,
  apparentIcrs,
  apparentIcrsBatch,
  buildSkyFrame,
  spaceMotion,
  type StarMotion,
} from '../src/astro/astrometry';
import { DEG, MAS, RAD } from '../src/astro/constants';
import { matApply, radecToVec } from '../src/astro/mat3';
import { refraction } from '../src/astro/atmosphere';
import {
  dateFromJd,
  jdFromDate,
  makeTimeContext,
  ttMinusUtc,
  type EarthOrientationTable,
} from '../src/astro/time';
import { SOLAR_SYSTEM_BODIES, solarSystemBodyState } from '../src/astro/solarsystem';

/** The contract from the brief. */
const REQUIRED_DEGREES = 0.1;
/** What the pipeline is actually expected to deliver. */
const EXPECTED_DEGREES = 2 / 3600;
/** astronomy-engine truncates the lunar theory; planets are far better. */
const BODY_DEGREES = 0.05;

const jdUtc = jdFromDate(new Date(reference.utc));

const table: EarthOrientationTable = {
  mjd: Float64Array.from([reference.eop.mjdUtc - 0.5, reference.eop.mjdUtc + 0.5]),
  ut1MinusUtc: Float32Array.from([reference.eop.ut1MinusUtc, reference.eop.ut1MinusUtc]),
  xp: Float32Array.from([reference.eop.xp, reference.eop.xp]),
  yp: Float32Array.from([reference.eop.yp, reference.eop.yp]),
};

const time = makeTimeContext(jdUtc, table);
const observer = {
  lat: reference.observer.lat * DEG,
  lon: reference.observer.lon * DEG,
  height: reference.observer.height,
};
const frame = buildSkyFrame(time, observer, 0, 0);

/** Great-circle distance between two horizontal positions, degrees. */
function separationDeg(az1: number, alt1: number, az2: number, alt2: number): number {
  const a = radecToVec(az1 * DEG, alt1 * DEG);
  const b = radecToVec(az2 * DEG, alt2 * DEG);
  const dot = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return Math.acos(dot) * RAD;
}

function motionOf(entry: {
  pmRa: number;
  pmDec: number;
  parallax: number;
  radialVelocity?: number;
}): StarMotion {
  return {
    pmRa: entry.pmRa * MAS,
    pmDec: entry.pmDec * MAS,
    parallax: entry.parallax * MAS,
    radialVelocity: entry.radialVelocity ?? 0,
  };
}

function horizontalOf(entry: {
  ra: number;
  dec: number;
  pmRa: number;
  pmDec: number;
  parallax: number;
  radialVelocity?: number;
}) {
  const { az, alt } = apparentHorizontal(
    frame,
    radecToVec(entry.ra * DEG, entry.dec * DEG),
    motionOf(entry),
  );
  return { azimuth: (((az * RAD) % 360) + 360) % 360, altitude: alt * RAD };
}

describe('apparent star positions', () => {
  it('puts Sirius where Stellarium puts it, to within 0.1 degrees', () => {
    const sirius = reference.stars.Sirius;
    const { azimuth, altitude } = horizontalOf(sirius);
    const error = separationDeg(azimuth, altitude, sirius.azimuth, sirius.altitude);
    console.log(
      `Sirius @ ${reference.utc} Shanghai: az ${azimuth.toFixed(5)} alt ${altitude.toFixed(5)} ` +
        `(reference az ${sirius.azimuth.toFixed(5)} alt ${sirius.altitude.toFixed(5)}, off by ${(error * 3600).toFixed(3)}")`,
    );
    expect(error).toBeLessThan(REQUIRED_DEGREES);
    expect(error).toBeLessThan(EXPECTED_DEGREES);
  });

  it('holds for every reference star', () => {
    for (const [name, entry] of Object.entries(reference.stars)) {
      const { azimuth, altitude } = horizontalOf(entry);
      const error = separationDeg(azimuth, altitude, entry.azimuth, entry.altitude);
      console.log(`${name}: off by ${(error * 3600).toFixed(3)}"`);
      expect(error, name).toBeLessThan(EXPECTED_DEGREES);
    }
  });

  it('reproduces the reference refraction', () => {
    for (const [name, entry] of Object.entries(reference.stars)) {
      // The fit is only defined above the horizon.
      if (entry.altitude < 0) continue;
      const lifted = entry.altitude + refraction(entry.altitude * DEG, 1010, 15) * RAD;
      expect(Math.abs(lifted - entry.refractedAltitude), name).toBeLessThan(0.005);
    }
  });

  it('computes a batch exactly like the single-star path', () => {
    const count = 64;
    const u0 = new Float64Array(count * 3);
    const pmRa = new Float64Array(count);
    const pmDec = new Float64Array(count);
    const parallax = new Float64Array(count);
    const out = new Float64Array(count * 3);

    let seed = 20260115;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let i = 0; i < count; i++) {
      const v = radecToVec(random() * 2 * Math.PI, Math.asin(random() * 2 - 1));
      u0.set(v, i * 3);
      pmRa[i] = (random() - 0.5) * 2 * MAS;
      pmDec[i] = (random() - 0.5) * 2 * MAS;
      parallax[i] = random() * 0.5 * MAS;
    }

    apparentIcrsBatch(frame, count, u0, pmRa, pmDec, parallax, out);

    for (let i = 0; i < count; i++) {
      const j = i * 3;
      const single = apparentIcrs(frame, [u0[j], u0[j + 1], u0[j + 2]], {
        pmRa: pmRa[i],
        pmDec: pmDec[i],
        parallax: parallax[i],
        radialVelocity: 0,
      });
      const drift = Math.hypot(out[j] - single[0], out[j + 1] - single[1], out[j + 2] - single[2]);
      expect(drift, `star ${i}`).toBeLessThan(1e-12);
    }
  });
});

describe('space motion', () => {
  /** km/s per AU/yr, the factor that turns a radial velocity into a distance rate. */
  const K = 4.740470446;

  it('scales the distance by v_r * parallax, with the parallax in radians', () => {
    const sirius = reference.stars.Sirius;
    const u0 = radecToVec(sirius.ra * DEG, sirius.dec * DEG);
    // Without proper motion the returned vector is u0 * scale, so its length
    // is the scale factor itself.
    const radialOnly: StarMotion = {
      pmRa: 0,
      pmDec: 0,
      parallax: sirius.parallax * MAS,
      radialVelocity: sirius.radialVelocity,
    };
    const moved = spaceMotion(u0, radialOnly, frame.years);
    const scale = Math.hypot(moved[0], moved[1], moved[2]);
    expect(scale).toBeCloseTo(
      1 + ((radialOnly.radialVelocity * radialOnly.parallax) / K) * frame.years,
      12,
    );
    // Sirius recedes at 5.5 km/s from 2.6 pc: a quarter of a century changes
    // its distance by parts in 1e5, never by a factor of ten.
    const full = spaceMotion(u0, motionOf(sirius), frame.years);
    const fullScale = Math.hypot(full[0], full[1], full[2]);
    expect(fullScale).toBeGreaterThan(1 - 1e-4);
    expect(fullScale).toBeLessThan(1 + 1e-4);
  });

  it('leaves the direction alone, whatever the radial velocity', () => {
    const sirius = reference.stars.Sirius;
    const u0 = radecToVec(sirius.ra * DEG, sirius.dec * DEG);
    const still = apparentIcrs(frame, u0, { ...motionOf(sirius), radialVelocity: 0 });
    const moving = apparentIcrs(frame, u0, motionOf(sirius));
    const drift = Math.hypot(still[0] - moving[0], still[1] - moving[1], still[2] - moving[2]);
    // 1e-7 rad is 0.02"; the radial velocity only rescales the parallax term.
    expect(drift).toBeLessThan(1e-7);
  });
});

describe('solar system bodies', () => {
  it('places the Sun, Moon and planets where the reference does', () => {
    for (const def of SOLAR_SYSTEM_BODIES) {
      const expected = reference.bodies[def.id as keyof typeof reference.bodies];
      const state = solarSystemBodyState(def, jdUtc, observer.lat, observer.lon, observer.height);
      const v = matApply(frame.eqToHor, state.direction);
      const azimuth = (((Math.atan2(v[0], v[1]) * RAD) % 360) + 360) % 360;
      const altitude = Math.asin(Math.max(-1, Math.min(1, v[2]))) * RAD;
      const error = separationDeg(azimuth, altitude, expected.azimuth, expected.altitude);
      console.log(`${def.id}: off by ${(error * 3600).toFixed(2)}"`);
      expect(error, def.id).toBeLessThan(BODY_DEGREES);
    }
  });
});

describe('time scales', () => {
  it('knows the leap seconds', () => {
    expect(ttMinusUtc(jdFromDate(new Date('2020-01-01T00:00:00Z')))).toBeCloseTo(69.184, 6);
    expect(ttMinusUtc(jdFromDate(new Date('1990-01-01T00:00:00Z')))).toBeCloseTo(57.184, 6);
    expect(ttMinusUtc(jdFromDate(new Date('1972-07-01T00:00:00Z')))).toBeCloseTo(43.184, 6);
  });

  it('agrees with the reference on TT-UTC and UT1-UTC', () => {
    expect((time.jdTt - time.jdUtc) * 86400).toBeCloseTo(reference.eop.ttMinusUtc, 3);
    expect((time.jdUt1 - time.jdUtc) * 86400).toBeCloseTo(reference.eop.ut1MinusUtc, 4);
  });

  it('round-trips Julian dates', () => {
    const date = new Date('2026-06-01T12:34:56.789Z');
    expect(Math.abs(dateFromJd(jdFromDate(date)).getTime() - date.getTime())).toBeLessThanOrEqual(
      1,
    );
  });
});
