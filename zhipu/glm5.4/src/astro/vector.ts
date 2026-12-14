// 三维向量与 3×3 矩阵工具（纯函数，无依赖）。
// 约定：所有向量/矩阵都当作不可变值；热路径上会就地创建新的小数组，
// 现代 JS 引擎对这类短生命周期数组的处理非常高效。

export type Vec3 = readonly [number, number, number];
export type Mat3 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export const v3 = (x: number, y: number, z: number): Vec3 => [x, y, z];

export const ZERO: Vec3 = [0, 0, 0];
export const X_AXIS: Vec3 = [1, 0, 0];
export const Y_AXIS: Vec3 = [0, 1, 0];
export const Z_AXIS: Vec3 = [0, 0, 1];

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}

/** a + k·b */
export function addScaled(a: Vec3, b: Vec3, k: number): Vec3 {
  return [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
}

export function length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

/** 归一化；零向量原样返回。 */
export function normalize(a: Vec3): Vec3 {
  const n = Math.hypot(a[0], a[1], a[2]);
  return n === 0 ? [0, 0, 0] : [a[0] / n, a[1] / n, a[2] / n];
}

/** 两个方向之间的夹角（弧度），用 atan2 形式，在 0 和 π 附近都稳定。 */
export function angleBetween(a: Vec3, b: Vec3): number {
  return Math.atan2(length(cross(a, b)), dot(a, b));
}

/** 罗德里格斯旋转：把 v 绕单位轴 axis 旋转 angle（弧度，右手系）。 */
export function rotateAxis(axis: Vec3, angle: number, v: Vec3): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = 1 - c;
  const ax = axis[0];
  const ay = axis[1];
  const az = axis[2];
  return [
    (c + ax * ax * k) * v[0] + (ax * ay * k - az * s) * v[1] + (ax * az * k + ay * s) * v[2],
    (ay * ax * k + az * s) * v[0] + (c + ay * ay * k) * v[1] + (ay * az * k - ax * s) * v[2],
    (az * ax * k - ay * s) * v[0] + (az * ay * k + ax * s) * v[1] + (c + az * az * k) * v[2],
  ];
}

/** 把 a 方向转到 b 方向的最小旋转作用在 v 上。a、b 需为单位向量。 */
export function rotateAToB(a: Vec3, b: Vec3, v: Vec3): Vec3 {
  const d = dot(a, b);
  if (d > 1 - 1e-15) return v;
  if (d < -1 + 1e-15) {
    // 反向：绕任意垂直轴转 180°
    const perp = normalize(cross(Math.abs(a[0]) < 0.9 ? X_AXIS : Y_AXIS, a));
    return rotateAxis(perp, Math.PI, v);
  }
  return rotateAxis(normalize(cross(a, b)), Math.acos(Math.min(1, d)), v);
}

/** 天球方向（赤经 ra、赤纬 dec，弧度）→ 单位向量，x 指向春分点，z 指向北天极。 */
export function dirFromRaDec(ra: number, dec: number): Vec3 {
  const cd = Math.cos(dec);
  return [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)];
}

export function raDecFromDir(v: Vec3): { ra: number; dec: number } {
  const n = Math.hypot(v[0], v[1], v[2]);
  const dec = Math.asin(Math.max(-1, Math.min(1, v[2] / n)));
  let ra = Math.atan2(v[1], v[0]);
  if (ra < 0) ra += 2 * Math.PI;
  return { ra, dec };
}

/**
 * 以 c 为“天顶”的正交标架：u 指向东（赤经增加方向），v 指向北（赤纬增加方向）。
 * 在天极处东/北方向退化，此时按经度参数化的极限方向处理（结果仍正交）。
 */
export function tangentFrame(c: Vec3): { u: Vec3; v: Vec3 } {
  const [x, y, z] = c;
  // 东方向 = z轴 × c，再归一化；在极点处模长为 0。
  const ex = -y;
  const ey = x;
  const n = Math.hypot(ex, ey);
  if (n < 1e-12) {
    // 极点：用赤经 0 的子午面定义“北”（即 -x 方向），“东”取 +y。
    return z >= 0 ? { u: [0, 1, 0], v: [-1, 0, 0] } : { u: [0, -1, 0], v: [-1, 0, 0] };
  }
  const u: Vec3 = [ex / n, ey / n, 0];
  const v: Vec3 = cross(c, u);
  return { u, v };
}

// ---------------------------------------------------------------------------
// 3×3 矩阵（行主序）
// ---------------------------------------------------------------------------

export const IDENTITY3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mat3Apply(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** mᵀ·v（把 v 变换到以 m 的列为基的坐标系）。 */
export function mat3ApplyT(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
    m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
    m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
  ];
}

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const [a0, a1, a2, a3, a4, a5, a6, a7, a8] = a;
  const [b0, b1, b2, b3, b4, b5, b6, b7, b8] = b;
  return [
    a0 * b0 + a1 * b3 + a2 * b6,
    a0 * b1 + a1 * b4 + a2 * b7,
    a0 * b2 + a1 * b5 + a2 * b8,
    a3 * b0 + a4 * b3 + a5 * b6,
    a3 * b1 + a4 * b4 + a5 * b7,
    a3 * b2 + a4 * b5 + a5 * b8,
    a6 * b0 + a7 * b3 + a8 * b6,
    a6 * b1 + a7 * b4 + a8 * b7,
    a6 * b2 + a7 * b5 + a8 * b8,
  ];
}

export function mat3Transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

/** 以三个列向量（新基在旧系中的坐标）构造矩阵。 */
export function mat3FromColumns(c0: Vec3, c1: Vec3, c2: Vec3): Mat3 {
  return [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]];
}

export function rotX(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}

export function rotY(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

export function rotZ(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** 绕任意轴的旋转矩阵（罗德里格斯公式），axis 需为单位向量。 */
export function mat3RotateAxis(axis: Vec3, angle: number): Mat3 {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = 1 - c;
  return [
    c + x * x * k,
    x * y * k - z * s,
    x * z * k + y * s,
    y * x * k + z * s,
    c + y * y * k,
    y * z * k - x * s,
    z * x * k - y * s,
    z * y * k + x * s,
    c + z * z * k,
  ];
}
