/** Loader for `public/sky/eop.bin`, the IERS Earth orientation table. */

import { fetchBuffer } from './binary';
import type { EarthOrientationTable } from '../astro/time';

/** Bytes per epoch: one float64 MJD plus three float32 values. */
const ROW_BYTES = 20;

/**
 * The file is a Float64Array of MJDs followed by a Float32Array of
 * `[ut1MinusUtc, xp, yp]` triples, so the row count follows from its length.
 * Both arrays are views into the one buffer the script wrote.
 */
export async function loadEarthOrientation(file: string): Promise<EarthOrientationTable> {
  const buffer = await fetchBuffer(file);
  if (buffer.byteLength % ROW_BYTES !== 0) {
    throw new Error(`${file}: ${buffer.byteLength} bytes is not a whole Earth orientation table`);
  }
  const count = buffer.byteLength / ROW_BYTES;
  const mjd = new Float64Array(buffer, 0, count);
  const values = new Float32Array(buffer, count * 8, count * 3);
  const ut1MinusUtc = new Float32Array(count);
  const xp = new Float32Array(count);
  const yp = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    ut1MinusUtc[i] = values[i * 3];
    xp[i] = values[i * 3 + 1];
    yp[i] = values[i * 3 + 2];
  }
  return { mjd, ut1MinusUtc, xp, yp };
}
