/**
 * HiPS survey geometry: tile centres, tile corners and the order to draw.
 *
 * The preprocessing step writes one float32 record per tile - the centre
 * followed by the four corners in *image order* (top left, top right, bottom
 * left, bottom right) - so the renderer can map a tile's texture onto the sky
 * without knowing anything about HEALPix.
 *
 * That corner order was not guessed. `scripts/prepare.py` recovers it from the
 * children of each cell, and the choice was checked by sampling the pixels
 * along every shared edge of neighbouring tiles: only this ordering makes the
 * two tiles agree there (r = 0.89 at order 2, 0.78 at order 3, against at most
 * 0.53 for any of the other seven orientations).
 */

import type { Vec3 } from '../astro/mat3';
import { fetchFloat32, fetchJson } from './binary';

export interface HipsMeta {
  readonly orders: readonly number[];
  readonly tileOffsets: Readonly<Record<string, number>>;
  readonly tileWidth: number;
}

/** Floats per tile record: centre (3) plus four corners (12). */
const RECORD_FLOATS = 15;

/**
 * Tiles are drawn at this fraction of the screen pixel scale or sharper. The
 * image is never allowed to be blurrier than the screen by more than this
 * factor, which is what keeps the tile count bounded at wide fields.
 */
const SHARPNESS = 1;

/** Extra angle, radians, added to every tile's bounding cone for culling. */
const TILE_MARGIN = 2e-3;

export class HipsGeometry {
  private readonly start = new Map<number, number>();
  private readonly count = new Map<number, number>();
  private readonly angle = new Map<number, Float32Array>();
  private readonly cosRadius = new Map<number, Float32Array>();
  private readonly sinRadius = new Map<number, Float32Array>();
  private readonly side = new Map<number, number>();

  private constructor(
    readonly meta: HipsMeta,
    private readonly data: Float32Array,
  ) {
    const orders = meta.orders;
    for (let i = 0; i < orders.length; i++) {
      const order = orders[i];
      const from = meta.tileOffsets[String(order)];
      const to = i + 1 < orders.length ? meta.tileOffsets[String(orders[i + 1])] : data.length / RECORD_FLOATS;
      const n = to - from;
      this.start.set(order, from);
      this.count.set(order, n);

      const angle = new Float32Array(n);
      const cosRadius = new Float32Array(n);
      const sinRadius = new Float32Array(n);
      let sideSum = 0;
      for (let t = 0; t < n; t++) {
        const o = (from + t) * RECORD_FLOATS;
        let minDot = 1;
        for (let c = 0; c < 4; c++) {
          const k = o + 3 + c * 3;
          const d =
            data[o] * data[k] + data[o + 1] * data[k + 1] + data[o + 2] * data[k + 2];
          if (d < minDot) minDot = d;
        }
        // Aberration shifts the apparent sky by up to 20" against the J2000
        // geometry, so the bounding cone carries a small margin.
        const a = Math.min(Math.PI, Math.acos(Math.max(-1, Math.min(1, minDot))) + TILE_MARGIN);
        angle[t] = a;
        cosRadius[t] = Math.cos(a);
        sinRadius[t] = Math.sin(a);
        const dx = data[o + 3] * data[o + 6] + data[o + 4] * data[o + 7] + data[o + 5] * data[o + 8];
        sideSum += Math.acos(Math.max(-1, Math.min(1, dx)));
      }
      this.angle.set(order, angle);
      this.cosRadius.set(order, cosRadius);
      this.sinRadius.set(order, sinRadius);
      this.side.set(order, sideSum / n);
    }
  }

  static async create(metaFile: string, binFile: string): Promise<HipsGeometry> {
    const [meta, data] = await Promise.all([fetchJson<HipsMeta>(metaFile), fetchFloat32(binFile)]);
    if (data.length % RECORD_FLOATS !== 0) {
      throw new Error(`hips geometry: ${data.length} floats is not a whole number of tiles`);
    }
    return new HipsGeometry(meta, data);
  }

  get orders(): readonly number[] {
    return this.meta.orders;
  }

  get minOrder(): number {
    return this.meta.orders[0];
  }

  get maxOrder(): number {
    return this.meta.orders[this.meta.orders.length - 1];
  }

  tileCount(order: number): number {
    return this.count.get(order) ?? 0;
  }

  /** Angular width of a tile at `order`, radians. */
  tileSide(order: number): number {
    return this.side.get(order) ?? 0;
  }

  /** Angular size of one tile pixel at `order`, radians. */
  pixelScale(order: number): number {
    return this.tileSide(order) / this.meta.tileWidth;
  }

  centre(order: number, ipix: number): Vec3 {
    const o = ((this.start.get(order) ?? 0) + ipix) * RECORD_FLOATS;
    return [this.data[o], this.data[o + 1], this.data[o + 2]];
  }

  /** Corner `index` of a tile, in image order: 0 TL, 1 TR, 2 BL, 3 BR. */
  corner(order: number, ipix: number, index: number): Vec3 {
    const o = ((this.start.get(order) ?? 0) + ipix) * RECORD_FLOATS + 3 + index * 3;
    return [this.data[o], this.data[o + 1], this.data[o + 2]];
  }

  /**
   * Indices of the tiles at `order` whose bounding cone intersects the cone of
   * half-angle `halfAngle` around `forward`. Returns the number of indices
   * written to `out`.
   */
  visible(order: number, forward: Vec3, halfAngle: number, out: Int32Array): number {
    const from = this.start.get(order);
    const angle = this.angle.get(order);
    const cosRadius = this.cosRadius.get(order);
    const sinRadius = this.sinRadius.get(order);
    if (from === undefined || !angle || !cosRadius || !sinRadius) return 0;
    const cosHalf = Math.cos(halfAngle);
    const sinHalf = Math.sin(halfAngle);
    const data = this.data;
    const n = Math.min(cosRadius.length, out.length);
    let written = 0;
    for (let t = 0; t < n; t++) {
      const o = (from + t) * RECORD_FLOATS;
      const d = data[o] * forward[0] + data[o + 1] * forward[1] + data[o + 2] * forward[2];
      if (halfAngle + angle[t] < Math.PI && d < cosHalf * cosRadius[t] - sinHalf * sinRadius[t]) {
        continue;
      }
      out[written++] = t;
    }
    return written;
  }

  /**
   * The coarsest order whose tiles are still at least as sharp as the screen,
   * clamped to the orders that were downloaded.
   *
   * Picking the coarsest sufficient order rather than the finest available one
   * is what keeps a 180 degree view at a dozen tiles instead of three thousand.
   */
  bestOrder(fov: number, height: number): number {
    const screenScale = fov / Math.max(1, height);
    for (const order of this.meta.orders) {
      if (this.pixelScale(order) <= screenScale * SHARPNESS) return order;
    }
    return this.maxOrder;
  }
}
