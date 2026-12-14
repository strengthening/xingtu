/**
 * Screen-space line geometry.
 *
 * Lines are the one thing that is cheaper and more accurate to build on the
 * CPU than on the GPU. A great circle spanning the sky is a long way from a
 * straight line on screen, and the stereographic scale changes by a factor of
 * several across a wide field, so a fixed tessellation either wastes vertices
 * or visibly kinks. Here each arc is clipped to the view cone analytically,
 * then subdivided until no piece is longer than a few pixels, with every
 * projection done in double precision. The result is a handful of screen-space
 * quads that are exact at any zoom.
 */

import { offsetToPixel, type Viewport } from '../astro/projection';
import { matApply, vecDot, type Mat3, type Vec3 } from '../astro/mat3';

const TWO_PI = 2 * Math.PI;

/**
 * A circular arc on the sphere:
 * `p(t) = centre + radius * (a cos t + b sin t)`.
 *
 * A great circle has `centre = 0` and `radius = 1`; a parallel of declination
 * or altitude is a small circle with `centre` along the axis.
 */
export interface Arc {
  readonly centre: Vec3;
  readonly radius: number;
  readonly a: Vec3;
  readonly b: Vec3;
  readonly t0: number;
  readonly t1: number;
}

export interface LineStyle {
  /** Straight RGBA, 0..1. */
  readonly color: readonly [number, number, number, number];
  /** Stroke width in CSS pixels. */
  readonly width: number;
}

/** Longest piece of a line on screen, in CSS pixels. */
const MAX_SEGMENT_PX = 14;
/** Guard against runaway subdivision when an arc grazes the antipode. */
const MAX_DEPTH = 14;

/** Great-circle arc from `p` to `q`, both unit vectors. */
export function arcBetween(p: Vec3, q: Vec3): Arc | null {
  const c = Math.max(-1, Math.min(1, vecDot(p, q)));
  const angle = Math.acos(c);
  if (angle < 1e-9) return null;
  // The component of q perpendicular to p spans the plane of the great circle.
  let bx = q[0] - p[0] * c;
  let by = q[1] - p[1] * c;
  let bz = q[2] - p[2] * c;
  const n = Math.hypot(bx, by, bz);
  if (n < 1e-9) return null;
  bx /= n;
  by /= n;
  bz /= n;
  return { centre: [0, 0, 0], radius: 1, a: p, b: [bx, by, bz], t0: 0, t1: angle };
}

/** Great circle through `a` and `b`, both unit and orthogonal. */
export function greatCircle(a: Vec3, b: Vec3, t0: number, t1: number): Arc {
  return { centre: [0, 0, 0], radius: 1, a, b, t0, t1 };
}

/** Small circle at polar distance `polar` from `axis`, starting at `a`. */
export function parallel(axis: Vec3, a: Vec3, polar: number, t0: number, t1: number): Arc {
  const b: Vec3 = [
    axis[1] * a[2] - axis[2] * a[1],
    axis[2] * a[0] - axis[0] * a[2],
    axis[0] * a[1] - axis[1] * a[0],
  ];
  return {
    centre: [axis[0] * Math.cos(polar), axis[1] * Math.cos(polar), axis[2] * Math.cos(polar)],
    radius: Math.sin(polar),
    a,
    b,
    t0,
    t1,
  };
}

/** Grows a typed array by doubling, keeping the contents. */
function grow<T extends Float32Array | Uint8Array>(array: T, needed: number): T {
  const Ctor = array.constructor as new (length: number) => T;
  const grown = new Ctor(Math.max(array.length * 2, needed));
  grown.set(array);
  return grown;
}

export class LineBuilder {
  /** Per quad: x0, y0, x1, y1 in CSS pixels, then the half width. */
  segments = new Float32Array(5 * 256);
  /** One RGBA byte quadruple per quad. */
  colors = new Uint8Array(4 * 256);
  quads = 0;

  clear(): void {
    this.quads = 0;
  }

  private reserve(): void {
    if ((this.quads + 1) * 5 > this.segments.length) {
      this.segments = grow(this.segments, (this.quads + 1) * 5);
    }
    if ((this.quads + 1) * 4 > this.colors.length) {
      this.colors = grow(this.colors, (this.quads + 1) * 4);
    }
  }

