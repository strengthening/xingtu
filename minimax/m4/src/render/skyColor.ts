/**
 * Display colours for the sky and the ground.
 *
 * The input is the zenith sky brightness in magnitudes per square arcsecond
 * from `astro/atmosphere`, which is an empirical model calibrated to real
 * values. Turning it into a colour is a display decision, so it lives here
 * rather than in the astronomy layer.
 */

import { DEG } from '../astro/constants';
import { NATURAL_DARK_SKY } from '../astro/atmosphere';

export type Rgb = readonly [number, number, number];

export interface SkyColors {
  readonly zenith: Rgb;
  readonly horizon: Rgb;
  /** Scattered moonlight, added around the Moon's direction. */
  readonly moonGlow: Rgb;
  /** Twilight glow, added around the Sun's direction. */
  readonly twilight: Rgb;
  readonly ground: Rgb;
  readonly groundDeep: Rgb;
}

const NIGHT_ZENITH: Rgb = [0.01, 0.014, 0.028];
const NIGHT_HORIZON: Rgb = [0.026, 0.034, 0.056];
const GLOW: Rgb = [0.085, 0.115, 0.2];
const DAY_ZENITH: Rgb = [0.16, 0.32, 0.66];
const DAY_HORIZON: Rgb = [0.52, 0.66, 0.84];
const TWILIGHT: Rgb = [0.85, 0.42, 0.16];
const MOONLIGHT: Rgb = [0.1, 0.125, 0.17];
const GROUND: Rgb = [0.032, 0.036, 0.032];
const GROUND_DEEP: Rgb = [0.008, 0.009, 0.011];
const GROUND_DAY: Rgb = [0.15, 0.17, 0.13];

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function scale(a: Rgb, k: number): Rgb {
  return [a[0] * k, a[1] * k, a[2] * k];
}

function smoothstep(from: number, to: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

export interface SkyColorInput {
  /** Zenith sky brightness, mag/arcsec^2. */
  readonly zenithMagnitude: number;
  /** Contribution of moonlight alone, mag/arcsec^2. 99 when the Moon is down. */
  readonly moonlightMagnitude: number;
  /** Sun altitude, radians. */
  readonly sunAltitude: number;
  /** 0 turns the atmosphere off, 1 is a clear natural sky. */
  readonly atmosphere: number;
}

export function skyColors(input: SkyColorInput): SkyColors {
  const { atmosphere } = input;
  const sunDeg = input.sunAltitude / DEG;

  // Brightening above a natural dark sky, on a scale where a full Moon
  // overhead or a bright city saturates.
  const excess = Math.max(0, 10 ** (-0.4 * (input.zenithMagnitude - NATURAL_DARK_SKY)) - 1);
  const glow = (1 - Math.exp(-0.3 * excess)) * atmosphere;

  const day = smoothstep(-7, 9, sunDeg) * atmosphere;
  const zenith = mix(mix(NIGHT_ZENITH, GLOW, glow), DAY_ZENITH, day);
  const horizon = mix(mix(NIGHT_HORIZON, scale(GLOW, 1.5), glow), DAY_HORIZON, day);

  // Twilight: strongest when the Sun is a little below the horizon, gone once
  // it is well up or well down.
  const twilightStrength =
    smoothstep(-20, -6, sunDeg) * (1 - smoothstep(-1, 8, sunDeg)) * atmosphere;
  const twilight = scale(TWILIGHT, 0.55 * twilightStrength);

  const moonExcess = Math.max(0, 10 ** (-0.4 * (input.moonlightMagnitude - NATURAL_DARK_SKY)) - 1);
  const moonStrength = (1 - Math.exp(-0.12 * moonExcess)) * atmosphere * (1 - day);
  const moonGlow = scale(MOONLIGHT, 0.12 * moonStrength);

  return {
    zenith,
    horizon,
    moonGlow,
    twilight,
    ground: mix(GROUND, GROUND_DAY, day * 0.6),
    groundDeep: mix(GROUND_DEEP, GROUND_DAY, day * 0.35),
  };
}
