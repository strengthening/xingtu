/**
 * Star catalogue: HEALPix tiles loaded on demand by field of view and
 * magnitude.
 *
 * The precision arrangement is the point of this module. Each tile stores its
 * stars as offsets from the tile centre in J2000 axes, which keeps every
 * stored number small. When a tile arrives - and again whenever the epoch
 * drifts - `computeApparent` runs the full astrometric chain in double
 * precision, once per tile, and stores each star's offset from the *apparent*
 * tile centre. After that the per-frame work is a single rotation of the tile
 * centre, so the vertex shader never has to form `1 + z` from two numbers that
 * are both close to 1.
 */

import { apparentIcrsBatch, tileCenterIcrs, viewToIcrs, type SkyFrame } from '../astro/astrometry';
import type { Vec3 } from '../astro/mat3';
import { maxProjectedRadius, type Viewport } from '../astro/projection';
import { fetchFloat32, isAbort } from './binary';
import { STAR_FLOATS, STAR_OFFSET, type SkyManifest, type TierInfo } from './manifest';

/**
 * Extra angular margin, radians, added to every tile cone.
 *
 * Aberration moves the apparent tile centre by up to 20" from the J2000 centre
 * the geometry file holds, and a tile's stars spread slightly beyond its
 * geometric radius once proper motion is applied.
 */
const CULL_MARGIN = 1.5e-3;

/** Recompute a tile's apparent offsets once the epoch has drifted this far, years. */
const EPOCH_TOLERANCE = 0.004;

const MAX_CONCURRENT_LOADS = 6;

/**
 * Tiles kept in memory. The whole catalogue is 4,044 tiles and about 100 MiB,
 * so it is never held at once; tiles that fall out of use are dropped and
 * refetched if the view comes back.
 */
const MAX_RESIDENT_TILES = 1400;

export interface StarTile {
  readonly tier: number;
  readonly ipix: number;
  readonly order: number;
  /** J2000 ICRS direction of the tile centre. */
  readonly centre: Vec3;
  /** Angular radius of the tile, radians. */
  readonly radius: number;
  readonly count: number;
  /** The file record, `STAR_FLOATS` floats per star. */
  readonly raw: Float32Array;
  /** Offset from the apparent tile centre, three floats per star. */
  apparent: Float32Array;
  /** Apparent ICRS direction of the tile centre, for picking and labels. */
  apparentCentre: Vec3;
  /** Julian years since J2000 that `apparent` was computed for. */
  epoch: number;
  /** Bumped whenever `apparent` is rewritten, so the renderer can re-upload. */
  revision: number;
  /** Update counter at which this tile was last drawn. */
  lastUsed: number;
}

/** Tile centres and cone radii for one HEALPix order. */
class TileGeometry {
  readonly count: number;
  /** Tile cone half angle including the margin. */
  private readonly angle: Float32Array;
  private readonly cosRadius: Float32Array;
  private readonly sinRadius: Float32Array;
  private readonly order: Int32Array;

  constructor(
    readonly healpixOrder: number,
    private readonly data: Float32Array,
  ) {
    this.count = data.length / 4;
    this.angle = new Float32Array(this.count);
    this.cosRadius = new Float32Array(this.count);
    this.sinRadius = new Float32Array(this.count);
    this.order = new Int32Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const a = Math.min(Math.PI, data[i * 4 + 3] + CULL_MARGIN);
      this.angle[i] = a;
      this.cosRadius[i] = Math.cos(a);
      this.sinRadius[i] = Math.sin(a);
      this.order[i] = i;
    }
  }

  centre(ipix: number): Vec3 {
    const o = ipix * 4;
    return [this.data[o], this.data[o + 1], this.data[o + 2]];
  }

  radius(ipix: number): number {
    return this.data[ipix * 4 + 3];
  }

  /**
   * Indices of the tiles intersecting the cone of half-angle `halfAngle`
   * around `forward`, written to `out` as `[ipix, cosAngle]` pairs sorted
   * nearest first. Returns the number of tiles.
   */
  visible(forward: Vec3, halfAngle: number, out: Float32Array): number {
    const cosHalf = Math.cos(halfAngle);
    const sinHalf = Math.sin(halfAngle);
    const data = this.data;
    const { angle, cosRadius, sinRadius } = this;
    let n = 0;
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      const c = data[o] * forward[0] + data[o + 1] * forward[1] + data[o + 2] * forward[2];
      // Two caps intersect when the angle between their axes is at most the sum
      // of their half angles; past a hemisphere the test is vacuous.
      if (halfAngle + angle[i] < Math.PI && c < cosHalf * cosRadius[i] - sinHalf * sinRadius[i]) {
        continue;
      }
      out[n * 2] = i;
      out[n * 2 + 1] = c;
      n++;
    }
    const ranked = this.order.subarray(0, n);
    ranked.sort((a, b) => out[b * 2 + 1] - out[a * 2 + 1]);
    const sorted = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) {
      sorted[k * 2] = out[ranked[k] * 2];
      sorted[k * 2 + 1] = out[ranked[k] * 2 + 1];
    }
    out.set(sorted);
    return n;
  }
}

