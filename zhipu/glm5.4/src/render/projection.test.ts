import { describe, expect, it } from 'vitest';
import { type Vec3, add, cross, dirFromRaDec, dot, normalize, scale } from '@/astro/vector.ts';
import {
  angularRadius,
  dirFromProjected,
  dragRotate,
  ndcScale,
  projectDir,
  viewBasis,
  viewConeRadius,
  zoomAbout,
} from './projection.ts';

const DEG = Math.PI / 180;
const close = (a: number, b: number, eps = 1e-12): void =>
  expect(Math.abs(a - b)).toBeLessThan(eps);

/** 地平系 (N, Up, E) 方向。 */
const horizonDir = (altDeg: number, azDeg: number): Vec3 => {
  const a = altDeg * DEG;
  const z = azDeg * DEG;
  return [Math.cos(a) * Math.cos(z), Math.sin(a), Math.cos(a) * Math.sin(z)];
};

describe('viewBasis', () => {
  it('正交、单位、右手系（center × up = right）', () => {
    for (const c of [
      horizonDir(30, 180),
      horizonDir(-10, 75),
      dirFromRaDec(1.1, 0.3),
      [0, 0, 1] as Vec3,
    ]) {
      const b = viewBasis(c, [0, 1, 0]);
      close(dot(b.center, b.up), 0);
      close(dot(b.center, b.right), 0);
      close(dot(b.up, b.right), 0);
      close(Math.hypot(...b.center), 1);
      close(Math.hypot(...b.up), 1);
      close(Math.hypot(...b.right), 1);
      const r = cross(b.center, b.up);
      close(r[0] - b.right[0], 0);
      close(r[1] - b.right[1], 0);
      close(r[2] - b.right[2], 0);
    }
  });

  it('朝北看时屏幕右方是东、上方是天顶', () => {
    const b = viewBasis(horizonDir(30, 0), [0, 1, 0]);
    close(b.right[2], 1, 1e-12); // 东
    close(b.up[1], Math.cos(30 * DEG), 1e-12);
  });

  it('视线正对天顶时不产生 NaN', () => {
    const b = viewBasis([0, 1, 0], [0, 1, 0]);
    for (const v of [b.center, b.up, b.right])
      for (const x of v) expect(Number.isFinite(x)).toBe(true);
    close(dot(b.up, b.center), 0, 1e-12);
  });
});

describe('projectDir', () => {
  it('视线中心投影到原点', () => {
    const b = viewBasis(horizonDir(45, 120), [0, 1, 0]);
    const p = projectDir(b, b.center);
    close(p.x, 0);
    close(p.y, 0);
    close(p.cosTheta, 1);
  });

  it('沿屏幕上/右方向偏离 θ 的点落在 2·tan(θ/2)', () => {
    const b = viewBasis(horizonDir(20, 200), [0, 1, 0]);
    for (const thetaDeg of [0.5, 10, 45, 120]) {
      const t = thetaDeg * DEG;
      const up = add(scale(b.center, Math.cos(t)), scale(b.up, Math.sin(t)));
      const right = add(scale(b.center, Math.cos(t)), scale(b.right, Math.sin(t)));
      const pu = projectDir(b, up);
      const pr = projectDir(b, right);
      close(pu.y, 2 * Math.tan(t / 2), 1e-12);
      close(pu.x, 0, 1e-12);
      close(pr.x, 2 * Math.tan(t / 2), 1e-12);
      close(pr.y, 0, 1e-12);
      close(pu.cosTheta, Math.cos(t), 1e-12);
    }
  });

  it('反投影与投影互逆（含 θ > 90°）', () => {
    const b = viewBasis(horizonDir(10, 250), [0, 1, 0]);
    let seed = 7;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let i = 0; i < 500; i++) {
      const d = normalize(dirFromRaDec(rnd() * 2 * Math.PI, Math.asin(2 * rnd() - 1)));
      const p = projectDir(b, d);
      const back = dirFromProjected(b, p.x, p.y);
      close(back[0] - d[0], 0, 1e-12);
      close(back[1] - d[1], 0, 1e-12);
      close(back[2] - d[2], 0, 1e-12);
    }
  });

  it('视场角为 fov 时，沿竖直方向偏离 fov/2 的点落在 NDC 边缘 ±1', () => {
    for (const fov of [0.1, 10, 60, 120, 180]) {
      const b = viewBasis([1, 0, 0], [0, 1, 0]);
      const t = (fov / 2) * DEG;
      const top = add(scale(b.center, Math.cos(t)), scale(b.up, Math.sin(t)));
      const bottom = add(scale(b.center, Math.cos(t)), scale(b.up, -Math.sin(t)));
      close(projectDir(b, top).y * ndcScale(fov), 1, 1e-10);
      close(projectDir(b, bottom).y * ndcScale(fov), -1, 1e-10);
    }
  });

  it('angularRadius 与 viewConeRadius', () => {
    // 竖直边缘：ndc 1 ↔ fov/2
    close(angularRadius(60, 1), 30 * DEG, 1e-12);
    // 屏幕对角：比例宽 1:1 时角落距离 √2
    close(viewConeRadius(60, 1), 2 * Math.atan(Math.SQRT2 * Math.tan(15 * DEG)), 1e-12);
    expect(viewConeRadius(60, 1)).toBeGreaterThan(30 * DEG);
    expect(viewConeRadius(60, 1)).toBeLessThan(42.5 * DEG); // 立体投影对角落有压缩
    close(
      viewConeRadius(60, 16 / 9),
      2 * Math.atan(Math.hypot(1, 16 / 9) * Math.tan(15 * DEG)),
      1e-12,
    );
  });
});