  private quad(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    halfWidth: number,
    style: LineStyle,
  ): void {
    if (Math.hypot(x1 - x0, y1 - y0) < 1e-6) return;
    this.reserve();
    const o = this.quads * 5;
    const s = this.segments;
    s[o] = x0;
    s[o + 1] = y0;
    s[o + 2] = x1;
    s[o + 3] = y1;
    s[o + 4] = halfWidth;
    const c = this.quads * 4;
    this.colors[c] = Math.round(style.color[0] * 255);
    this.colors[c + 1] = Math.round(style.color[1] * 255);
    this.colors[c + 2] = Math.round(style.color[2] * 255);
    this.colors[c + 3] = Math.round(style.color[3] * 255);
    this.quads++;
  }

  /**
   * Add every arc that intersects the view.
   *
   * `toView` maps the arcs' own frame into camera axes. `cosCone` is the cosine
   * of the view cone's half angle, which is what makes the clip exact.
   */
  addArcs(
    arcs: readonly Arc[],
    style: LineStyle,
    toView: Mat3,
    viewport: Viewport,
    cosCone: number,
  ): void {
    const halfWidth = style.width / 2 + 1;

    for (const arc of arcs) {
      const c = matApply(toView, arc.centre);
      // `c` is the arc centre as a view direction; the emitter wants it as an
      // offset from the forward axis, which is the same point minus e_z.
      const cOffset: Vec3 = [c[0], c[1], c[2] - 1];
      const av = matApply(toView, arc.a);
      const bv = matApply(toView, arc.b);

      // p(t).z >= cosCone  <=>  R cos(t - phi) >= (cosCone - c.z) / radius
      const R = arc.radius * Math.hypot(av[2], bv[2]);
      const need = (cosCone - c[2]) / arc.radius;
      let lo: number;
      let hi: number;
      if (R < 1e-12) {
        if (need > 0) continue;
        lo = arc.t0;
        hi = arc.t1;
      } else {
        const ratio = need / R;
        if (ratio > 1) continue;
        if (ratio <= -1) {
          lo = arc.t0;
          hi = arc.t1;
        } else {
          const delta = Math.acos(ratio);
          const phi = Math.atan2(bv[2], av[2]);
          const kMin = Math.floor((arc.t0 - phi - delta) / TWO_PI);
          const kMax = Math.ceil((arc.t1 - phi + delta) / TWO_PI);
          let emitted = false;
          for (let k = kMin; k <= kMax && !emitted; k++) {
            const start = Math.max(arc.t0, phi - delta + k * TWO_PI);
            const end = Math.min(arc.t1, phi + delta + k * TWO_PI);
            if (end <= start) continue;
            this.emitInterval(arc, av, bv, cOffset, start, end, viewport, halfWidth, style);
            emitted = true;
          }
          continue;
        }
      }
      this.emitInterval(arc, av, bv, cOffset, lo, hi, viewport, halfWidth, style);
    }
  }

  /** Subdivide one visible stretch of an arc until no piece is long on screen. */
  private emitInterval(
    arc: Arc,
    av: Vec3,
    bv: Vec3,
    c: Vec3,
    start: number,
    end: number,
    viewport: Viewport,
    halfWidth: number,
    style: LineStyle,
  ): void {
    const point = (t: number): [number, number] | null => {
      const ct = Math.cos(t);
      const st = Math.sin(t);
      const ox = c[0] + arc.radius * (av[0] * ct + bv[0] * st);
      const oy = c[1] + arc.radius * (av[1] * ct + bv[1] * st);
      const oz = c[2] + arc.radius * (av[2] * ct + bv[2] * st);
      return offsetToPixel(ox, oy, oz, viewport);
    };

    const stack: [number, number, number][] = [[start, end, 0]];
    while (stack.length > 0) {
      const [ta, tb, depth] = stack.pop()!;
      const pa = point(ta);
      const pb = point(tb);
      if (!pa || !pb) continue;
      const length = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
      if (length > MAX_SEGMENT_PX && depth < MAX_DEPTH) {
        const tm = (ta + tb) / 2;
        stack.push([tm, tb, depth + 1], [ta, tm, depth + 1]);
        continue;
      }
      // Skip pieces that are entirely off screen; the clip only guarantees
      // they are inside the view cone, not inside the viewport rectangle.
      if (
        (pa[0] < -50 && pb[0] < -50) ||
        (pa[0] > viewport.width + 50 && pb[0] > viewport.width + 50) ||
        (pa[1] < -50 && pb[1] < -50) ||
        (pa[1] > viewport.height + 50 && pb[1] > viewport.height + 50)
      ) {
        continue;
      }
      this.quad(pa[0], pa[1], pb[0], pb[1], halfWidth, style);
    }
  }
}
