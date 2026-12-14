/** Loader for `public/sky/names.json`, the star label set. */

import { fetchJson } from './binary';

export interface NamedStar {
  readonly hip: number;
  readonly hd: number | null;
  /** IAU proper name, when the star has one. */
  readonly name: string | null;
  /** Bayer or Flamsteed designation, e.g. "α CMa". */
  readonly designation: string | null;
  readonly mag: number;
  readonly bv: number;
  /** J2000 right ascension, degrees. */
  readonly ra: number;
  /** J2000 declination, degrees. */
  readonly dec: number;
  /** mas/yr, already multiplied by cos(dec). */
  readonly pmRa: number;
  /** mas/yr. */
  readonly pmDec: number;
  /** mas. */
  readonly parallax: number;
  readonly spect: string | null;
}

export function loadNamedStars(file: string): Promise<NamedStar[]> {
  return fetchJson<{ stars: NamedStar[] }>(file).then((raw) => raw.stars);
}