describe('zoomAbout', () => {
  it('不动点在缩放前后的 NDC 坐标不变', () => {
    const center = horizonDir(35, 150);
    const b0 = viewBasis(center, [0, 1, 0]);
    for (const [x, y] of [
      [0.4, 0.3],
      [-0.7, 0.2],
      [0, -0.9],
    ] as const) {
      const s0 = ndcScale(60);
      const about = dirFromProjected(b0, x / s0, y / s0);
      const z = zoomAbout(center, b0.up, 60, 20, about);
      const b1 = viewBasis(z.center, z.up);
      const p1 = projectDir(b1, about);
      close(p1.x * ndcScale(20), x, 1e-9);
      close(p1.y * ndcScale(20), y, 1e-9);
    }
  });

  it('新视线在原视线与不动点的大圆上，且更靠近不动点', () => {
    const center = horizonDir(35, 150);
    const about = horizonDir(50, 170);
    const b0 = viewBasis(center, [0, 1, 0]);
    const { center: c2, up: up2 } = zoomAbout(center, b0.up, 60, 20, about);
    const n = normalize(cross(center, about));
    close(dot(n, c2), 0, 1e-12);
    expect(Math.acos(Math.min(1, dot(c2, about)))).toBeLessThan(Math.acos(dot(center, about)));
    // “向上”被同一旋转带动：仍与视线垂直
    close(dot(up2, c2), 0, 1e-12);
    close(Math.hypot(...up2), 1, 1e-12);
  });

  it('不动点就是视线时视线不变', () => {
    const center = horizonDir(35, 150);
    const b0 = viewBasis(center, [0, 1, 0]);
    const z = zoomAbout(center, b0.up, 60, 20, center);
    close(z.center[0] - center[0], 0, 1e-15);
    close(z.center[1] - center[1], 0, 1e-15);
    close(z.center[2] - center[2], 0, 1e-15);
    close(dot(z.up, b0.up), 1, 1e-15);
  });
});

describe('dragRotate', () => {
  it('把被抓住的方向严格转到指针处', () => {
    const from = horizonDir(20, 10);
    const to = horizonDir(25, 40);
    const moved = dragRotate(from, to, from);
    close(moved[0] - to[0], 0, 1e-12);
    close(moved[1] - to[1], 0, 1e-12);
    close(moved[2] - to[2], 0, 1e-12);
  });

  it('是旋转：保持长度与夹角', () => {
    const from = horizonDir(20, 10);
    const to = horizonDir(25, 40);
    const a = horizonDir(-5, 200);
    const b = [0.3, -0.4, 0.866] as Vec3;
    const ra = dragRotate(from, to, a);
    const rb = dragRotate(from, to, b);
    close(Math.hypot(...ra), 1, 1e-12);
    close(dot(a, normalize(b)), dot(ra, normalize(rb)), 1e-12);
  });
});
