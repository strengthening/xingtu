// 视图投影：以视线方向为中心的球极平面投影（stereographic）与相机标架。纯数学，不依赖 WebGL。
//
// 恒星、连线、网格、巡天图像与点选全部经过这里的同一组函数，保证各图层严格对齐。
// 投影公式（以视线方向 c 为极点，从对跖点投影到切平面）：
//   z = 2·tan(θ/2)·(cosφ, sinφ)，θ 为方向与 c 的夹角，φ 为位置角
// 等价地 z = 2·(d·right, d·up) / (1 + d·c)，分母恒正，整个半球（乃至 360°）连续可投影。
// 立体投影是保角的：球面旋转对应平面上的莫比乌斯变换，拖拽时“抓住”的点严格跟随指针。
//
// 所有函数用双精度。极端放大时的 float32 抖动由渲染器处理：小视场改用 CPU 双精度逐星计算
// （见 star-renderer.ts 的精确路径），GPU 路径只用于像素尺度远大于 float32 误差的视场。

import {
  type Vec3,
  angleBetween,
  cross,
  dot,
  normalize,
  rotateAxis,
  rotateAToB,
  scale,
  add,
} from '@/astro/vector.ts';

/** 相机标架：视线方向与屏幕的右、上方向（同一参考系中的单位向量，右手系：center × up = right）。 */
export interface ViewBasis {
  center: Vec3;
  right: Vec3;
  up: Vec3;
}

export interface Projected {
  /** 投影平面坐标：沿屏幕上下边缘的方向 |y| = 2·tan(视场角/4) */
  x: number;
  y: number;
  /** 方向与视线的夹角余弦 */
  cosTheta: number;
}

/** 由视线方向与期望的“屏幕向上”方向建立正交标架（向上方向先投影到与视线垂直的平面）。 */
export function viewBasis(center: Vec3, upHint: Vec3): ViewBasis {
  const c = normalize(center);
  const k = dot(upHint, c);
  let up: Vec3 = [upHint[0] - k * c[0], upHint[1] - k * c[1], upHint[2] - k * c[2]];
  const n = Math.hypot(up[0], up[1], up[2]);
  if (n < 1e-9) {
    // 视线与“向上”重合：退化为指向参考系 x 轴（地平系里即北方）为上
    up =
      Math.abs(c[0]) < 0.9
        ? normalize(cross(cross([1, 0, 0], c), c))
        : normalize(cross(cross([0, 0, 1], c), c));
  } else {
    up = scale(up, 1 / n);
  }
  return { center: c, right: cross(c, up), up };
}

/** 方向 → 投影平面坐标。位于视线反方向（θ ≥ 180°）时 cosTheta ≤ −1。 */
export function projectDir(b: ViewBasis, dir: Vec3): Projected {
  const cosTheta = dot(b.center, dir);
  const w = 1 + cosTheta;
  const k = w > 1e-12 ? 2 / w : 0;
  return { x: dot(b.right, dir) * k, y: dot(b.up, dir) * k, cosTheta };
}

/** 投影平面坐标 → 单位方向（projectDir 的逆）。 */
export function dirFromProjected(b: ViewBasis, x: number, y: number): Vec3 {
  const rho2 = x * x + y * y;
  const k = 4 / (4 + rho2);
  const kc = (4 - rho2) / (4 + rho2);
  const t = add(scale(b.right, x), scale(b.up, y));
  return normalize(add(scale(b.center, kc), scale(t, k)));
}

/** 投影平面坐标 ↔ 归一化设备坐标（NDC，±1 为屏幕上下边缘）的比例：ndc = z × ndcScale。 */
export function ndcScale(fovDeg: number): number {
  return 1 / (2 * Math.tan((fovDeg * Math.PI) / 720));
}

/** 屏幕上一点相对视线中心的夹角（弧度）。ndcR 为该点到屏幕中心的 NDC 距离。 */
export function angularRadius(fovDeg: number, ndcR: number): number {
  const rho = ndcR / ndcScale(fovDeg);
  return 2 * Math.atan(rho / 2);
}

/** 覆盖整个屏幕（给定位宽比 aspect = 宽/高）所需的锥角半径（弧度）。 */
export function viewConeRadius(fovDeg: number, aspect: number): number {
  return angularRadius(fovDeg, Math.hypot(1, aspect));
}

/**
 * 以 about（地平系方向）为不动点改变视场角后的新视线方向与新的“向上”方向。
 * 立体投影下屏幕点到中心的距离 ∝ tan(θ/2)，故保持 about 的屏幕位置不变
 * 等价于 tan(θ'/2) = tan(θ/2)·tan(fov'/4)/tan(fov/4)，新视线仍在大圆 center–about 上；
 * “向上”方向被同一个旋转带动（绕 center × about），于是 about 的位置角也不变，屏幕坐标严格不变。
 */
export function zoomAbout(
  center: Vec3,
  up: Vec3,
  fovDeg: number,
  newFovDeg: number,
  about: Vec3,
): { center: Vec3; up: Vec3 } {
  const theta = angleBetween(center, about);
  if (theta < 1e-12) return { center, up };
  const ratio = Math.tan((newFovDeg * Math.PI) / 720) / Math.tan((fovDeg * Math.PI) / 720);
  const theta2 = 2 * Math.atan(Math.tan(theta / 2) * ratio);
  const axis = normalize(cross(center, about));
  const angle = theta - theta2;
  return { center: rotateAxis(axis, angle, center), up: rotateAxis(axis, angle, up) };
}

/** 把 from 方向转到 to 方向的最小旋转，作用在 v 上（拖拽：抓住的天空点随指针移动）。 */
export function dragRotate(from: Vec3, to: Vec3, v: Vec3): Vec3 {
  return rotateAToB(from, to, v);
}
