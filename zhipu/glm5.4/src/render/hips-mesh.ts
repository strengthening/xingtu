// HiPS 瓦片的网格：把一个 HEALPix 瓦片细分为 n×n 个四边形（顶点取瓦片内的精确方向），
// 纹理坐标在顶点间线性插值。细分的矢高远小于像素，且相邻瓦片的边界顶点完全重合。纯数学。

import { tileUvToVec } from '@/astro/healpix.ts';

/** 每个顶点 5 个 float：x, y, z（ICRS）、u, v。 */
export const HIPS_VERTEX_FLOATS = 5;

export function hipsGridVertexCount(n: number): number {
  return (n + 1) * (n + 1);
}

/** 顶点数据（按行：v 从 0 到 1，每行 u 从 0 到 1）。 */
export function hipsTileMesh(order: number, ipix: number, n: number): Float32Array {
  const out = new Float32Array(hipsGridVertexCount(n) * HIPS_VERTEX_FLOATS);
  let o = 0;
  for (let j = 0; j <= n; j++) {
    const v = j / n;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const d = tileUvToVec(order, ipix, u, v);
      out[o] = d[0];
      out[o + 1] = d[1];
      out[o + 2] = d[2];
      out[o + 3] = u;
      out[o + 4] = v;
      o += HIPS_VERTEX_FLOATS;
    }
  }
  return out;
}

/** n×n 网格的三角形索引（Uint16，n ≤ 35 时顶点数 ≤ 1296 < 65536）。 */
export function hipsGridIndices(n: number): Uint16Array {
  const out = new Uint16Array(n * n * 6);
  let o = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      const b = a + 1;
      const c = a + (n + 1);
      const d = c + 1;
      out[o++] = a;
      out[o++] = c;
      out[o++] = b;
      out[o++] = b;
      out[o++] = c;
      out[o++] = d;
    }
  }
  return out;
}
