// 星名标签与星座连线的锚点：把 HIP 编号解析到亮星文件里的记录（或连线辅助星表），
// 再按 site 计算视位置。连线端点与恒星用同一套视位置算法，所以线端严格落在星点上。

import { type Vec3 } from '@/astro/vector.ts';
import { starApparentApprox, type StarAstro } from '@/astro/stars.ts';
import { STAR_RECORD_SIZE } from '@/data/star-format.ts';
import type { StarName, SkyData } from '@/data/sky-data.ts';
import type { StarTile } from '@/data/star-tiles.ts';
import type { StarFrame } from './star-frame.ts';
import type { SiteState } from '@/astro/observer.ts';

export interface Anchor {
  hip: number;
  astro: StarAstro;
  /** V 星等 */
  mag: number;
  name?: StarName;
  /** 在 anchors 数组里的下标 */
  idx: number;
}

export interface LineSet {
  /** 每条折线是一串锚点下标 */
  polylines: number[][];
}

/**
 * 一组连线（西方星座或星官）：HIP 折线 → 锚点下标折线。
 * 没有位置的端点会让整条折线被丢弃（返回丢弃计数）。
 */
export function buildLineSet(
  lines: readonly number[][],
  byHip: ReadonlyMap<number, Anchor>,
  fallback: ReadonlyMap<number, [number, number, number]>,
): { polylines: number[][]; missing: number } {
  const polylines: number[][] = [];
  let missing = 0;
  for (const line of lines) {
    const idx: number[] = [];
    let ok = true;
    for (const hip of line) {
      const a = byHip.get(hip);
      const ls = a ? undefined : fallback.get(hip);
      if (!a && !ls) {
        missing++;
        ok = false;
        break;
      }
      idx.push(a ? a.idx : -1);
    }
    if (ok && idx.length >= 2) polylines.push(idx);
  }
  return { polylines, missing };
}

/** HIP 编号 → 亮星文件记录下标。 */
export function hipIndex(bright: StarTile): Map<number, number> {
  const view = new DataView(
    bright.records.buffer,
    bright.records.byteOffset,
    bright.records.byteLength,
  );
  const n = bright.records.byteLength / STAR_RECORD_SIZE;
  const map = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const hip = view.getUint32(i * STAR_RECORD_SIZE + 20, true);
    if (hip !== 0) map.set(hip, i);
  }
  return map;
}

export class SkyAnchors {
  readonly anchors: Anchor[] = [];
  readonly byHip = new Map<number, Anchor>();
  /** 按星等升序的锚点下标（标签候选顺序） */
  order: number[] = [];
  readonly western: LineSet = { polylines: [] };
  readonly chinese: LineSet = { polylines: [] };
  /** 视方向（GCRS），每星 3 个 */
  dirsGcrs = new Float64Array(0);
  /** 地平系视方向（含折射），每星 3 个 */
  dirsHor = new Float64Array(0);
  /** 真高度角（弧度） */
  alts = new Float64Array(0);
  /** 视位置对应的 site（避免重复计算） */
  private siteKey = '';

