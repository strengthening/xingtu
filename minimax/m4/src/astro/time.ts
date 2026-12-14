/**
 * Time scales: UTC -> UT1 and TT.
 *
 * UT1-UTC and polar motion come from the IERS `finals2000A` series that the
 * preprocessing step turns into `eop.bin`. Outside the tabulated range the
 * Espenak & Meeus (2006) Delta T polynomials are used instead, which is
 * accurate to roughly a second - fine for exploring distant dates, but the
 * tabulated EOP is what gives sub-arcsecond positions near the present.
 */

import { DAY, J2000, MJD_OFFSET, CENTURY } from './constants';

/** TAI-UTC (leap seconds) since the UTC scale was introduced in 1972. */
const LEAP_SECONDS: ReadonlyArray<readonly [mjd: number, deltaAt: number]> = [
  [41317, 10], // 1972-01-01
  [41499, 11],
  [41683, 12],
  [42048, 13],
  [42413, 14],
  [42778, 15],
  [43144, 16],
  [43509, 17],
  [43874, 18],
  [44239, 19],
  [44786, 20],
  [45151, 21],
  [45516, 22],
  [46247, 23],
  [47161, 24],
  [47892, 25],
  [48257, 26],
  [48804, 27],
  [49169, 28],
  [49534, 29],
  [50083, 30],
  [50630, 31],
  [51179, 32],
  [53736, 33],
  [54832, 34],
  [56109, 35],
  [57204, 36],
  [57754, 37], // 2017-01-01
];

export interface EarthOrientationTable {
  /** Modified Julian Dates, ascending. */
  readonly mjd: Float64Array;
  /** UT1-UTC in seconds. */
  readonly ut1MinusUtc: Float32Array;
  /** Polar motion x in arcseconds. */
  readonly xp: Float32Array;
  /** Polar motion y in arcseconds. */
  readonly yp: Float32Array;
}

export interface TimeContext {
  /** Julian date on the UTC scale. */
  readonly jdUtc: number;
  /** Julian date on the TT scale. */
  readonly jdTt: number;
  /** Julian date on the UT1 scale. */
  readonly jdUt1: number;
  /** TT-UT1 in seconds. */
  readonly deltaT: number;
  /** Polar motion x in radians. */
  readonly xp: number;
  /** Polar motion y in radians. */
  readonly yp: number;
  /** Julian centuries of TT since J2000.0. */
  readonly t: number;
}

/** Julian date of a JavaScript Date (UTC). */
export function jdFromDate(date: Date): number {
  return date.getTime() / 86400000 + 2440587.5;
}

/** JavaScript Date (UTC) for a Julian date. */
export function dateFromJd(jd: number): Date {
  return new Date((jd - 2440587.5) * 86400000);
}

/** Calendar year (fractional) for a Julian date. */
export function yearFromJd(jd: number): number {
  return 2000 + (jd - J2000) / 365.25;
}

/**
 * Espenak & Meeus (2006) Delta T = TT-UT1 in seconds.
 * Used only where the tabulated Earth orientation does not reach.
 */
export function deltaTModel(jd: number): number {
  const y = yearFromJd(jd);
  if (y >= 2005 && y < 2050) {
    const t = y - 2000;
    return 62.92 + 0.32217 * t + 0.005589 * t * t;
  }
  if (y >= 1986 && y < 2005) {
    const t = y - 2000;
    return (
      63.86 +
      0.3345 * t -
      0.060374 * t * t +
      0.0017275 * t ** 3 +
      0.000651814 * t ** 4 +
      0.00002373599 * t ** 5
    );
  }
  if (y >= 1961 && y < 1986) {
    const t = y - 1975;
    return 45.45 + 1.067 * t - (t * t) / 260 - (t * t * t) / 718;
  }
  if (y >= 1941 && y < 1961) {
    const t = y - 1950;
    return 29.07 + 0.407 * t - (t * t) / 233 + (t * t * t) / 2547;
  }
  if (y >= 1920 && y < 1941) {
    const t = y - 1920;
    return 21.2 + 0.84493 * t - 0.0761 * t * t + 0.0020936 * t * t * t;
  }
  if (y >= 1900 && y < 1920) {
    const t = y - 1900;
    return -2.79 + 1.494119 * t - 0.0598939 * t * t + 0.0061966 * t ** 3 - 0.000197 * t ** 4;
  }
  if (y >= 2050 && y < 2150) {
    const u = (y - 1820) / 100;
    return -20 + 32 * u * u - 0.5628 * (2150 - y);
  }
  const u = (y - 1820) / 100;
  return -20 + 32 * u * u;
}

/** TT-UTC in seconds. */
export function ttMinusUtc(jdUtc: number): number {
  const mjd = jdUtc - MJD_OFFSET;
  if (mjd < LEAP_SECONDS[0][0]) return deltaTModel(jdUtc);
  let deltaAt = LEAP_SECONDS[0][1];
  for (const [start, value] of LEAP_SECONDS) {
    if (mjd >= start) deltaAt = value;
    else break;
  }
  return 32.184 + deltaAt;
}

export interface EarthOrientation {
  ut1MinusUtc: number;
  xp: number;
  yp: number;
}

/** Linear interpolation in the tabulated EOP, or null outside its range. */
export function lookupEarthOrientation(
  table: EarthOrientationTable | null,
  jdUtc: number,
): EarthOrientation | null {
  if (!table || table.mjd.length < 2) return null;
  const mjd = jdUtc - MJD_OFFSET;
  const { mjd: xs, ut1MinusUtc, xp, yp } = table;
  if (mjd < xs[0] || mjd > xs[xs.length - 1]) return null;
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= mjd) lo = mid;
    else hi = mid;
  }
  const span = xs[hi] - xs[lo];
  const f = span > 0 ? (mjd - xs[lo]) / span : 0;
  return {
    ut1MinusUtc: ut1MinusUtc[lo] + (ut1MinusUtc[hi] - ut1MinusUtc[lo]) * f,
    xp: xp[lo] + (xp[hi] - xp[lo]) * f,
    yp: yp[lo] + (yp[hi] - yp[lo]) * f,
  };
}

/** Build every time scale needed by the astrometry pipeline. */
export function makeTimeContext(jdUtc: number, table: EarthOrientationTable | null): TimeContext {
  const eop = lookupEarthOrientation(table, jdUtc);
  const ttMinusUtcSeconds = ttMinusUtc(jdUtc);
  const jdTt = jdUtc + ttMinusUtcSeconds / DAY;
  const jdUt1 = eop ? jdUtc + eop.ut1MinusUtc / DAY : jdUtc;
  return {
    jdUtc,
    jdTt,
    jdUt1,
    deltaT: (jdTt - jdUt1) * DAY,
    xp: eop ? (eop.xp * Math.PI) / 648000 : 0,
    yp: eop ? (eop.yp * Math.PI) / 648000 : 0,
    t: (jdTt - J2000) / CENTURY,
  };
}
