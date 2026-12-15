// 覆盖图层的几何容器与投影：地平系方向的折线集合 → NDC 坐标（供 LineBatch）。
// 纯数学，不依赖 WebGL。所有图层都经由 projection.ts 的同一立体投影。

import { type Vec3 } from '@/astro/vector.ts';
import { projectDir, type ViewBasis } from './projection.ts';

/** 折线集合：方向连续存放，starts 记录每条折线起点的下标。 */
export class PolylineSet {
  dirs: Float64Array;
  /** 点数 */
  count = 0;
  /** 每条折线的起点（点下标）；末尾附加 count 作为哨兵 */
  starts: number[] = [];
  private open = -1;

  constructor(capacityPoints = 8192) {
    this.dirs = new Float64Array(3 * capacityPoints);
  }

  clear(): void {
    this.count = 0;
    this.starts.length = 0;
    this.open = -1;
  }

  private ensure(points: number): void {
    const need = (this.count + points) * 3;
    if (need > this.dirs.length) {
      const grown = new Float64Array(Math.max(need, this.dirs.length * 2));
      grown.set(this.dirs);
      this.dirs = grown;
    }
  }

  begin(): void {
    if (this.open >= 0) this.end();
    this.open = this.count;
  }

  end(): void {
    if (this.open < 0) return;
    if (this.count - this.open >= 2) this.starts.push(this.open);
    else this.count = this.open;
    this.open = -1;
  }

  point(dir: Vec3): void {
    if (this.open < 0) this.begin();
    this.ensure(1);
    this.dirs[3 * this.count] = dir[0];
    this.dirs[3 * this.count + 1] = dir[1];
    this.dirs[3 * this.count + 2] = dir[2];
    this.count++;
  }

  /** 加入一条折线。 */
  push(polyline: readonly Vec3[]): void {
    if (polyline.length < 2) return;
    this.begin();
    this.ensure(polyline.length);
    for (const p of polyline) this.point(p);
    this.end();
  }

  /** 折线条数。 */
  get lines(): number {
    return this.starts.length;
  }

  /**
   * 折线连续投影到 NDC。out 为复用缓冲（至少 2·count 个元素），每点写 x、y；
   * 位于视线反方向附近的点（不可能可见）写 NaN。折线的起点下标在 starts 里，
   * 调用方据此断开（见 LineBatch.polyline）。返回写入的元素个数。
   */
  project(basis: ViewBasis, scale: number, out: Float64Array): number {
    this.end();
    const d = this.dirs;
    const c = basis.center;
    const r = basis.right;
    const u = basis.up;
    for (let i = 0; i < this.count; i++) {
      const x = d[3 * i]!;
      const y = d[3 * i + 1]!;
      const z = d[3 * i + 2]!;
      const w = 1 + (x * c[0] + y * c[1] + z * c[2]);
      if (w < 0.2) {
        out[2 * i] = NaN;
        out[2 * i + 1] = NaN;
        continue;
      }
      const k = (2 * scale) / w;
      out[2 * i] = (x * r[0] + y * r[1] + z * r[2]) * k;
      out[2 * i + 1] = (x * u[0] + y * u[1] + z * u[2]) * k;
    }
    return 2 * this.count;
  }
}

/** 方向数组（每星 3 个）投影到 NDC；位于视线反方向附近的点写 NaN。 */
export function projectDirs(
  dirs: ArrayLike<number>,
  n: number,
  basis: ViewBasis,
  scale: number,
  out: Float64Array,
): void {
  const c = basis.center;
  const r = basis.right;
  const u = basis.up;
  for (let i = 0; i < n; i++) {
    const x = dirs[3 * i]!;
    const y = dirs[3 * i + 1]!;
    const z = dirs[3 * i + 2]!;
    const w = 1 + (x * c[0] + y * c[1] + z * c[2]);
    if (w < 0.2) {
      out[2 * i] = NaN;
      out[2 * i + 1] = NaN;
      continue;
    }
    const k = (2 * scale) / w;
    out[2 * i] = (x * r[0] + y * r[1] + z * r[2]) * k;
    out[2 * i + 1] = (x * u[0] + y * u[1] + z * u[2]) * k;
  }
}

export { projectDir };
