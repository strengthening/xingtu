/**
 * Reference frame transformations: ICRS -> true equator and equinox of date
 * -> local horizontal -> camera.
 *
 * Bias and precession use the IAU 2006 Fukushima-Williams angles (Capitaine &
 * Wallace 2006) - the same parametrisation ERFA and SOFA use - so the matrix is
 * formed in one step. Nutation is the IAU 1980 series, and the terrestrial link
 * includes polar motion. Everything is double precision and independent of
 * rendering or data loading.
 *
 * Rotation convention: `rotX/rotY/rotZ` in mat3.ts are *active* rotations, i.e.
 * the transpose of the coordinate rotations `R1/R2/R3` used by IERS and SOFA.
 * Every matrix below states which convention it was derived from.
 */

import { ARCSEC } from './constants';
import {
  matApply,
  matMul,
  matTranspose,
  rotX,
  rotY,
  rotZ,
  vecCross,
  vecNorm,
  type Mat3,
  type Vec3,
} from './mat3';
import { NUTATION_1980 } from './nutation80';

const TWO_PI = 2 * Math.PI;
const TURNAS = 1296000;

/** IAU 2006 mean obliquity of the ecliptic, radians. `t` = Julian centuries of TT. */
export function meanObliquity(t: number): number {
  const as =
    84381.406 +
    (-46.836769 + (-0.0001831 + (0.0020034 + (-0.000000576 - 0.0000000434 * t) * t) * t) * t) * t;
  return as * ARCSEC;
}

/** IAU 1980 nutation in longitude and obliquity, radians. */
export function nutation(t: number): { dpsi: number; deps: number } {
  const el = mod(485866.733 + (1325 * TURNAS + 715922.633) * t + 31.31 * t * t + 0.064 * t ** 3);
  const elp = mod(1287099.804 + (99 * TURNAS + 1292581.224) * t - 0.577 * t * t - 0.007 * t ** 3);
  const ef = mod(335778.877 + (1342 * TURNAS + 295263.137) * t - 13.257 * t * t + 0.011 * t ** 3);
  const ed = mod(1072261.307 + (1236 * TURNAS + 1105601.328) * t - 6.891 * t * t + 0.019 * t ** 3);
  const eo = mod(450160.28 - (5 * TURNAS + 482890.539) * t + 7.455 * t * t + 0.008 * t ** 3);

  let dpsi = 0;
  let deps = 0;
  for (const term of NUTATION_1980) {
    const arg = term.nl * el + term.nlp * elp + term.nF * ef + term.nD * ed + term.nOm * eo;
    dpsi += (term.sp + term.spt * t) * Math.sin(arg);
    deps += (term.ce + term.cet * t) * Math.cos(arg);
  }
  return { dpsi: dpsi * 1e-4 * ARCSEC, deps: deps * 1e-4 * ARCSEC };
}

function mod(arcsec: number): number {
  let a = arcsec % TURNAS;
  if (a < 0) a += TURNAS;
  return a * ARCSEC;
}

export interface BiasPrecessionAngles {
  /** Frame bias in RA, arcseconds. */
  readonly gamb: number;
  /** Obliquity of the ecliptic of the date used by the F-W angles, arcseconds. */
  readonly phib: number;
  /** Precession-bias in longitude, arcseconds. */
  readonly psib: number;
  /** Mean obliquity of the ecliptic of date, arcseconds. */
  readonly epsa: number;
}

/** IAU 2006 Fukushima-Williams bias-precession angles. `t` = Julian centuries of TT. */
export function biasPrecessionAngles(t: number): BiasPrecessionAngles {
  const t2 = t * t;
  const t3 = t2 * t;
  const t4 = t3 * t;
  const t5 = t4 * t;
  return {
    gamb:
      -0.052928 +
      10.556378 * t +
      0.4932044 * t2 -
      0.00031238 * t3 -
      0.000002788 * t4 +
      0.000000026 * t5,
    phib:
      84381.412819 -
      46.811016 * t +
      0.0511268 * t2 +
      0.00053289 * t3 -
      0.00000044 * t4 -
      0.0000000176 * t5,
    psib:
      -0.041775 +
      5038.481484 * t +
      1.5584175 * t2 -
      0.00018522 * t3 -
      0.000026452 * t4 -
      0.0000000148 * t5,
    epsa:
      84381.406 -
      46.836769 * t -
      0.0001831 * t2 +
      0.0020034 * t3 -
      0.000000576 * t4 -
      0.0000000434 * t5,
  };
}

/**
 * ICRS -> mean equator and equinox of date (IAU 2006 bias + precession).
 *
 * ERFA `eraFw2m` forms `Rx(-eps) Rz(-psi) Rx(phib) Rz(gamb)` with SOFA's
 * coordinate rotations, which are the transpose of ours.
 */
export function biasPrecessionMatrix(t: number): Mat3 {
  const a = biasPrecessionAngles(t);
  const g = a.gamb * ARCSEC;
  const p = a.phib * ARCSEC;
  const s = a.psib * ARCSEC;
  const e = a.epsa * ARCSEC;
  return matMul(rotX(e), matMul(rotZ(s), matMul(rotX(-p), rotZ(-g))));
}

/**
 * Mean of date -> true equator and equinox of date.
 *
 * ERFA `eraNumat` forms `R1(-(epsA+deps)) R3(-dpsi) R1(epsA)` with SOFA's
 * coordinate rotations, which are the transpose of ours; the same rotation in
 * the active convention is therefore `rotX(epsA+deps) rotZ(dpsi) rotX(-epsA)`.
 */
export function nutationMatrix(dpsi: number, epsA: number, deps: number): Mat3 {
  return matMul(rotX(epsA + deps), matMul(rotZ(dpsi), rotX(-epsA)));
}