interface PendingLoad {
  readonly key: string;
  readonly tier: TierInfo;
  readonly ipix: number;
  readonly controller: AbortController;
}

export class StarCatalog {
  private readonly geometry = new Map<number, TileGeometry>();
  private readonly tiles = new Map<string, StarTile>();
  private readonly loading = new Map<string, PendingLoad>();
  private queue: PendingLoad[] = [];
  private readonly visibleBuffer = new Float32Array(4096 * 2);
  private readonly wanted: string[] = [];
  private readonly drawList: StarTile[] = [];
  private evicted: string[] = [];
  private frameCount = 0;

  private scratchU0 = new Float64Array(0);
  private scratchPmRa = new Float64Array(0);
  private scratchPmDec = new Float64Array(0);
  private scratchParallax = new Float64Array(0);
  private scratchOut = new Float64Array(0);

  private constructor(readonly manifest: SkyManifest) {}

  static async create(manifest: SkyManifest): Promise<StarCatalog> {
    const catalog = new StarCatalog(manifest);
    const orders = new Set(manifest.tiers.map((tier) => tier.order));
    await Promise.all(
      [...orders].map(async (order) => {
        const data = await fetchFloat32(`geometry/${order}.bin`);
        catalog.geometry.set(order, new TileGeometry(order, data));
      }),
    );
    return catalog;
  }

  /** Tiers whose magnitude range the current limit reaches into. */
  private tiersFor(limitMagnitude: number): TierInfo[] {
    const result: TierInfo[] = [];
    let previous = -Infinity;
    for (const tier of this.manifest.tiers) {
      if (limitMagnitude > previous) result.push(tier);
      previous = tier.maxMagnitude;
    }
    return result;
  }

  /**
   * Decide what this view needs, start loading it and rebuild the draw list.
   *
   * Call once per frame. Requests that fell out of view are aborted; tiles
   * already resident are kept, so panning back does not refetch.
   */
  update(frame: SkyFrame, viewport: Viewport, limitMagnitude: number): void {
    const forward = viewToIcrs(frame, [0, 0, 1]);
    const halfAngle = 2 * Math.atan(maxProjectedRadius(viewport)) + CULL_MARGIN;
    this.frameCount++;

    this.wanted.length = 0;
    this.drawList.length = 0;
    for (const tier of this.tiersFor(limitMagnitude)) {
      const geometry = this.geometry.get(tier.order);
      if (!geometry) continue;
      const count = geometry.visible(forward, halfAngle, this.visibleBuffer);
      for (let k = 0; k < count; k++) {
        const ipix = this.visibleBuffer[k * 2];
        const key = `${tier.id}/${ipix}`;
        this.wanted.push(key);
        const tile = this.tiles.get(key);
        if (tile) {
          // A tile that just arrived has no apparent place yet; computing it
          // here rather than waiting for `refresh` keeps it from being drawn
          // once at a meaningless position.
          if (Number.isNaN(tile.epoch)) this.computeApparent(tile, frame);
          tile.lastUsed = this.frameCount;
          this.drawList.push(tile);
        } else {
          this.enqueue(key, tier, ipix);
        }
      }
    }

    // Drop queued work that is no longer wanted, then pump the queue.
    const wanted = new Set(this.wanted);
    for (const load of this.queue) {
      if (!wanted.has(load.key)) load.controller.abort();
    }
    this.queue = this.queue.filter((load) => wanted.has(load.key));
    this.pump();
    this.evict();
  }

  /** Keys of tiles dropped since the last call, so the renderer can free GPU buffers. */
  drainEvictions(): string[] {
    const out = this.evicted;
    this.evicted = [];
    return out;
  }

  /** Drop the least recently drawn tiles that are not in the current view. */
  private evict(): void {
    if (this.tiles.size <= MAX_RESIDENT_TILES) return;
    const stale: { key: string; lastUsed: number }[] = [];
    for (const [key, tile] of this.tiles) {
      if (tile.lastUsed !== this.frameCount) stale.push({ key, lastUsed: tile.lastUsed });
    }
    stale.sort((a, b) => a.lastUsed - b.lastUsed);
    let excess = this.tiles.size - MAX_RESIDENT_TILES;
    for (const entry of stale) {
      if (excess <= 0) break;
      this.tiles.delete(entry.key);
      this.evicted.push(entry.key);
      excess--;
    }
  }

  /** Resident tiles that intersect the view, in tier order. */
  get visibleTiles(): readonly StarTile[] {
    return this.drawList;
  }

  /** Stars currently resident across every loaded tile. */
  get residentStars(): number {
    let total = 0;
    for (const tile of this.tiles.values()) total += tile.count;
    return total;
  }

  get residentTiles(): number {
    return this.tiles.size;
  }

  private enqueue(key: string, tier: TierInfo, ipix: number): void {
    if (this.loading.has(key)) return;
    if (this.queue.some((load) => load.key === key)) return;
    this.queue.push({ key, tier, ipix, controller: new AbortController() });
  }