  /**
   * 用亮星文件与天空文化数据解析锚点：星名表里的星 + 连线端点。
   * 返回找不到位置的连线端点数。
   */
  resolve(bright: StarTile, sky: SkyData): number {
    const index = hipIndex(bright);
    const view = new DataView(
      bright.records.buffer,
      bright.records.byteOffset,
      bright.records.byteLength,
    );
    const add = (hip: number, name: StarName | undefined): void => {
      const i = index.get(hip);
      const ls = i === undefined ? sky.lineStars.get(hip) : undefined;
      if (i === undefined && !ls) return;
      let a: Anchor;
      if (i !== undefined) {
        const o = i * STAR_RECORD_SIZE;
        a = {
          hip,
          astro: {
            ra: ((view.getUint32(o, true) / 4294967296) * 360 * Math.PI) / 180,
            dec: ((view.getInt32(o + 4, true) / 2147483647) * 90 * Math.PI) / 180,
            pmRa: view.getInt16(o + 8, true),
            pmDec: view.getInt16(o + 10, true),
            parallax: view.getInt16(o + 12, true) / 10,
            radialVelocity: name?.rv ?? 0,
            epoch: view.getUint8(o + 18)! & 1 ? 1991.25 : 2000,
          },
          mag: view.getUint16(o + 14, true) / 100 - 4,
          name,
          idx: this.anchors.length,
        };
      } else {
        const l = ls!;
        a = {
          hip,
          astro: {
            ra: (l[0] * Math.PI) / 180,
            dec: (l[1] * Math.PI) / 180,
            pmRa: 0,
            pmDec: 0,
            parallax: 0,
            radialVelocity: 0,
            epoch: 1991.25,
          },
          mag: l[2],
          name,
          idx: this.anchors.length,
        };
      }
      this.anchors.push(a);
      this.byHip.set(hip, a);
    };
    for (const [hip, name] of sky.names) add(hip, name);
    // 连线端点：先补齐锚点，再建折线
    for (const c of sky.western)
      for (const line of c.lines)
        for (const hip of line) if (!this.byHip.has(hip)) add(hip, undefined);
    for (const c of sky.chinese)
      for (const line of c.lines)
        for (const hip of line) if (!this.byHip.has(hip)) add(hip, undefined);
    const w = buildLineSet(
      sky.western.flatMap((c) => c.lines),
      this.byHip,
      sky.lineStars,
    );
    const h = buildLineSet(
      sky.chinese.flatMap((c) => c.lines),
      this.byHip,
      sky.lineStars,
    );
    this.western.polylines.length = 0;
    this.western.polylines.push(...w.polylines);
    this.chinese.polylines.length = 0;
    this.chinese.polylines.push(...h.polylines);
    this.order = this.anchors
      .map((_, i) => i)
      .sort((a, b) => this.anchors[a]!.mag - this.anchors[b]!.mag);
    this.dirsGcrs = new Float64Array(3 * this.anchors.length);
    this.dirsHor = new Float64Array(3 * this.anchors.length);
    this.alts = new Float64Array(this.anchors.length);
    this.siteKey = '';
    return w.missing + h.missing;
  }

  /** 计算全部锚点的视方向（GCRS，含自行、光行差、光线偏转）。site 变化时调用。 */
  update(siteKey: string, site: SiteState): void {
    if (siteKey === this.siteKey) return;
    this.siteKey = siteKey;
    const out = this.dirsGcrs;
    const dt = site.time.yearsJ2000;
    for (let i = 0; i < this.anchors.length; i++) {
      const d = starApparentApprox(
        this.anchors[i]!.astro,
        dt,
        site.posBary,
        site.velBary,
        site.sunBaryPos,
      );
      out[3 * i] = d[0];
      out[3 * i + 1] = d[1];
      out[3 * i + 2] = d[2];
    }
  }

  /** 视方向 → 地平系（可带折射），并记录真高度角。 */
  toHorizon(frame: StarFrame, refract: ((dir: Vec3) => Vec3) | null): void {
    const m = frame.toHorizon;
    const g = this.dirsGcrs;
    const h = this.dirsHor;
    const alts = this.alts;
    const tmp: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < this.anchors.length; i++) {
      const x = g[3 * i]!;
      const y = g[3 * i + 1]!;
      const z = g[3 * i + 2]!;
      tmp[0] = m[0]! * x + m[1]! * y + m[2]! * z;
      tmp[1] = m[3]! * x + m[4]! * y + m[5]! * z;
      tmp[2] = m[6]! * x + m[7]! * y + m[8]! * z;
      alts[i] = Math.asin(Math.max(-1, Math.min(1, tmp[1])));
      const d = refract ? refract(tmp) : tmp;
      h[3 * i] = d[0];
      h[3 * i + 1] = d[1];
      h[3 * i + 2] = d[2];
    }
  }

  get length(): number {
    return this.anchors.length;
  }
}
