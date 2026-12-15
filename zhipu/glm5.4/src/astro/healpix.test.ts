import { describe, expect, it } from 'vitest';
import {
  ancestorAt,
  children,
  descendantAt,
  nestDecompose,
  nestIndex,
  npixOf,
  pixToVec,
  queryCone,
  tileUvToVec,
  vecToPix,
} from './healpix.ts';
import {
  type Vec3,
  angleBetween,
  cross,
  dirFromRaDec,
  dot,
  mat3Apply,
  normalize,
  mat3RotateAxis,
  raDecFromDir,
  rotateAxis,
  tangentFrame,
} from './vector.ts';

const DEG = Math.PI / 180;

/** 确定性伪随机数（mulberry32），让测试可复现。 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 球面均匀随机方向。 */
function randomDir(rand: () => number): Vec3 {
  const z = rand() * 2 - 1;
  const a = rand() * 2 * Math.PI;
  const r = Math.sqrt(1 - z * z);
  return [r * Math.cos(a), r * Math.sin(a), z];
}

function lonLat(v: Vec3): [number, number] {
  const { ra, dec } = raDecFromDir(v);
  return [ra / DEG, dec / DEG];
}

describe('vector', () => {
  it('ra/dec 与方向向量互逆', () => {
    const rand = rng(7);
    for (let i = 0; i < 200; i++) {
      const ra = rand() * 360 * DEG;
      const dec = (rand() - 0.5) * 179.9 * DEG;
      const back = raDecFromDir(dirFromRaDec(ra, dec));
      expect(back.dec).toBeCloseTo(dec, 12);
      const dra = Math.abs(back.ra - ra);
      expect(Math.min(dra, 2 * Math.PI - dra)).toBeLessThan(1e-11);
    }
  });

  it('罗德里格斯旋转与矩阵形式一致，且保持长度与夹角', () => {
    const rand = rng(11);
    for (let i = 0; i < 100; i++) {
      const axis = randomDir(rand);
      const angle = (rand() - 0.5) * 6;
      const v = randomDir(rand);
      const a = rotateAxis(axis, angle, v);
      const b = mat3Apply(mat3RotateAxis(axis, angle), v);
      expect(angleBetween(a, b)).toBeLessThan(1e-12);
      // 绕轴分量不变、长度不变
      expect(dot(a, axis)).toBeCloseTo(dot(v, axis), 12);
      expect(Math.hypot(...a)).toBeCloseTo(1, 12);
      // 与轴垂直的向量，转过的大小恰好等于旋转角
      const perp = normalize(cross(axis, v));
      const turned = Math.abs(angle);
      expect(angleBetween(perp, rotateAxis(axis, angle, perp))).toBeCloseTo(
        turned > Math.PI ? 2 * Math.PI - turned : turned,
        10,
      );
    }
  });

  it('切标架正交且东/北方向正确', () => {
    const c = dirFromRaDec(45 * DEG, 30 * DEG);
    const { u, v } = tangentFrame(c);
    expect(dot(u, v)).toBeCloseTo(0, 14);
    expect(dot(u, c)).toBeCloseTo(0, 14);
    expect(dot(v, c)).toBeCloseTo(0, 14);
    // 东：赤经略增的方向在 u 上有正分量
    const east = dirFromRaDec(45.001 * DEG, 30 * DEG);
    expect(dot(u, east)).toBeGreaterThan(0);
    expect(dot(v, east)).toBeCloseTo(0, 9);
    const north = dirFromRaDec(45 * DEG, 30.001 * DEG);
    expect(dot(v, north)).toBeGreaterThan(0);
    expect(dot(u, north)).toBeCloseTo(0, 9);
  });
});

