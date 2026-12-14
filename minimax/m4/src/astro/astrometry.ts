/**
 * Apparent place of a catalog star.
 *
 * The chain is: proper motion (with radial velocity) -> annual parallax ->
 * annual + diurnal aberration -> frame bias, precession and nutation -> local
 * horizontal -> camera.
 *
 * The renderer never runs this per star per frame. It runs it once per tile, in
 * double precision, to store each star's *offset from the tile centre* in
 * apparent ICRS axes. Per frame the CPU only rotates the tile centre, so the
 * vertex shader works with small numbers and float32 stays accurate at any
 * zoom.
 */

import { AU_KM, C_KM_S, DAY, EARTH_OMEGA, EARTH_RADIUS_KM, J2000, JULIAN_YEAR } from './constants';
import {
  celestialFrame,
  greenwichApparentSiderealTime,
  horizontalFrame,
  horizontalToView,
  terrestrialToEquatorial,
  type CelestialFrame,
} from './frames';
import {
  matApply,
  matMul,
  matTranspose,
  vecAdd,
  vecNorm,
  vecScale,
  type Mat3,
  type Vec3,
} from './mat3';
import { earthBarycentricState } from './solarsystem';
import type { TimeContext } from './time';

/** WGS84 first eccentricity squared. */
const WGS84_E2 = 6.69437999014e-3;
/**
 * km/s per AU/yr. A distance in AU is 1 / parallax(radians), so
 * `radialVelocity * parallax / 4.74047` is the fractional change of the
 * distance per year.
 */
const RADIAL_VELOCITY_FACTOR = 4.740470446;

export interface Observer {
  /** Geodetic latitude, radians, north positive. */
  readonly lat: number;
  /** Longitude, radians, east positive. */
  readonly lon: number;
  /** Height above the WGS84 ellipsoid, metres. */
  readonly height: number;
}

export interface StarMotion {
  /** Proper motion in RA, already multiplied by cos(dec), rad/yr. */
  readonly pmRa: number;
  /** Proper motion in declination, rad/yr. */
  readonly pmDec: number;
  /** Annual parallax, rad. Zero or negative means "unknown". */
  readonly parallax: number;
  /** Radial velocity, km/s. */
  readonly radialVelocity: number;
}

export const NO_MOTION: StarMotion = {
  pmRa: 0,
  pmDec: 0,
  parallax: 0,
  radialVelocity: 0,
};

export interface SkyFrame {
  readonly time: TimeContext;
  readonly observer: Observer;
  readonly celestial: CelestialFrame;
  /** True equator of date -> horizontal (East, North, Up). */
  readonly eqToHor: Mat3;
  /** Horizontal -> camera (right, up, forward). */
  readonly horToView: Mat3;
  /** ICRS -> camera. */
  readonly icrsToView: Mat3;
  /** Local apparent sidereal time, radians. */
  readonly lst: number;
  /** Observer's barycentric position, AU, ICRS. */
  readonly observerPos: Vec3;
  /** Total aberration vector v/c, ICRS. */
  readonly beta: Vec3;
  /** Julian years of TT since J2000.0. */
  readonly years: number;
}

/**
 * Everything that depends only on the instant, the observer and the camera
 * direction. Built once per frame (or once per change) and shared by the
 * renderer, the label layer and the picking code.
 */
export function buildSkyFrame(
  time: TimeContext,
  observer: Observer,
  viewAz: number,
  viewAlt: number,
): SkyFrame {
  const celestial = celestialFrame(time.t);
  const gast = greenwichApparentSiderealTime(time.jdUt1, time.t, celestial);
  const { eqToHor, lst } = horizontalFrame(gast, time.xp, time.yp, observer.lat, observer.lon);
  const horToView = horizontalToView(viewAz, viewAlt);
  const icrsToView = matMul(horToView, matMul(eqToHor, celestial.bpn));

  // Observer in the terrestrial frame, then into the true equator of date.
  const sinLat = Math.sin(observer.lat);
  const cosLat = Math.cos(observer.lat);
  const primeVertical = EARTH_RADIUS_KM / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const heightKm = observer.height / 1000;
  const fromAxis = (primeVertical + heightKm) * cosLat;
  const alongAxis = (primeVertical * (1 - WGS84_E2) + heightKm) * sinLat;
  const toEq = terrestrialToEquatorial(gast, time.xp, time.yp);
  const rEq = matApply(toEq, [
    fromAxis * Math.cos(observer.lon),
    fromAxis * Math.sin(observer.lon),
    alongAxis,
  ]);
  // Diurnal velocity, km/s, from the Earth's rotation about its axis.
  const vEq: Vec3 = [-EARTH_OMEGA * rEq[1], EARTH_OMEGA * rEq[0], 0];

  const toIcrs = matTranspose(celestial.bpn);
  const rIcrs = matApply(toIcrs, rEq);
  const vIcrs = matApply(toIcrs, vEq);

  const earth = earthBarycentricState(time.jdUtc);
  const vEarthKmS = vecScale(earth.vel, AU_KM / DAY);
  const observerPos = vecAdd(earth.pos, vecScale(rIcrs, 1 / AU_KM));
  const beta = vecScale(vecAdd(vEarthKmS, vIcrs), 1 / C_KM_S);

  return {
    time,
    observer,
    celestial,
    eqToHor,
    horToView,
    icrsToView,
    lst,
    observerPos,
    beta,
    years: (time.jdTt - J2000) / JULIAN_YEAR,
  };
}

/**
 * Barycentric direction of a star `years` after J2000, including space motion.
 * The result is deliberately not normalised; the caller does that after
 * subtracting the parallax term.
 */
