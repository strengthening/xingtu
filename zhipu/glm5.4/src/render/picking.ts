// 点选：屏幕上的一个方向 → 最近的恒星。先按历元位置粗筛（忽略光行差等 20″ 量级的修正，加余量），
// 再对少数候选星用天文核心精确计算角距。GPU 路径下也能点选任意暗星。

import type { Vec3 } from '@/astro/vector.ts';
import { anp } from '@/astro/observer.ts';
import type { SiteState } from '@/astro/observer.ts';
import { starApparentGcrs, type StarAstro } from '@/astro/stars.ts';
import { type StarRecord, STAR_RECORD_SIZE, starCountBrighterThan } from '@/data/star-format.ts';
import type { StarTile } from '@/data/star-tiles.ts';
import { readRecordAstro, recordOf, type ExactStarRef } from './exact-stars.ts';
import { horizonToIcrsApprox } from './star-frame.ts';

export interface PickedStar {
  kind: 'star';
  record: StarRecord;
  ref: ExactStarRef;
  /** 地平系方向 */
  dir: Vec3;
  /** 与点选方向的角距（弧度） */
  separation: number;
  /** 真高度角、方位角（弧度） */
  alt: number;
  az: number;
}

const astro: StarAstro = {
  ra: 0,
  dec: 0,
  pmRa: 0,
  pmDec: 0,
  parallax: 0,
  radialVelocity: 0,
  epoch: 2000,
};

/** 粗筛余量：光行差、视差与偏转合计不超过 30″，再留一点；折射开启时还要加上点选高度角处的折射量 */
const MARGIN_RAD = 60 / 206264.80624709636;

/**
 * 在给定的块集合里找离 dir 最近的星。
 * @param radius 最大角距（弧度）
 */
export function pickStar(
  dir: Vec3,
  radius: number,
  tiles: readonly StarTile[],
  magLimit: number,
  site: SiteState,
  rvByHip?: ReadonlyMap<number, number>,
  refract?: ((dir: Vec3) => Vec3) | null,
): PickedStar | null {
  const approx = horizonToIcrsApprox(site, dir);
  const minCos = Math.cos(radius + MARGIN_RAD);
  const years = site.time.yearsJ2000;
  let best: PickedStar | null = null;
  let bestDot = Math.cos(radius);
  for (const tile of tiles) {
    const view = new DataView(
      tile.records.buffer,
      tile.records.byteOffset,
      tile.records.byteLength,
    );
    const k = starCountBrighterThan(tile.header, magLimit);
    for (let i = 0; i < k; i++) {
      const o = i * STAR_RECORD_SIZE;
      const ra = (view.getUint32(o, true) / 4294967296) * ((360 * Math.PI) / 180);
      const dec = (view.getInt32(o + 4, true) / 2147483647) * ((90 * Math.PI) / 180);
      const cd = Math.cos(dec);
      if (
        cd * Math.cos(ra) * approx[0] + cd * Math.sin(ra) * approx[1] + Math.sin(dec) * approx[2] <
        minCos
      )
        continue;
      readRecordAstro(view, i, astro);
      if (rvByHip) {
        const hip = view.getUint32(o + 20, true);
        const rv = hip ? rvByHip.get(hip) : undefined;
        if (rv !== undefined) astro.radialVelocity = rv;
      }
      const g = starApparentGcrs(astro, years, site.posBary, site.velBary, site.sunBaryPos);
      const m = site.gcrsToHorizon;
      const h: Vec3 = [
        m[0]! * g[0] + m[1]! * g[1] + m[2]! * g[2],
        m[3]! * g[0] + m[4]! * g[1] + m[5]! * g[2],
        m[6]! * g[0] + m[7]! * g[1] + m[8]! * g[2],
      ];
      // 与屏幕方向比较的是折射后的视位置；高度角按真位置报告
      const v = refract ? refract(h) : h;
      const dd = v[0] * dir[0] + v[1] * dir[1] + v[2] * dir[2];
      if (dd > bestDot) {
        bestDot = dd;
        best = {
          kind: 'star',
          record: recordOf({ tile, index: i }),
          ref: { tile, index: i },
          dir: v,
          separation: Math.acos(Math.min(1, dd)),
          alt: Math.asin(Math.max(-1, Math.min(1, h[1]))),
          az: anp(Math.atan2(h[2], h[0])),
        };
      }
    }
  }
  return best;
}
