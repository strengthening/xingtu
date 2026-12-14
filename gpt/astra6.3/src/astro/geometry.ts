export type Vec = [number, number, number]
export type Basis = [Vec, Vec, Vec]
export type Point = [number, number]
export interface View {
  az: number
  alt: number
  fov: number
}
export const DEG = Math.PI / 180
export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
export const wrap = (deg: number) => (deg >= 0 && deg < 360 ? deg : ((deg % 360) + 360) % 360)
export function dot(a: Vec, b: Vec) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
export function add(a: Vec, b: Vec, k = 1): Vec {
  return [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
}
export function scale(a: Vec, k: number): Vec {
  return [a[0] * k, a[1] * k, a[2] * k]
}
export function unit(a: Vec) {
  return scale(a, 1 / Math.hypot(...a))
}
export function apply(m: Basis, v: Vec): Vec {
  return [dot(m[0], v), dot(m[1], v), dot(m[2], v)]
}
export function inverse(m: Basis, v: Vec): Vec {
  return add(add(scale(m[0], v[0]), m[1], v[1]), m[2], v[2])
}
export function sphere(lon: number, lat: number): Vec {
  const a = lon * DEG,
    b = lat * DEG
  return [Math.cos(a) * Math.cos(b), Math.sin(a) * Math.cos(b), Math.sin(b)]
}
export function angles([x, y, z]: Vec): Point {
  return [wrap(Math.atan2(y, x) / DEG), Math.atan2(z, Math.hypot(x, y)) / DEG]
}

// Horizontal convention N,E,up. Vertical field, in CSS pixels. The antipode is at infinity.
export class Projection {
  axes: Basis
  s: number
  radius: number
  constructor(
    view: View,
    public w: number,
    public h: number,
  ) {
    const { az, alt, fov } = view
    this.axes = [sphere(az + 90, 0), sphere(az, alt + 90), sphere(az, alt)]
    this.s = (h * 0.5) / Math.tan((fov * DEG) / 4)
    this.radius = 2 * Math.atan((Math.hypot(w, h) * 0.5) / this.s)
  }
  project(v: Vec): Point {
    const [x, y, z] = apply(this.axes, v)
    const k = this.s / Math.max(1e-14, 1 + z)
    return z < -1 + 1e-14 ? [Infinity, Infinity] : [this.w / 2 + x * k, this.h / 2 - y * k]
  }
  ray(x: number, y: number): Vec {
    const u = (x - this.w / 2) / this.s,
      v = (this.h / 2 - y) / this.s,
      t = 2 / (1 + u * u + v * v)
    return inverse(this.axes, [t * u, t * v, t - 1])
  }
  inside([x, y]: Point, pad = 0) {
    return x >= -pad && x <= this.w + pad && y >= -pad && y <= this.h + pad
  }
}

// Solve the two horizontal mount angles for a fixed world ray at a new pixel.
// Near the zenith a roll-free mount cannot reach every requested pixel.
export function pin(view: View, projection: Projection, anchor: Vec, x: number, y: number): Point {
  const local = apply(projection.axes, projection.ray(x, y))
  const [r, u, z] = local
  const angle = Math.atan2(u, z)
  const a = Math.asin(clamp(anchor[2] / Math.hypot(u, z), -1, 1))
  const candidates = [a - angle, Math.PI - a - angle].map((t) => wrap(t / DEG + 180) - 180)
  const alt = candidates.reduce((best, v) =>
    Math.abs(v - view.alt) < Math.abs(best - view.alt) ? v : best,
  )
  const del = Math.atan2(r, z * Math.cos(alt * DEG) - u * Math.sin(alt * DEG)) / DEG
  const az = angles(anchor)[0] - del
  if (Math.abs(wrap(az - view.az + 180) - 180) > 65 || !Number.isFinite(alt))
    return [view.az, clamp(view.alt, -89.99, 89.99)]
  return [wrap(az), clamp(alt, -89.99, 89.99)]
}
