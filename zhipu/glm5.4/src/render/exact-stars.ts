// CPU 精确路径：小视场（约 ≤ 1°）时把可见恒星的位置用双精度逐星计算，再投影到屏幕。
//
// GPU 路径用 float32 逐星计算视位置，绝对误差约 0.1″（见 star-frame.ts 的测试）：视场 ≥ 1° 时不到
// 0.03 像素，但极端放大时（视场 0.02°、2000 像素高，1 像素 ≈ 0.04″）会抖动到像素级。
// 小视场里可见的恒星只有几千颗，CPU 用天文核心的精确算法计算既无抖动，又与测试验证过的
// astro/stars.ts 完全一致；GPU 只负责画精灵。
//
// 分两步：update() 算地平系方向（只在天文条件或块集合变化时重算），project() 投影并生成
// 实例数据（相机变化时每帧重算，每颗星只有十几次乘加）。

import type { Vec3 } from '@/astro/vector.ts';
import type { SiteState } from '@/astro/observer.ts';
import { starApparentGcrs, type StarAstro } from '@/astro/stars.ts';
import {
  type StarRecord,
  STAR_FLAGS,
  STAR_RECORD_SIZE,
  starCountBrighterThan,
} from '@/data/star-format.ts';
import type { StarTile } from '@/data/star-tiles.ts';
import type { ViewBasis } from './projection.ts';
import { coreSigmaPx, quickExtinction, spriteHalfPx, starAppearance } from './star-appearance.ts';
import { colorLutCoord, sampleColorLut } from './star-color.ts';

/** 每颗星的实例数据：NDC 中心、半宽高（设备像素）、线性 RGB、核心亮度、光晕振幅、核心半径比例。 */
export const EXACT_INSTANCE_FLOATS = 10;
export const EXACT_INSTANCE_BYTES = EXACT_INSTANCE_FLOATS * 4;

export interface ExactStarRef {
  tile: StarTile;
  /** 块内的记录序号 */
  index: number;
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

/** 直接从记录字节读取天文参数，不分配对象（视向速度另由 rvByHip 提供）。 */
export function readRecordAstro(view: DataView, index: number, astro: StarAstro): void {
  const o = index * STAR_RECORD_SIZE;
  astro.ra = ((view.getUint32(o, true) / 4294967296) * 360 * Math.PI) / 180;
  astro.dec = ((view.getInt32(o + 4, true) / 2147483647) * 90 * Math.PI) / 180;
  astro.pmRa = view.getInt16(o + 8, true);
  astro.pmDec = view.getInt16(o + 10, true);
  astro.parallax = view.getInt16(o + 12, true) / 10;
  astro.epoch = view.getUint8(o + 18)! & STAR_FLAGS.EPOCH_1991 ? 1991.25 : 2000;
  astro.radialVelocity = 0;
}

export function recordOf(ref: ExactStarRef): StarRecord {
  const view = new DataView(
    ref.tile.records.buffer,
    ref.tile.records.byteOffset,
    ref.tile.records.byteLength,
  );
  const o = ref.index * STAR_RECORD_SIZE;
  return {
    ra: (view.getUint32(o, true) / 4294967296) * 360,
    dec: (view.getInt32(o + 4, true) / 2147483647) * 90,
    pmRa: view.getInt16(o + 8, true),
    pmDec: view.getInt16(o + 10, true),
    plx: view.getInt16(o + 12, true) / 10,
    mag: view.getUint16(o + 14, true) / 100 - 4,
    bv: view.getInt16(o + 16, true) / 100,
    flags: view.getUint8(o + 18) ?? 0,
    hip: view.getUint32(o + 20, true),
    tyc: view.getUint32(o + 24, true),
  };
}

export class ExactStars {
  /** 地平系单位向量（每星 3 个） */
  private dirs = new Float64Array(3 * 4096);
  private mags = new Float32Array(4096);
  private bvs = new Float32Array(4096);
  /** 真高度角（弧度），点选与信息卡用 */
  alts = new Float64Array(4096);
  refs: ExactStarRef[] = [];
  count = 0;
  /** 实例数据（EXACT_INSTANCE_FLOATS 个 float 一颗） */
  data = new Float32Array(EXACT_INSTANCE_FLOATS * 4096);
  instanceCount = 0;

