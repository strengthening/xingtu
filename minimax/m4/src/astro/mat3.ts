/** Minimal double-precision vector / 3x3 matrix helpers. Row-major. */

export type Vec3 = [number, number, number];
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export function vec3(x: number, y: number, z: number): Vec3 {
  return [x, y, z];
}

export function vecAdd(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vecSub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vecScale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function vecDot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function vecCross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function vecLen(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function vecNorm(a: Vec3): Vec3 {
  const n = vecLen(a);
  return n === 0 ? [0, 0, 0] : [a[0] / n, a[1] / n, a[2] / n];
}

/** Unit vector from right ascension / declination (radians). */
export function radecToVec(ra: number, dec: number): Vec3 {
  const cd = Math.cos(dec);
  return [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)];
}

/** Right ascension / declination (radians) from a unit vector. */
export function vecToRadec(v: Vec3): { ra: number; dec: number } {
  const r = Math.hypot(v[0], v[1]);
  let ra = Math.atan2(v[1], v[0]);
  if (ra < 0) ra += 2 * Math.PI;
  return { ra, dec: Math.atan2(v[2], r) };
}

export function matIdentity(): Mat3 {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

/** a * b (apply b first, then a). */
export function matMul(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],

    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],

    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

export function matTranspose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

export function matApply(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** Active rotation about +X by angle a. */
export function rotX(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}

/** Active rotation about +Y by angle a. */
export function rotY(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

/** Active rotation about +Z by angle a. */
export function rotZ(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** Rotate a row-major matrix's columns (m * R) without allocating R. */
export function matMulRotZ(m: Mat3, a: number): Mat3 {
  return matMul(m, rotZ(a));
}

/** Active rotation by `angle` about a unit `axis` (Rodrigues). */
export function rotationAbout(axis: Vec3, angle: number): Mat3 {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,

    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,

    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c,
  ];
}

/** The smallest rotation that takes unit vector `a` onto unit vector `b`. */
export function rotationBetween(a: Vec3, b: Vec3): Mat3 {
  const c = vecDot(a, b);
  if (c > 1 - 1e-12) return matIdentity();
  if (c < -1 + 1e-12) {
    // Antipodal: any axis perpendicular to `a` does, and the rotation is half a turn.
    const helper: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    return rotationAbout(vecNorm(vecCross(a, helper)), Math.PI);
  }
  return rotationAbout(vecNorm(vecCross(a, b)), Math.acos(c));
}
