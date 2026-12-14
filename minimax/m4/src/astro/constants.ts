/** Angular and physical constants. All angles in radians unless stated. */

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;
export const ARCSEC = DEG / 3600;
export const MAS = ARCSEC / 1000;

/** Seconds per day. */
export const DAY = 86400;
/** Days per Julian year. */
export const JULIAN_YEAR = 365.25;
/** Julian date of J2000.0. */
export const J2000 = 2451545.0;
/** Modified Julian Date offset. */
export const MJD_OFFSET = 2400000.5;

export const AU_KM = 149597870.7;
/** Speed of light, km/s. */
export const C_KM_S = 299792.458;
/** Earth equatorial radius, km. */
export const EARTH_RADIUS_KM = 6378.137;
/** Earth equatorial radius in AU. */
export const EARTH_RADIUS_AU = EARTH_RADIUS_KM / AU_KM;
/** Mean Earth angular rotation rate, rad/s. */
export const EARTH_OMEGA = 7.292115e-5;
/** Seconds of TT per Julian century. */
export const CENTURY = 36525;

/** Milliarcsecond -> radian, and friends, for catalog values. */
export const MAS_TO_RAD = MAS;
export const DEG_TO_RAD = DEG;
