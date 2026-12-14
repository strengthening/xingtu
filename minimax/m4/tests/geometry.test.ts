/**
 * Geometry, frames, atmosphere, state and label tests.
 *
 * These are the pieces every layer shares: if the projection, the camera frame
 * or the URL round-trip drifts, stars, lines, grids, the survey and picking all
 * drift together.
 */

import { describe, expect, it } from 'vitest';

import { DEG, RAD } from '../src/astro/constants';
import {
  offsetToPixel,
  projectDirection,
  projectOffset,
  projectionScale,
  unprojectPixel,
  type Viewport,
} from '../src/astro/projection';
import {
  matApply,
  matMul,
  matTranspose,
  radecToVec,
  rotationBetween,
  vecDot,
  vecLen,
  type Mat3,
  type Vec3,
} from '../src/astro/mat3';
import { celestialFrame, horizontalToView } from '../src/astro/frames';
import {
  DAY_SKY,
  NATURAL_DARK_SKY,
  airMass,
  limitingMagnitude,
  refraction,
  skyBrightness,
} from '../src/astro/atmosphere';
import {
  MIN_FOV_DEG,
  SITES,
  defaultState,
  normalizeState,
  stateFromUrl,
  stateToUrl,
} from '../src/state';
import { labelMagnitudeLimit } from '../src/ui/labels';

const f32 = Math.fround;

function f32MatApply(m: Mat3, v: Vec3): Vec3 {
  const row = (r: number): number =>
    f32(f32(f32(m[r * 3] * v[0]) + f32(m[r * 3 + 1] * v[1])) + f32(m[r * 3 + 2] * v[2]));
  return [row(0), row(1), row(2)];
}

