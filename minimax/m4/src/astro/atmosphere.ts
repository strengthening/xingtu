/**
 * Atmosphere: refraction, air mass, extinction and sky brightness.
 *
 * The sky brightness model is empirical rather than physical. It is calibrated
 * to well-known zenith values (21.6 mag/arcsec^2 for a natural dark sky, about
 * 18 for a full Moon overhead, about 17.4 at nautical twilight) and is meant to
 * drive the renderer's limiting magnitude and background colour, not to be a
 * radiometric measurement.
 */

import { DEG } from './constants';

const ARCMIN = DEG / 60;

/** Zenith V magnitude per square arcsecond of a natural, moonless dark sky. */
export const NATURAL_DARK_SKY = 21.6;
/**
 * Zenith brightness of a fully sunlit sky. Spreading the Sun's light over the
 * hemisphere gives about 1.4 mag/arcsec^2, and scaling a moonlit sky up by the
 * Sun/Moon flux ratio gives about 4, so 2 is used as the floor.
 */
export const DAY_SKY = 2;
/** Largest air mass the Kasten-Young formula is trusted to. */
const MAX_AIR_MASS = 40;

/** Saemundsson (1986) refraction in radians, for a true (airless) altitude. */
export function refraction(altTrue: number, pressureHpa: number, temperatureC: number): number {
  // The fit has a pole at 89.89 degrees, where the tangent changes sign and the
  // result explodes, so the zenith is clamped just short of it.
  const h = Math.min(altTrue / DEG, 89.8);
  if (h < -1.9) return 0;
  const arcmin = 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG);
  return arcmin * ARCMIN * (pressureHpa / 1010) * (283 / (273 + temperatureC));
}

/** Kasten & Young (1989) relative air mass. */
export function airMass(alt: number): number {
  const h = Math.max(alt / DEG, -1);
  return Math.min(MAX_AIR_MASS, 1 / (Math.sin(h * DEG) + 0.50572 * (h + 6.07995) ** -1.6364));
}

/** Extinction in magnitudes: the coefficient is per unit air mass. */
export function extinction(airMassValue: number, coefficient: number): number {
  return coefficient * airMassValue;
}

/** Visual magnitude of the Moon at a given phase angle, radians. */
export function moonMagnitude(phaseAngle: number): number {
  const a = phaseAngle / DEG;
  return -12.73 + 0.026 * a + 4e-9 * a ** 4;
}

export interface SkyBrightnessInput {
  /** Sun altitude, radians. */
  readonly sunAltitude: number;
  /** Moon altitude, radians. */
  readonly moonAltitude: number;
  /** Moon phase angle, radians (0 = full, pi = new). */
  readonly moonPhaseAngle: number;
  /** Light pollution, 0 (dark site) to 1 (inner city). */
  readonly lightPollution: number;
}

export interface SkyBrightness {
  /** Zenith V magnitude per square arcsecond. */
  readonly zenith: number;
  /** The three contributions, each in the same units. */
  readonly twilight: number;
  readonly moonlight: number;
  readonly lightPollution: number;
}

/** Zenith sky brightness from twilight, moonlight and light pollution. */
export function skyBrightness(input: SkyBrightnessInput): SkyBrightness {
  const sunDeg = input.sunAltitude / DEG;
  let twilight: number;
  if (sunDeg <= -18) twilight = NATURAL_DARK_SKY;
  else if (sunDeg <= 0) twilight = NATURAL_DARK_SKY - 0.35 * (sunDeg + 18);
  else twilight = Math.max(DAY_SKY, NATURAL_DARK_SKY - 6.3 - 1.5 * sunDeg);

  let moonlight = 99;
  if (input.moonAltitude > 0) {
    const flux = 10 ** (-0.4 * (moonMagnitude(input.moonPhaseAngle) + 12.73));
    moonlight = 18.0 - 2.5 * Math.log10(flux) + 0.25 * airMass(input.moonAltitude);
  }

  const pollution = Math.max(0, Math.min(1, input.lightPollution));
  const pollutedMagnitude = NATURAL_DARK_SKY - 4.6 * pollution;
  // Only the flux a city adds on top of the natural background counts; the
  // natural sky is already carried by the twilight term.
  const pollutionFlux = Math.max(
    0,
    10 ** (-0.4 * pollutedMagnitude) - 10 ** (-0.4 * NATURAL_DARK_SKY),
  );

  const zenith =
    -2.5 * Math.log10(10 ** (-0.4 * twilight) + 10 ** (-0.4 * moonlight) + pollutionFlux);
  return { zenith, twilight, moonlight, lightPollution: pollutedMagnitude };
}

/**
 * Extra brightening, in magnitudes, at angular distance `rho` (radians) from the
 * Moon. Negative values mean brighter.
 */
export function moonHalo(rho: number): number {
  return -2.5 * Math.log10(1 + 3 * Math.exp(-rho / 0.25));
}

/**
 * Faintest star visible to the unaided eye at the zenith for a given sky
 * brightness. `B - 15` reproduces the usual 6.6 mag at a dark site and about
 * 3 mag under a full Moon.
 */
export function limitingMagnitude(zenithBrightness: number): number {
  return zenithBrightness - 15;
}