  /**
   * 计算锥内恒星的地平系方向。
   * @param coneCos 锥角余弦（含余量）：只处理历元位置落在锥内的星
   */
  update(
    tiles: readonly StarTile[],
    magLimit: number,
    site: SiteState,
    centerIcrs: Vec3,
    coneCos: number,
    rvByHip?: ReadonlyMap<number, number>,
    refract?: ((dir: Vec3) => Vec3) | null,
  ): void {
    let n = 0;
    const ensure = (total: number): void => {
      if (total * 3 > this.dirs.length) {
        const grown = Math.max(total * 3, this.dirs.length * 2);
        const d = new Float64Array(grown);
        d.set(this.dirs);
        this.dirs = d;
        const a = new Float64Array(grown / 3);
        a.set(this.alts);
        this.alts = a;
        const m = new Float32Array(grown);
        m.set(this.mags);
        this.mags = m;
        const b = new Float32Array(grown);
        b.set(this.bvs);
        this.bvs = b;
      }
    };
    this.refs.length = 0;
    const years = site.time.yearsJ2000;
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
          cd * Math.cos(ra) * centerIcrs[0] +
            cd * Math.sin(ra) * centerIcrs[1] +
            Math.sin(dec) * centerIcrs[2] <
          coneCos
        )
          continue;
        ensure(n + 1);
        readRecordAstro(view, i, astro);
        if (rvByHip) {
          const hip = view.getUint32(o + 20, true);
          const rv = hip ? rvByHip.get(hip) : undefined;
          if (rv !== undefined) astro.radialVelocity = rv;
        }
        const g = starApparentGcrs(astro, years, site.posBary, site.velBary, site.sunBaryPos);
        const m = site.gcrsToHorizon;
        let hx = m[0]! * g[0] + m[1]! * g[1] + m[2]! * g[2];
        let hy = m[3]! * g[0] + m[4]! * g[1] + m[5]! * g[2];
        let hz = m[6]! * g[0] + m[7]! * g[1] + m[8]! * g[2];
        this.alts[n] = Math.asin(Math.max(-1, Math.min(1, hy)));
        if (refract) {
          const r = refract([hx, hy, hz]);
          hx = r[0];
          hy = r[1];
          hz = r[2];
        }
        this.dirs[3 * n] = hx;
        this.dirs[3 * n + 1] = hy;
        this.dirs[3 * n + 2] = hz;
        this.mags[n] = view.getUint16(o + 14, true) / 100 - 4;
        this.bvs[n] = view.getInt16(o + 16, true) / 100;
        this.refs.push({ tile, index: i });
        n++;
      }
    }
    this.count = n;
  }

  /** 投影到当前相机并写入实例数据，返回可见星数。 */
  project(
    basis: ViewBasis,
    scale: number,
    widthPx: number,
    heightPx: number,
    dpr: number,
    extinction: number,
    lut: Uint8Array,
  ): number {
    const need = this.count * EXACT_INSTANCE_FLOATS;
    if (need > this.data.length) {
      const grown = new Float32Array(Math.max(need, this.data.length * 2));
      grown.set(this.data);
      this.data = grown;
    }
    const { center, right, up } = basis;
    const d = this.data;
    let w = 0;
    for (let i = 0; i < this.count; i++) {
      const hx = this.dirs[3 * i]!;
      const hy = this.dirs[3 * i + 1]!;
      const hz = this.dirs[3 * i + 2]!;
      const wDenom = 1 + hx * center[0] + hy * center[1] + hz * center[2];
      if (wDenom <= 0.05) continue;
      const k = (2 * scale) / wDenom;
      const x = (hx * right[0] + hy * right[1] + hz * right[2]) * k;
      const y = (hx * up[0] + hy * up[1] + hz * up[2]) * k;
      const mag = this.mags[i]!;
      const app = starAppearance(mag, quickExtinction(hy, extinction));
      const half = spriteHalfPx(app, dpr);
      const reachX = (4 * half) / widthPx;
      const reachY = (4 * half) / heightPx;
      if (Math.abs(x) > 1 + reachX || Math.abs(y) > 1 + reachY) continue;
      const [r, g, b] = sampleColorLut(lut, colorLutCoord(this.bvs[i]!));
      const o = w * EXACT_INSTANCE_FLOATS;
      d[o] = x;
      d[o + 1] = y;
      d[o + 2] = half;
      d[o + 3] = half;
      d[o + 4] = r;
      d[o + 5] = g;
      d[o + 6] = b;
      d[o + 7] = app.intensity;
      d[o + 8] = app.halo;
      d[o + 9] = coreSigmaPx(app.size, dpr);
      w++;
    }
    this.instanceCount = w;
    return w;
  }

  /** 离给定方向最近的星（角距 ≤ radius），返回其序号或 −1。 */
  nearest(dir: Vec3, radius: number): number {
    const minCos = Math.cos(radius);
    let best = -1;
    let bestDot = minCos;
    for (let i = 0; i < this.count; i++) {
      const dd =
        this.dirs[3 * i]! * dir[0] +
        this.dirs[3 * i + 1]! * dir[1] +
        this.dirs[3 * i + 2]! * dir[2];
      if (dd > bestDot) {
        bestDot = dd;
        best = i;
      }
    }
    return best;
  }

  dirOf(i: number): Vec3 {
    return [this.dirs[3 * i]!, this.dirs[3 * i + 1]!, this.dirs[3 * i + 2]!];
  }
}