export interface CelestialFrame {
  /** ICRS -> true equator and equinox of date. */
  readonly bpn: Mat3;
  /** Nutation in longitude, radians. */
  readonly dpsi: number;
  /** Nutation in obliquity, radians. */
  readonly deps: number;
  /** Mean obliquity, radians. */
  readonly epsA: number;
}

/** Bias + precession + nutation for `t` (Julian centuries of TT). */
export function celestialFrame(t: number): CelestialFrame {
  const epsA = meanObliquity(t);
  const { dpsi, deps } = nutation(t);
  const bpn = matMul(nutationMatrix(dpsi, epsA, deps), biasPrecessionMatrix(t));
  return { bpn, dpsi, deps, epsA };
}

/** Earth rotation angle from UT1 (IAU 2000), radians in [0, 2pi). */
export function earthRotationAngle(jdUt1: number): number {
  const d = jdUt1 - 2451545.0;
  const fraction = d - Math.floor(d);
  // The drift rate applies to every day since J2000, the partial day included;
  // the fraction of the day itself is added unmultiplied.
  let era = TWO_PI * (fraction + 0.779057273264 + 0.00273781191135448 * d);
  era %= TWO_PI;
  if (era < 0) era += TWO_PI;
  return era;
}

/** Greenwich mean sidereal time (IAU 2006), radians. */
export function greenwichMeanSiderealTime(jdUt1: number, t: number): number {
  const era = earthRotationAngle(jdUt1);
  const as =
    0.014506 +
    (4612.156534 + (1.3915817 + (-0.00000044 + (-0.000029956 - 0.0000000368 * t) * t) * t) * t) * t;
  let gmst = era + as * ARCSEC;
  gmst %= TWO_PI;
  if (gmst < 0) gmst += TWO_PI;
  return gmst;
}

/** Greenwich apparent sidereal time, radians. */
export function greenwichApparentSiderealTime(
  jdUt1: number,
  t: number,
  frame: CelestialFrame,
): number {
  const gmst = greenwichMeanSiderealTime(jdUt1, t);
  // The complementary terms of the equation of the equinoxes stay below 3 mas.
  let gast = gmst + frame.dpsi * Math.cos(frame.epsA + frame.deps);
  gast %= TWO_PI;
  if (gast < 0) gast += TWO_PI;
  return gast;
}

/**
 * Terrestrial (ITRS) -> true equator and equinox of date.
 *
 * ERFA `eraC2tcio` forms `[ITRS] = rpom R3(ERA) [CIRS]`, where `eraPom00`
 * builds `rpom = Rx(-yp) Ry(-xp) Rz(s')` with SOFA's coordinate rotations -
 * the transpose of ours, so the inverse is
 * `rotZ(gast) rotY(-xp) rotX(-yp)`. The TIO locator s' is below 50
 * microarcseconds per century and is dropped.
 */
export function terrestrialToEquatorial(gast: number, xp: number, yp: number): Mat3 {
  return matMul(rotZ(gast), matMul(rotY(-xp), rotX(-yp)));
}

export interface HorizontalFrame {
  /** True equator of date -> horizontal. Rows are East, North, Up. */
  readonly eqToHor: Mat3;
  /** Local apparent sidereal time, radians. */
  readonly lst: number;
}

/**
 * Build the local horizontal frame from the observer's geodetic position.
 *
 * The vertical is the geodetic normal and the meridian plane contains the
 * terrestrial pole, so polar motion is carried through rather than ignored.
 */
export function horizontalFrame(
  gast: number,
  xp: number,
  yp: number,
  lat: number,
  lon: number,
): HorizontalFrame {
  const toEq = terrestrialToEquatorial(gast, xp, yp);
  const cl = Math.cos(lat);
  const sl = Math.sin(lat);
  const up = matApply(toEq, [cl * Math.cos(lon), cl * Math.sin(lon), sl]);
  const pole = matApply(toEq, [0, 0, 1]);
  const east = vecNorm(vecCross(pole, up));
  const north = vecCross(up, east);
  return {
    eqToHor: [east[0], east[1], east[2], north[0], north[1], north[2], up[0], up[1], up[2]],
    lst: gast + lon,
  };
}

/**
 * Local horizontal -> camera frame (x right, y up, z forward).
 * `az` is measured from North through East, `alt` above the horizon.
 */
export function horizontalToView(az: number, alt: number): Mat3 {
  const ca = Math.cos(alt);
  const sa = Math.sin(alt);
  const sz = Math.sin(az);
  const cz = Math.cos(az);
  // Forward direction in (East, North, Up).
  const fx = ca * sz;
  const fy = ca * cz;
  const fz = sa;
  // Right = forward x zenith, normalised.
  let rx = fy;
  let ry = -fx;
  const rl = Math.hypot(rx, ry);
  if (rl < 1e-12) {
    rx = 1;
    ry = 0;
  } else {
    rx /= rl;
    ry /= rl;
  }
  // Up = right x forward.
  const ux = ry * fz;
  const uy = -rx * fz;
  const uz = rx * fy - ry * fx;
  return [rx, ry, 0, ux, uy, uz, fx, fy, fz];
}

/** Camera forward axis in (East, North, Up) for an az/alt pair. */
export function viewDirection(az: number, alt: number): Vec3 {
  const ca = Math.cos(alt);
  return [ca * Math.sin(az), ca * Math.cos(az), Math.sin(alt)];
}

/** Horizontal -> true equator of date. */
export function horizontalToEquatorial(frame: HorizontalFrame): Mat3 {
  return matTranspose(frame.eqToHor);
}
