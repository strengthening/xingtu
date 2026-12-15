import { describe, expect, it } from 'vitest';
import {
  hipsGridIndices,
  hipsGridVertexCount,
  hipsTileMesh,
  HIPS_VERTEX_FLOATS,
} from './hips-mesh.ts';
import { tileUvToVec } from '@/astro/healpix.ts';
import { angleBetween } from '@/astro/vector.ts';

const DEG = Math.PI / 180;

describe('hipsTileMesh', () => {
  it('顶点布局：(n+1)² 个顶点，每个 5 个 float（方向 + uv）', () => {
    for (const n of [1, 4, 8]) {
      const m = hipsTileMesh(0, 4, n);
      expect(m.length).toBe(hipsGridVertexCount(n) * HIPS_VERTEX_FLOATS);
      for (let j = 0; j <= n; j++) {
        for (let i = 0; i <= n; i++) {
          const o = (j * (n + 1) + i) * HIPS_VERTEX_FLOATS;
          const d = tileUvToVec(0, 4, i / n, j / n);
          expect(m[o]).toBeCloseTo(d[0], 6);
          expect(m[o + 1]).toBeCloseTo(d[1], 6);
          expect(m[o + 2]).toBeCloseTo(d[2], 6);
          expect(m[o + 3]).toBeCloseTo(i / n, 9);
          expect(m[o + 4]).toBeCloseTo(j / n, 9);
        }
      }
    }
  });

  it('纹理方向与 HEALPix 约定一致：面 4 的 order 0 瓦片四角为南/西/东/北点', () => {
    const m = hipsTileMesh(0, 4, 2);
    const at = (i: number, j: number): [number, number] => {
      const o = (j * 3 + i) * HIPS_VERTEX_FLOATS;
      const r = Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!);
      return [(Math.atan2(m[o + 1]!, m[o]!) / DEG + 360) % 360, Math.asin(m[o + 2]! / r) / DEG];
    };
    const polarLat = Math.asin(2 / 3) / DEG;
    // 顶点方向存成 float32，角度精度约 1e-5°
    expect(at(0, 0)[1]).toBeCloseTo(-polarLat, 4); // 左上：南点
    expect(at(2, 0)[0]).toBeCloseTo(315, 4); // 右上：西点
    expect(at(0, 2)[0]).toBeCloseTo(45, 4); // 左下：东点
    expect(at(2, 2)[1]).toBeCloseTo(polarLat, 4); // 右下：北点
  });

  it('细分误差：随阶数按瓦片尺度的平方缩小，高阶可忽略', () => {
    // 网格单元内线性插值（顶点方向的双线性组合）与精确方向的最大夹角。
    const n = 8;
    const worst = (order: number, ipix: number): number => {
      const m = hipsTileMesh(order, ipix, n);
      let w = 0;
      const v = (i: number, j: number): [number, number, number] => {
        const o = (j * (n + 1) + i) * HIPS_VERTEX_FLOATS;
        return [m[o]!, m[o + 1]!, m[o + 2]!];
      };
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const a = v(i, j);
          const b = v(i + 1, j);
          const c = v(i, j + 1);
          const d = v(i + 1, j + 1);
          for (const [s, t] of [
            [0.5, 0],
            [0, 0.5],
            [0.5, 0.5],
            [0.25, 0.75],
          ] as const) {
            const p: [number, number, number] = [0, 0, 0];
            for (let k = 0; k < 3; k++) {
              p[k] = (1 - t) * ((1 - s) * a[k]! + s * b[k]!) + t * ((1 - s) * c[k]! + s * d[k]!);
            }
            w = Math.max(w, angleBetween(p, tileUvToVec(order, ipix, (i + s) / n, (j + t) / n)));
          }
        }
      }
      return w / DEG;
    };
    // order 0 的整面约 58°，单元约 7°：最坏 0.18°，在全天空视图（约 5 px/°）上不到 1 px
    const w0 = worst(0, 4);
    expect(w0).toBeLessThan(0.25);
    // order 3 的瓦片小 64 倍，误差按平方缩小到 3e-3° 以下
    const w3 = worst(3, 4 * 64 + 21);
    expect(w3).toBeLessThan(0.005);
    expect(w0 / w3).toBeGreaterThan(40);
  });

  it('索引：6n² 个下标，全部落在顶点范围内', () => {
    for (const n of [1, 8]) {
      const idx = hipsGridIndices(n);
      expect(idx.length).toBe(n * n * 6);
      let max = 0;
      for (const k of idx) max = Math.max(max, k);
      expect(max).toBe(hipsGridVertexCount(n) - 1);
      // 每个四边形的两条对角线三角形
      expect(Array.from(idx.slice(0, 6))).toEqual([0, n + 1, 1, 1, n + 1, n + 2]);
    }
  });
});