function pixelDistance(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

describe('stereographic projection', () => {
  const viewport: Viewport = { width: 1280, height: 800, fov: 90 * DEG };

  it('round-trips pixels and directions', () => {
    for (const [px, py] of [
      [640, 400],
      [100, 90],
      [1279, 799],
      [640, 20],
    ]) {
      const direction = unprojectPixel(px, py, viewport);
      expect(direction).not.toBeNull();
      const [X, Y] = projectDirection(direction![0], direction![1], direction![2]);
      const scale = projectionScale(viewport);
      expect(640 + X * scale).toBeCloseTo(px, 9);
      expect(400 - Y * scale).toBeCloseTo(py, 9);
    }
  });

  it('maps an angle a from the axis to tan(a / 2)', () => {
    for (const degrees of [1, 15, 60, 120]) {
      const a = degrees * DEG;
      const [X, Y] = projectDirection(Math.sin(a), 0, Math.cos(a));
      expect(Math.hypot(X, Y)).toBeCloseTo(Math.tan(a / 2), 12);
    }
  });

  it('gives the same answer in offset form, which never forms 1 + z', () => {
    for (const degrees of [0.5, 10, 75, 170]) {
      const a = degrees * DEG;
      const closed = projectDirection(Math.sin(a) * 0.6, Math.sin(a) * 0.8, Math.cos(a));
      const offset = projectOffset(Math.sin(a) * 0.6, Math.sin(a) * 0.8, Math.cos(a) - 1);
      expect(offset[0]).toBeCloseTo(closed[0], 12);
      expect(offset[1]).toBeCloseTo(closed[1], 12);
    }
  });

  it('keeps stars stable in float32 at the narrowest field', () => {
    // The shader computes d = uTileOffset + uIcrsToView * aOffset, where both
    // the tile-centre offset and the per-star offset are small. A naive
    // renderer uploads absolute unit directions instead; at this zoom float32
    // rounding of a unit vector is worth about a pixel, and it changes as the
    // camera turns, so the field shimmers.
    const narrow: Viewport = { width: 1600, height: 1000, fov: MIN_FOV_DEG * DEG };
    const centreIcrs = radecToVec(1.1, 0.4);
    const offAxis = 0.2 * DEG;
    // The tile centre sits a fifth of a degree from the view axis, which is
    // where the renderer puts it once the field has been zoomed in.
    const toView = rotationBetween(centreIcrs, [
      Math.sin(offAxis) * 0.6,
      Math.sin(offAxis) * 0.8,
      Math.cos(offAxis),
    ]);
    const starOffset: Vec3 = [0.004, -0.003, 0.002];

    const centreView = matApply(toView, centreIcrs);
    const tileOffset: Vec3 = [centreView[0], centreView[1], centreView[2] - 1];
    const exact = offsetToPixel(
      tileOffset[0] + matApply(toView, starOffset)[0],
      tileOffset[1] + matApply(toView, starOffset)[1],
      tileOffset[2] + matApply(toView, starOffset)[2],
      narrow,
    );
    expect(exact).not.toBeNull();

    const f32Matrix = toView.map(f32) as Mat3;
    const f32Offset = starOffset.map(f32) as Vec3;
    const f32Tile = tileOffset.map(f32) as Vec3;
    const rotated = f32MatApply(f32Matrix, f32Offset);
    const gpu = offsetToPixel(
      f32(f32Tile[0] + rotated[0]),
      f32(f32Tile[1] + rotated[1]),
      f32(f32Tile[2] + rotated[2]),
      narrow,
    );

    // The naive path: an absolute direction, rounded to float32.
    const direction = matApply(toView, [
      centreIcrs[0] + starOffset[0],
      centreIcrs[1] + starOffset[1],
      centreIcrs[2] + starOffset[2],
    ]);
    const rounded = f32MatApply(f32Matrix, direction.map(f32) as Vec3);
    const norm = Math.hypot(rounded[0], rounded[1], rounded[2]);
    const naivePlane = projectDirection(rounded[0] / norm, rounded[1] / norm, rounded[2] / norm);
    const scale = projectionScale(narrow);
    const naive: [number, number] = [
      narrow.width / 2 + naivePlane[0] * scale,
      narrow.height / 2 - naivePlane[1] * scale,
    ];

    const gpuError = pixelDistance(exact!, gpu!);
    const naiveError = pixelDistance(exact!, naive);
    console.log(
      `float32 @ ${MIN_FOV_DEG} deg: offset form ${gpuError.toFixed(4)} px, unit vectors ${naiveError.toFixed(4)} px`,
    );
    expect(gpuError).toBeLessThan(0.05);
    expect(naiveError).toBeGreaterThan(10 * gpuError);
  });
});

describe('camera and celestial frames', () => {
  it('points the camera at the requested azimuth and altitude with no roll', () => {
    for (const [az, alt] of [
      [0, 0],
      [90, 35],
      [215, -20],
      [359, 89],
    ]) {
      const m = horizontalToView(az * DEG, alt * DEG);
      const forward: Vec3 = [
        Math.sin(az * DEG) * Math.cos(alt * DEG),
        Math.cos(az * DEG) * Math.cos(alt * DEG),
        Math.sin(alt * DEG),
      ];
      const centred = matApply(m, forward);
      expect(centred[0]).toBeCloseTo(0, 12);
      expect(centred[1]).toBeCloseTo(0, 12);
      expect(centred[2]).toBeCloseTo(1, 12);
      // Row 0 is the camera's right vector; no roll means it stays level.
      expect(m[2]).toBeCloseTo(0, 12);
      expect(vecLen([m[0], m[1], m[2]])).toBeCloseTo(1, 12);
    }
  });

  it('keeps the bias-precession-nutation matrix a proper rotation', () => {
    const { bpn } = celestialFrame(0.26);
    const identity = matMul(bpn, matTranspose(bpn));
    for (let i = 0; i < 9; i++) expect(identity[i]).toBeCloseTo(i % 4 === 0 ? 1 : 0, 12);
    const det =
      bpn[0] * (bpn[4] * bpn[8] - bpn[5] * bpn[7]) -
      bpn[1] * (bpn[3] * bpn[8] - bpn[5] * bpn[6]) +
      bpn[2] * (bpn[3] * bpn[7] - bpn[4] * bpn[6]);
    expect(det).toBeCloseTo(1, 12);
  });

  it('rotates one direction onto another', () => {
    const a = radecToVec(0.3, 0.2);
    const b = radecToVec(2.1, -0.6);
    const rotated = matApply(rotationBetween(a, b), a);
    expect(vecDot(rotated, b)).toBeCloseTo(1, 12);

    const same = matApply(rotationBetween(a, a), a);
    expect(vecDot(same, a)).toBeCloseTo(1, 12);

    const opposite = matApply(rotationBetween(a, [-a[0], -a[1], -a[2]]), a);
    expect(vecDot(opposite, a)).toBeCloseTo(-1, 12);
  });
});

describe('atmosphere', () => {
  it('computes air mass', () => {
    expect(airMass(90 * DEG)).toBeCloseTo(1, 2);
    expect(airMass(30 * DEG)).toBeCloseTo(2, 1);
    expect(airMass(0)).toBeGreaterThan(35);
    expect(airMass(0)).toBeLessThanOrEqual(40);
  });

  it('refracts more near the horizon and nothing at the zenith', () => {
    expect(refraction(0, 1010, 15) * RAD * 60).toBeGreaterThan(25);
    expect(refraction(45 * DEG, 1010, 15) * RAD * 60).toBeLessThan(1.2);
    expect(refraction(89 * DEG, 1010, 15) * RAD * 3600).toBeLessThan(1.5);
    // The Saemundsson fit has a pole at 89.89 degrees; past it the tangent
    // flips sign and the formula explodes, so the zenith must stay finite.
    expect(Math.abs(refraction(89.95 * DEG, 1010, 15) * RAD * 3600)).toBeLessThan(1.5);
    expect(Math.abs(refraction(90 * DEG, 1010, 15) * RAD * 3600)).toBeLessThan(1.5);
  });

  it('models sky brightness', () => {
    const dark = skyBrightness({
      sunAltitude: -30 * DEG,
      moonAltitude: -20 * DEG,
      moonPhaseAngle: 0,
      lightPollution: 0,
    });
    expect(dark.zenith).toBeCloseTo(NATURAL_DARK_SKY, 3);
    expect(limitingMagnitude(dark.zenith)).toBeCloseTo(6.6, 3);

    const moonlit = skyBrightness({
      sunAltitude: -30 * DEG,
      moonAltitude: 90 * DEG,
      moonPhaseAngle: 0,
      lightPollution: 0,
    });
    expect(moonlit.zenith).toBeLessThan(dark.zenith - 3);
    expect(moonlit.zenith).toBeGreaterThan(17.5);

    const city = skyBrightness({
      sunAltitude: -30 * DEG,
      moonAltitude: -20 * DEG,
      moonPhaseAngle: 0,
      lightPollution: 1,
    });
    expect(city.zenith).toBeCloseTo(17, 1);
  });

  it('keeps a sunlit sky in a physical range', () => {
    const noon = skyBrightness({
      sunAltitude: 60 * DEG,
      moonAltitude: -20 * DEG,
      moonPhaseAngle: 0,
      lightPollution: 0,
    });
    // Extrapolating the twilight slope past sunrise runs off to about -35
    // mag/arcsec^2, which is the Sun's own magnitude, not the sky's.
    expect(noon.zenith).toBeCloseTo(DAY_SKY, 6);
    expect(noon.zenith).toBeGreaterThan(-3);

    const sunrise = skyBrightness({
      sunAltitude: 0,
      moonAltitude: -20 * DEG,
      moonPhaseAngle: 0,
      lightPollution: 0,
    });
    expect(sunrise.zenith).toBeCloseTo(15.3, 3);
  });
});

describe('application state', () => {
  it('defaults to Shanghai', () => {
    const state = defaultState(new Date('2026-01-15T18:00:00Z'));
    expect(state.siteId).toBe('shanghai');
    expect(state.latitude).toBeCloseTo(31.23, 6);
    expect(state.longitude).toBeCloseTo(121.47, 6);
  });

  it('offers sites in both hemispheres, from the equator to the poles', () => {
    const latitudes = SITES.map((site) => site.latitude);
    expect(Math.max(...latitudes)).toBeGreaterThan(60);
    expect(Math.min(...latitudes)).toBeLessThan(-60);
    expect(latitudes.some((lat) => Math.abs(lat) < 5)).toBe(true);
  });

  it('round-trips a shared link', () => {
    const state = normalizeState({
      ...defaultState(new Date('2026-01-15T18:00:00Z')),
      siteId: 'paranal',
      latitude: -24.63,
      longitude: -70.4,
      height: 2635,
      timeRate: 600,
      azimuth: 123.5,
      altitude: 42.25,
      fov: 12.5,
      culture: 'chinese',
      equatorialGrid: true,
      horizontalGrid: true,
      milkyWay: false,
      atmosphere: 0.4,
      lightPollution: 0.35,
    });

    const restored = stateFromUrl(stateToUrl(state));
    expect(restored.siteId).toBe('paranal');
    expect(restored.latitude).toBeCloseTo(state.latitude, 6);
    expect(restored.longitude).toBeCloseTo(state.longitude, 6);
    expect(restored.height).toBeCloseTo(state.height, 6);
    expect(restored.azimuth).toBeCloseTo(state.azimuth, 6);
    expect(restored.altitude).toBeCloseTo(state.altitude, 6);
    expect(restored.fov).toBeCloseTo(state.fov, 6);
    expect(restored.timeRate).toBeCloseTo(state.timeRate, 6);
    expect(restored.atmosphere).toBeCloseTo(state.atmosphere, 6);
    expect(restored.lightPollution).toBeCloseTo(state.lightPollution, 6);
    expect(restored.culture).toBe('chinese');
    expect(restored.equatorialGrid).toBe(true);
    expect(restored.horizontalGrid).toBe(true);
    expect(restored.milkyWay).toBe(false);
    expect(Math.abs(restored.jdUtc - state.jdUtc)).toBeLessThan(1e-8);
  });

  it('clamps a hostile link', () => {
    const state = stateFromUrl('?fov=100000&alt=400&az=-45&lat=999');
    expect(state.fov).toBe(180);
    expect(state.altitude).toBe(89.9);
    expect(state.azimuth).toBeCloseTo(315, 6);
    expect(state.latitude).toBe(90);
  });
});

describe('labels', () => {
  it('shows only the brightest stars at a wide field and more as it narrows', () => {
    expect(labelMagnitudeLimit(90)).toBeCloseTo(2, 9);
    expect(labelMagnitudeLimit(9)).toBeGreaterThan(labelMagnitudeLimit(90));
    expect(labelMagnitudeLimit(0.02)).toBeCloseTo(8, 9);
    let previous = 0;
    for (const fov of [180, 90, 30, 10, 3, 1, 0.3, 0.02]) {
      const limit = labelMagnitudeLimit(fov);
      expect(limit).toBeGreaterThanOrEqual(previous);
      previous = limit;
    }
  });
});