  private pump(): void {
    while (this.loading.size < MAX_CONCURRENT_LOADS && this.queue.length > 0) {
      const load = this.queue.shift();
      if (!load) break;
      this.loading.set(load.key, load);
      void this.load(load);
    }
  }

  private async load(load: PendingLoad): Promise<void> {
    try {
      const raw = await fetchFloat32(`stars/${load.tier.id}/${load.ipix}.bin`, load.controller.signal);
      const count = raw.length / STAR_FLOATS;
      const geometry = this.geometry.get(load.tier.order);
      if (!geometry) return;
      const tile: StarTile = {
        tier: load.tier.id,
        ipix: load.ipix,
        order: load.tier.order,
        centre: geometry.centre(load.ipix),
        radius: geometry.radius(load.ipix),
        count,
        raw,
        apparent: new Float32Array(count * 3),
        apparentCentre: [0, 0, 0],
        epoch: Number.NaN,
        revision: 0,
        lastUsed: 0,
      };
      this.tiles.set(load.key, tile);
    } catch (error) {
      if (!isAbort(error)) {
        console.warn(`star tile ${load.key} failed to load`, error);
      }
    } finally {
      this.loading.delete(load.key);
      this.pump();
    }
  }

  /**
   * Recompute apparent offsets for tiles whose epoch has drifted.
   *
   * Returns how many tiles were refreshed. `budgetMs` bounds the work per
   * call so a fast time-lapse cannot stall a frame; tiles that miss their turn
   * are simply one tolerance behind, which is under an arcsecond.
   */
  refresh(frame: SkyFrame, budgetMs: number): number {
    const deadline = performance.now() + budgetMs;
    let refreshed = 0;
    for (const tile of this.tiles.values()) {
      if (Math.abs(frame.years - tile.epoch) <= EPOCH_TOLERANCE) continue;
      this.computeApparent(tile, frame);
      refreshed++;
      if (performance.now() >= deadline) break;
    }
    return refreshed;
  }

  /** Run the astrometric chain for one tile and store its apparent offsets. */
  private computeApparent(tile: StarTile, frame: SkyFrame): void {
    const n = tile.count;
    if (this.scratchPmRa.length < n) {
      this.scratchU0 = new Float64Array(n * 3);
      this.scratchPmRa = new Float64Array(n);
      this.scratchPmDec = new Float64Array(n);
      this.scratchParallax = new Float64Array(n);
      this.scratchOut = new Float64Array(n * 3);
    }
    const { scratchU0: u0, scratchPmRa: pmRa, scratchPmDec: pmDec } = this;
    const { scratchParallax: parallax, scratchOut: out } = this;
    const raw = tile.raw;
    const [cx, cy, cz] = tile.centre;
    for (let i = 0; i < n; i++) {
      const o = i * STAR_FLOATS;
      const x = cx + raw[o + STAR_OFFSET.x];
      const y = cy + raw[o + STAR_OFFSET.y];
      const z = cz + raw[o + STAR_OFFSET.z];
      const inv = 1 / Math.hypot(x, y, z);
      u0[i * 3] = x * inv;
      u0[i * 3 + 1] = y * inv;
      u0[i * 3 + 2] = z * inv;
      pmRa[i] = raw[o + STAR_OFFSET.pmRa];
      pmDec[i] = raw[o + STAR_OFFSET.pmDec];
      parallax[i] = raw[o + STAR_OFFSET.parallax];
    }
    apparentIcrsBatch(frame, n, u0, pmRa, pmDec, parallax, out);

    const apparentCentre = tileCenterIcrs(frame, tile.centre);
    tile.apparentCentre = apparentCentre;
    const apparent = tile.apparent;
    for (let i = 0; i < n; i++) {
      apparent[i * 3] = out[i * 3] - apparentCentre[0];
      apparent[i * 3 + 1] = out[i * 3 + 1] - apparentCentre[1];
      apparent[i * 3 + 2] = out[i * 3 + 2] - apparentCentre[2];
    }
    tile.epoch = frame.years;
    tile.revision++;
  }

  /**
   * The star in `tile` nearest to a direction, for picking.
   *
   * `direction` is an apparent ICRS direction; `maxSeparation` bounds the
   * search. Returns the record index or -1.
   */
  static nearest(tile: StarTile, direction: Vec3, maxSeparation: number): number {
    let best = -1;
    let bestDot = Math.cos(maxSeparation);
    const apparent = tile.apparent;
    for (let i = 0; i < tile.count; i++) {
      const x = apparent[i * 3];
      const y = apparent[i * 3 + 1];
      const z = apparent[i * 3 + 2];
      const d =
        (tile.apparentCentre[0] + x) * direction[0] +
        (tile.apparentCentre[1] + y) * direction[1] +
        (tile.apparentCentre[2] + z) * direction[2];
      if (d > bestDot) {
        bestDot = d;
        best = i;
      }
    }
    return best;
  }
}
