/**
 * Stereographic projection, the projection Stellarium uses by default.
 *
 * Every renderer in the app (stars, lines, grids, HiPS tiles, picking, labels)
 * goes through these functions, so screen positions are consistent by
 * construction.
 *
 * Conventions: a view-frame direction is (x right, y up, z forward) with
 * |v| = 1. The projected plane coordinate is
 *
 *     (X, Y) = (x, y) / (1 + z)
 *
 * which is conformal and maps the whole sphere except the antipode of the view
 * centre. A screen pixel is `centre + scale * (X, -Y)`.
 */

export interface Viewport {
  width: number;
  height: number;
  /** Vertical field of view in radians. */
  fov: number;
}

/**
 * Pixels per unit of projected radius.
 *
 * At an angle `a` from the view axis the projected radius is tan(a/2), so the
 * vertical edge sits at tan(fov/4).
 */
export function projectionScale(viewport: Viewport): number {
  return viewport.height / 2 / Math.tan(viewport.fov / 4);
}

/** Projected plane coordinate for a view-frame direction. */
export function projectDirection(x: number, y: number, z: number): [number, number] {
  const k = 1 / (1 + z);
  return [x * k, y * k];
}

/**
 * Inverse projection: screen pixel -> unit view-frame direction.
 * Returns null when the pixel maps to the antipode of the view centre.
 */
export function unprojectPixel(
  px: number,
  py: number,
  viewport: Viewport,
): [number, number, number] | null {
  const scale = projectionScale(viewport);
  const X = (px - viewport.width / 2) / scale;
  const Y = -(py - viewport.height / 2) / scale;
  const r2 = X * X + Y * Y;
  const d = 1 + r2;
  return [(2 * X) / d, (2 * Y) / d, (1 - r2) / d];
}

/**
 * Project a direction given as an *offset* from the forward axis, i.e.
 * (ox, oy, oz) with the direction being (ox, oy, 1 + oz).
 *
 * This form never forms `1 + z` from two numbers close to 1 and 1, so it keeps
 * float32 precision at extreme zoom. The shaders use exactly this.
 */
export function projectOffset(ox: number, oy: number, oz: number): [number, number] {
  const s = 1 / Math.sqrt(1 + 2 * oz + ox * ox + oy * oy + oz * oz);
  const denom = 1 + (1 + oz) * s;
  return [(ox * s) / denom, (oy * s) / denom];
}

/**
 * Screen pixel for a view-frame offset from the forward axis.
 * Returns null if the point is on or behind the antipode of the view centre.
 */
export function offsetToPixel(
  ox: number,
  oy: number,
  oz: number,
  viewport: Viewport,
): [number, number] | null {
  if (1 + oz <= 1e-9) return null;
  const [X, Y] = projectOffset(ox, oy, oz);
  const scale = projectionScale(viewport);
  return [viewport.width / 2 + X * scale, viewport.height / 2 - Y * scale];
}

/** Largest projected radius that still fits the viewport's corner. */
export function maxProjectedRadius(viewport: Viewport): number {
  const scale = projectionScale(viewport);
  return Math.hypot(viewport.width / 2, viewport.height / 2) / scale;
}