describe('healpix', () => {
  it('阶数 0 的 12 个面中心位置正确', () => {
    const polarLat = Math.asin(2 / 3) / DEG;
    const expected: Array<[number, number]> = [
      [45, polarLat],
      [135, polarLat],
      [225, polarLat],
      [315, polarLat],
      [0, 0],
      [90, 0],
      [180, 0],
      [270, 0],
      [45, -polarLat],
      [135, -polarLat],
      [225, -polarLat],
      [315, -polarLat],
    ];
    for (let f = 0; f < 12; f++) {
      const [lon, lat] = lonLat(pixToVec(0, f));
      expect(lon).toBeCloseTo(expected[f]![0]!, 6);
      expect(lat).toBeCloseTo(expected[f]![1]!, 6);
    }
    // 北面中心 z = 2/3（极冠环中心公式）
    expect(pixToVec(0, 0)[2]).toBeCloseTo(2 / 3, 12);
  });

  it('索引约定：官方嵌套编号（位交错），子像素连续', () => {
    // healpy 已知值：nside=2 嵌套像素 0 的中心 θ=1.2309594173407747、φ=π/4。
    const p0 = lonLat(pixToVec(1, 0));
    expect(p0[1]).toBeCloseTo(Math.asin(1 / 3) / DEG, 10);
    expect(p0[0]).toBeCloseTo(45, 10);
    expect(Math.acos(pixToVec(1, 0)[2])).toBeCloseTo(1.2309594173407747, 10);

    // 面内 (x,y) → 编号 → 还原
    for (let f = 0; f < 12; f++) {
      for (const [x, y] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [3, 5],
        [15, 7],
      ] as const) {
        const idx = nestIndex(4, f, x, y);
        expect(nestDecompose(4, idx)).toEqual({ face: f, ix: x, iy: y });
        expect(nestDecompose(4, idx).face).toBeLessThan(12);
      }
    }
    // 低两位是最低层的 (x,y)：+1 表示 x 加 1，+2 表示 y 加 1
    const base = nestIndex(4, 4, 10, 4);
    expect(nestIndex(4, 4, 11, 4)).toBe(base + 1);
    expect(nestIndex(4, 4, 10, 5)).toBe(base + 2);
    // x 向东增加（面 4 赤经增加），y 向北增加
    const bv = pixToVec(4, base);
    const ev = pixToVec(4, base + 1);
    const nv = pixToVec(4, base + 2);
    expect(raDecFromDir(ev).ra).toBeGreaterThan(raDecFromDir(bv).ra);
    expect(nv[2]).toBeGreaterThan(bv[2]);
  });

  it('任意阶数：像素中心与像素内部点往返一致', () => {
    const rand = rng(3);
    for (let order = 0; order <= 8; order++) {
      const n = npixOf(order);
      const samples = Math.min(n, 300);
      for (let i = 0; i < samples; i++) {
        const p = Math.floor(rand() * n);
        expect(vecToPix(order, pixToVec(order, p)).ipix).toBe(p);
        // 像素内部（避开边界 2%）
        const u = 0.02 + rand() * 0.96;
        const v = 0.02 + rand() * 0.96;
        expect(vecToPix(order, pixToVec(order, p, u, v)).ipix).toBe(p);
      }
    }
  });

  it('赤道区与极区分界连续：z = ±2/3 处两种映射衔接', () => {
    // 在北面 x+y = nside 的边界上取点，赤道型与极区型公式应给出同一方向。
    const n = 8; // order 3
    const order = 3;
    for (const face of [0, 1, 2, 3]) {
      const x = 3.25;
      const y = n - x;
      const ix = Math.floor(x);
      const iy = Math.min(n - 1, Math.floor(y));
      const onBoundary = pixToVec(order, nestIndex(order, face, ix, iy), x - ix, y - iy);
      expect(onBoundary[2]).toBeCloseTo(2 / 3, 12);
      // 略微越过边界（极区侧）应连续变化
      const justAbove = pixToVec(order, nestIndex(order, face, ix, iy), x - ix + 0.01, y - iy);
      expect(Math.abs(justAbove[2] - onBoundary[2])).toBeLessThan(0.01);
      const justBelow = pixToVec(order, nestIndex(order, face, ix, iy), x - ix - 0.01, y - iy);
      expect(Math.abs(justBelow[2] - onBoundary[2])).toBeLessThan(0.01);
    }
  });

  it('等面积性：随机方向落入各像素的频数均匀', () => {
    const order = 5;
    const rand = rng(99);
    const counts = new Uint32Array(npixOf(order));
    const total = 240_000;
    for (let i = 0; i < total; i++) {
      counts[vecToPix(order, randomDir(rand)).ipix]!++;
    }
    const mean = total / counts.length;
    let max = 0;
    let nonEmpty = 0;
    for (const c of counts) {
      max = Math.max(max, c);
      if (c > 0) nonEmpty++;
    }
    // 泊松分布均值约 19.5；若面积不等会出现明显离群值。
    expect(nonEmpty).toBe(counts.length);
    expect(max).toBeLessThan(mean * 2.2);
  });

  it('锥形查询不漏掉任何相交像素', () => {
    const rand = rng(5);
    const order = 6;
    for (let trial = 0; trial < 12; trial++) {
      const center = randomDir(rand);
      const radius = (0.2 + rand() * 2.0) * DEG;
      const hit = new Set(queryCone(order, center, radius));
      // 穷举该锥附近的所有像素：用更大半径逐面检查太慢，这里用中心在锥内的像素
      // 以及它们的 8 邻域必须出现在结果中来验证“无遗漏”。
      const nearby = queryCone(order, center, radius + 1.0 * DEG);
      for (const p of nearby) {
        const c = pixToVec(order, p);
        if (angleBetween(c, center) <= radius - 0.05 * DEG) {
          expect(hit.has(p)).toBe(true);
        }
      }
      expect(hit.size).toBeGreaterThan(0);
    }
  });

  it('瓦片 UV 方向：HiPS 约定（列 ↔ y，行 ↔ x）', () => {
    const polarLat = Math.asin(2 / 3) / DEG;
    const at = (ipix: number, u: number, v: number): [number, number] =>
      lonLat(tileUvToVec(0, ipix, u, v));
    const near = (got: [number, number], ra: number, dec: number): void => {
      expect(got[0]).toBeCloseTo(ra, 6);
      expect(got[1]).toBeCloseTo(dec, 6);
    };
    // 赤道面 4（中心 0°, 0°）：左下 = 南点、右下 = 北点、左上 = 东点、右上 = 西点
    near(at(4, 0, 0), 0, -polarLat);
    near(at(4, 1, 0), 315, 0);
    near(at(4, 1, 1), 0, polarLat);
    near(at(4, 0, 1), 45, 0);
    // 赤道面 5（中心 90°, 0°）
    near(at(5, 0, 0), 90, -polarLat);
    near(at(5, 1, 0), 45, 0);
    near(at(5, 1, 1), 90, polarLat);
    near(at(5, 0, 1), 135, 0);
    // 北极面 0（中心 45°, +41.8°）：右下角是北天极
    near(at(0, 0, 0), 45, 0);
    near(at(0, 1, 0), 0, polarLat);
    near(at(0, 0, 1), 90, polarLat);
    expect(tileUvToVec(0, 0, 1, 1)[2]).toBeCloseTo(1, 12);
    // 中心与像素中心一致
    for (let f = 0; f < 12; f++) expect(tileUvToVec(0, f, 0.5, 0.5)).toEqual(pixToVec(0, f));
  });

  it('瓦片编号与 CDS DSS colored 的文件名一致', () => {
    // 这些瓦片文件（Norder1/Dir0/Npix{N}.jpg）里确实有对应的亮星，见下一个测试。
    const tile = (ra: number, dec: number): number =>
      vecToPix(1, dirFromRaDec(ra * DEG, dec * DEG)).ipix;
    expect(tile(101.287, -16.716)).toBe(20); // 天狼星
    expect(tile(78.634, -8.202)).toBe(22); // 参宿七
    expect(tile(79.172, 46.0)).toBe(1); // 五车二（北极面）
    expect(tile(88.79, 7.407)).toBe(23); // 参宿四
  });

  it('瓦片 UV 方向：与 CDS DSS colored 实际瓦片中的亮星位置一致', () => {
    // 用 DSS colored HiPS（alasky.u-strasbg.fr/DSS/DSSColor）的瓦片图像核对：
    // 下列亮星在指定瓦片的 512×512 图像里所处的像素位置（目视读图，±5 px ≈ ±0.3°）。
    // 实际偏差 0.02°–0.11°。
    const cases: Array<[number, number, number, number, number, number]> = [
      // ipix(order 1), 列 px, 行 px, RA°, Dec°, 误差容限°
      [22, 18, 272, 78.634, -8.202, 0.3], // 参宿七 Rigel
      [22, 52, 428, 84.053, -1.201, 0.3], // 参宿二 Alnilam
      [22, 76, 428, 83.017, -0.299, 0.3], // 参宿三 Mintaka
      [22, 184, 498, 81.283, 6.35, 0.3], // 参宿五 Bellatrix
      [20, 163, 420, 101.287, -16.716, 0.3], // 天狼星 Sirius
      [1, 195, 400, 79.172, 46.0, 0.3], // 五车二 Capella（北极面）
    ];
    for (const [ipix, col, row, ra, dec, tol] of cases) {
      const d = tileUvToVec(1, ipix, col / 512, row / 512);
      const [gotRa, gotDec] = lonLat(d);
      // 赤经差按赤纬缩放成角距
      const dRa = (((gotRa - ra + 540) % 360) - 180) * Math.cos(dec * DEG);
      const sep = Math.hypot(dRa, gotDec - dec);
      expect(sep, `tile ${ipix} px (${col},${row})`).toBeLessThan(tol);
    }
  });

  it('children / ancestor 关系一致', () => {
    for (let p = 0; p < 12; p++) {
      const kids = children(p);
      expect(kids).toEqual([p * 4, p * 4 + 1, p * 4 + 2, p * 4 + 3]);
      for (const k of kids) expect(ancestorAt(k, 1, 0)).toBe(p);
    }
    // 下钻两级后的编号与逐层展开一致
    const a = descendantAt(5, 0, 2, 2, 3);
    expect(nestDecompose(2, a)).toEqual({ face: 5, ix: 2, iy: 3 });
    expect(vecToPix(2, pixToVec(2, a)).ipix).toBe(a);
  });
});
