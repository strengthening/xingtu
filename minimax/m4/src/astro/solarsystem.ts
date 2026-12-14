/**
 * Earth, Sun, Moon and planets.
 *
 * Positions come from astronomy-engine (MIT), which implements VSOP87 for the
 * planets and a truncated ELP/MPP02 for the Moon. Its `Equator` already returns
 * the *apparent topocentric* place of date, including light-time, aberration,
 * precession and nutation, so the only thing left is to rotate into the local
 * horizontal frame with our own matrix.
 */

import {
  BaryState,
  Body,
  Equator,
  Illumination,
  Observer as EngineObserver,
} from 'astronomy-engine';
import { DEG } from './constants';
import { matApply, type Vec3 } from './mat3';
import { dateFromJd } from './time';

export interface BarycentricState {
  /** Position, AU. */
  readonly pos: Vec3;
  /** Velocity, AU/day. */
  readonly vel: Vec3;
}

/** Barycentric state of the geocentre in ICRS axes. */
export function earthBarycentricState(jdUtc: number): BarycentricState {
  const s = BaryState(Body.Earth, dateFromJd(jdUtc));
  return { pos: [s.x, s.y, s.z], vel: [s.vx, s.vy, s.vz] };
}

export interface SolarSystemBodyDef {
  readonly id: string;
  readonly name: string;
  readonly body: Body;
  /** Approximate sRGB colour used when the body is drawn as a disc. */
  readonly color: readonly [number, number, number];
}

export const SOLAR_SYSTEM_BODIES: readonly SolarSystemBodyDef[] = [
  { id: 'sun', name: 'Sun', body: Body.Sun, color: [1.0, 0.96, 0.86] },
  { id: 'moon', name: 'Moon', body: Body.Moon, color: [0.86, 0.86, 0.84] },
  { id: 'mercury', name: 'Mercury', body: Body.Mercury, color: [0.78, 0.74, 0.68] },
  { id: 'venus', name: 'Venus', body: Body.Venus, color: [1.0, 0.95, 0.82] },
  { id: 'mars', name: 'Mars', body: Body.Mars, color: [0.95, 0.55, 0.38] },
  { id: 'jupiter', name: 'Jupiter', body: Body.Jupiter, color: [0.93, 0.88, 0.76] },
  { id: 'saturn', name: 'Saturn', body: Body.Saturn, color: [0.94, 0.87, 0.68] },
  { id: 'uranus', name: 'Uranus', body: Body.Uranus, color: [0.72, 0.88, 0.92] },
  { id: 'neptune', name: 'Neptune', body: Body.Neptune, color: [0.5, 0.66, 0.95] },
];

export interface SolarSystemBodyState {
  readonly id: string;
  readonly name: string;
  /** Apparent topocentric right ascension of date, radians. */
  readonly ra: number;
  /** Apparent topocentric declination of date, radians. */
  readonly dec: number;
  /** Topocentric distance, AU. */
  readonly distance: number;
  /** Apparent visual magnitude. */
  readonly magnitude: number;
  /** Illuminated fraction of the disc, 0..1. */
  readonly phase: number;
  /** Unit vector in the true equator and equinox of date. */
  readonly direction: Vec3;
}

/**
 * Apparent topocentric place of a solar system body.
 * `lat`/`lon` in radians, `height` in metres.
 */
export function solarSystemBodyState(
  def: SolarSystemBodyDef,
  jdUtc: number,
  lat: number,
  lon: number,
  height: number,
): SolarSystemBodyState {
  const date = dateFromJd(jdUtc);
  const observer = new EngineObserver(lat / DEG, lon / DEG, height);
  const eq = Equator(def.body, date, observer, true, true);
  const illum = Illumination(def.body, date);
  const ra = eq.ra * 15 * DEG;
  const dec = eq.dec * DEG;
  const cd = Math.cos(dec);
  return {
    id: def.id,
    name: def.name,
    ra,
    dec,
    distance: eq.dist,
    magnitude: illum.mag,
    phase: illum.phase_fraction,
    direction: [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)],
  };
}

/** Direction of a body in the local horizontal frame (East, North, Up). */
export function bodyHorizontalDirection(eqToHor: readonly number[], dir: Vec3): Vec3 {
  return matApply(eqToHor as never, dir);
}
