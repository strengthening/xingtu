/** Types and loader for `public/sky/manifest.json`. */

import { fetchJson } from './binary';

export interface TierInfo {
  readonly id: number;
  /** Stars in this tier are fainter than the previous tier and brighter than this. */
  readonly maxMagnitude: number;
  /** HEALPix order the tier is tiled at. */
  readonly order: number;
  readonly npix: number;
  readonly count: number;
  readonly tiles: number;
  readonly bytes: number;
}

export interface DataSource {
  readonly name: string;
  readonly use: string;
  readonly url: string;
  readonly license: string;
}

export interface SkyManifest {
  readonly version: number;
  readonly generated: string;
  readonly starFields: readonly string[];
  readonly starFloats: number;
  readonly faintestMagnitude: number;
  readonly brightestMagnitude: number;
  readonly tiers: readonly TierInfo[];
  readonly files: {
    readonly eop: string;
    readonly names: string;
    readonly skycultures: string;
    readonly hipsGeometry: string;
    readonly hipsGeometryMeta: string;
  };
  readonly sources: readonly DataSource[];
}

export function loadManifest(): Promise<SkyManifest> {
  return fetchJson<SkyManifest>('manifest.json');
}

/** Number of floats per star in a tile file. */
export const STAR_FLOATS = 11;

/** Offsets, in floats, of each field within a star record. */
export const STAR_OFFSET = {
  x: 0,
  y: 1,
  z: 2,
  pmRa: 3,
  pmDec: 4,
  vmag: 5,
  bv: 6,
  parallax: 7,
  hip: 8,
  tycZone: 9,
  tycRun: 10,
} as const;

/**
 * All-sky star count brighter than a magnitude, from the tier boundaries.
 *
 * The real sky is not a power law - the counts flatten towards the Tycho-2
 * limit - so the tiers are interpolated rather than extrapolated. The result
 * drives the magnitude limit the renderer asks for at a given field of view.
 */
export function cumulativeCounts(manifest: SkyManifest): { mag: number; count: number }[] {
  const points = [{ mag: manifest.brightestMagnitude - 1, count: 1 }];
  let running = 0;
  for (const tier of manifest.tiers) {
    running += tier.count;
    points.push({ mag: tier.maxMagnitude, count: running });
  }
  return points;
}

/** Inverse of `cumulativeCounts`: the magnitude at which the sky holds `count` stars. */
export function magnitudeAtCount(manifest: SkyManifest, count: number): number {
  const points = cumulativeCounts(manifest);
  if (count <= points[0].count) return points[0].mag;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (count <= b.count) {
      const t = (Math.log(count) - Math.log(a.count)) / (Math.log(b.count) - Math.log(a.count));
      return a.mag + (b.mag - a.mag) * t;
    }
  }
  return manifest.faintestMagnitude;
}