export function spaceMotion(u0: Vec3, motion: StarMotion, years: number): Vec3 {
  const ra = Math.atan2(u0[1], u0[0]);
  const dec = Math.atan2(u0[2], Math.hypot(u0[0], u0[1]));
  const sa = Math.sin(ra);
  const ca = Math.cos(ra);
  const sd = Math.sin(dec);
  const cd = Math.cos(dec);
  // Local tangent basis: p along increasing RA, q along increasing Dec.
  const mra = motion.pmRa * years;
  const mdec = motion.pmDec * years;
  const scale =
    motion.parallax > 0
      ? 1 + ((motion.radialVelocity * motion.parallax) / RADIAL_VELOCITY_FACTOR) * years
      : 1;
  return [
    u0[0] * scale - sa * mra - sd * ca * mdec,
    u0[1] * scale + ca * mra - sd * sa * mdec,
    u0[2] * scale + cd * mdec,
  ];
}

/** Apparent ICRS direction of a star, before any frame rotation. */
export function apparentIcrs(frame: SkyFrame, u0: Vec3, motion: StarMotion): Vec3 {
  let w = spaceMotion(u0, motion, frame.years);
  if (motion.parallax > 0) {
    w = [
      w[0] - motion.parallax * frame.observerPos[0],
      w[1] - motion.parallax * frame.observerPos[1],
      w[2] - motion.parallax * frame.observerPos[2],
    ];
  }
  return vecNorm(vecAdd(vecNorm(w), frame.beta));
}

export interface HorizontalPosition {
  /** Azimuth from North through East, radians. */
  readonly az: number;
  /** Geometric altitude above the horizon, radians. */
  readonly alt: number;
}

/**
 * Apparent ICRS directions for a batch of stars, allocation-free.
 *
 * `u0` holds three values per star and `out` receives three. The catalogues
 * carry no radial velocities, so the space-motion scale factor is 1 and this
 * is exactly `apparentIcrs` with `radialVelocity` set to zero. The tile loader
 * calls it once per tile, for thousands of stars at a time, which is why it
 * cannot afford a temporary array per star.
 */
export function apparentIcrsBatch(
  frame: SkyFrame,
  count: number,
  u0: Float64Array,
  pmRa: Float64Array,
  pmDec: Float64Array,
  parallax: Float64Array,
  out: Float64Array,
): void {
  const { beta, observerPos, years } = frame;
  for (let i = 0; i < count; i++) {
    const j = i * 3;
    const x = u0[j];
    const y = u0[j + 1];
    const z = u0[j + 2];
    const ra = Math.atan2(y, x);
    const dec = Math.atan2(z, Math.hypot(x, y));
    const sa = Math.sin(ra);
    const ca = Math.cos(ra);
    const sd = Math.sin(dec);
    const cd = Math.cos(dec);
    const mra = pmRa[i] * years;
    const mdec = pmDec[i] * years;
    let wx = x - sa * mra - sd * ca * mdec;
    let wy = y + ca * mra - sd * sa * mdec;
    let wz = z + cd * mdec;
    const p = parallax[i];
    if (p > 0) {
      wx -= p * observerPos[0];
      wy -= p * observerPos[1];
      wz -= p * observerPos[2];
    }
    let inv = 1 / Math.hypot(wx, wy, wz);
    wx = wx * inv + beta[0];
    wy = wy * inv + beta[1];
    wz = wz * inv + beta[2];
    inv = 1 / Math.hypot(wx, wy, wz);
    out[j] = wx * inv;
    out[j + 1] = wy * inv;
    out[j + 2] = wz * inv;
  }
}

/** Apparent horizontal coordinates of a star. */
export function apparentHorizontal(
  frame: SkyFrame,
  u0: Vec3,
  motion: StarMotion,
): HorizontalPosition {
  const v = matApply(frame.eqToHor, matApply(frame.celestial.bpn, apparentIcrs(frame, u0, motion)));
  return {
    az: Math.atan2(v[0], v[1]),
    alt: Math.asin(Math.max(-1, Math.min(1, v[2]))),
  };
}

/** Apparent ICRS direction of a tile centre, which has no motion of its own. */
export function tileCenterIcrs(frame: SkyFrame, centerJ2000: Vec3): Vec3 {
  return vecNorm(vecAdd(centerJ2000, frame.beta));
}

/**
 * Offset of a point from the camera's forward axis, in camera axes.
 * This is what the vertex shader needs: `projectOffset` never forms `1 + z`.
 */
export function viewOffset(frame: SkyFrame, icrs: Vec3): Vec3 {
  const v = matApply(frame.icrsToView, icrs);
  return [v[0], v[1], v[2] - 1];
}

/** Camera-axis offset for a direction given in the horizontal frame. */
export function horizontalViewOffset(frame: SkyFrame, horizontal: Vec3): Vec3 {
  const v = matApply(frame.horToView, horizontal);
  return [v[0], v[1], v[2] - 1];
}

/** Camera-axis offset for a direction given in the true equator of date. */
export function equatorialViewOffset(frame: SkyFrame, equatorial: Vec3): Vec3 {
  const v = matApply(frame.icrsToView, matApply(matTranspose(frame.celestial.bpn), equatorial));
  return [v[0], v[1], v[2] - 1];
}

/** Camera direction -> ICRS, used to turn a clicked pixel into a sky position. */
export function viewToIcrs(frame: SkyFrame, view: Vec3): Vec3 {
  return matApply(matTranspose(frame.icrsToView), view);
}

/** Horizontal direction (East, North, Up) -> ICRS. */
export function horizontalToIcrs(frame: SkyFrame, horizontal: Vec3): Vec3 {
  return matApply(matTranspose(matMul(frame.eqToHor, frame.celestial.bpn)), horizontal);
}
