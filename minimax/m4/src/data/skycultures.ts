/** Loader for `public/sky/skycultures.json`. */

import { fetchJson } from './binary';
import type { Vec3 } from '../astro/mat3';

export interface ConstellationFigure {
  readonly id: string;
  readonly name: string | null;
  readonly native: string | null;
  readonly pronounce: string | null;
  /** Direction the figure's name is drawn at, ICRS J2000. */
  readonly center: Vec3;
  /** Line segments as flat `[x, y, z, x, y, z, ...]`, ICRS J2000. */
  readonly segments: Float32Array;
}

export interface SkyCulture {
  readonly id: string;
  readonly label: string;
  readonly constellations: readonly ConstellationFigure[];
}

interface RawFigure {
  id: string;
  name: string | null;
  native: string | null;
  pronounce: string | null;
  center: number[];
  segments: number[];
}

export async function loadSkyCultures(file: string): Promise<SkyCulture[]> {
  const raw = await fetchJson<{ cultures: { id: string; label: string; constellations: RawFigure[] }[] }>(
    file,
  );
  return raw.cultures.map((culture) => ({
    id: culture.id,
    label: culture.label,
    constellations: culture.constellations.map((figure) => ({
      id: figure.id,
      name: figure.name,
      native: figure.native,
      pronounce: figure.pronounce,
      center: figure.center as Vec3,
      segments: new Float32Array(figure.segments),
    })),
  }));
}
