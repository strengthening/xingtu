/**
 * Sun, Moon and planets.
 *
 * Each body is one instanced quad. The CPU does the only expensive part - the
 * camera-axis offset, in double precision - for ten bodies, and the shader
 * turns that into a disc with a limb, a glow, and for the Moon a terminator
 * placed from the illuminated fraction and the on-screen direction to the Sun.
 *
 * Everything is additive, so the unlit part of the Moon simply does not add
 * light to the sky behind it.
 */

import { AU_KM } from '../astro/constants';
import type { Vec3 } from '../astro/mat3';
import { offsetToPixel, type Viewport } from '../astro/projection';
import { PROJECTION_GLSL, createProgram, type Program } from './gl';

const VERTEX = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aCenter;
layout(location = 2) in vec4 aSize;
layout(location = 3) in vec3 aColor;
layout(location = 4) in vec2 aSun;

uniform vec2 uViewport;

out vec2 vLocal;
flat out vec4 vParams;
flat out vec3 vColor;
flat out vec2 vSun;

${PROJECTION_GLSL}

void main() {
  float halfPx = aSize.x + aSize.y;
  vLocal = aCorner * halfPx;
  vParams = aSize;
  vColor = aColor;
  vSun = aSun;
  vec2 ndc = projectOffset(aCenter) * uNdcScale;
  gl_Position = vec4(ndc + aCorner * halfPx / (0.5 * uViewport), 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

in vec2 vLocal;
flat in vec4 vParams;
flat in vec3 vColor;
flat in vec2 vSun;

out vec4 outColor;

void main() {
  float radius = max(vParams.x, 0.5);
  vec2 unit = vLocal / radius;
  float r = length(unit);
  float aa = 1.5 / radius;
  float disc = 1.0 - smoothstep(1.0 - aa, 1.0, r);

  float lit = 1.0;
  if (vParams.z < 0.999) {
    float u = dot(unit, vSun);
    float v = dot(unit, vec2(-vSun.y, vSun.x));
    float chord = sqrt(max(0.0, 1.0 - v * v));
    float terminator = (1.0 - 2.0 * vParams.z) * chord;
    lit = mix(0.03, 1.0, smoothstep(terminator - aa, terminator + aa, u));
  }

  float outside = max(r - 1.0, 0.0) * radius;
  // The glow has to reach zero before the quad ends, or the sprite shows as a
  // square against the sky.
  float edge = 1.0 - smoothstep(0.45, 1.0, max(abs(vLocal.x), abs(vLocal.y)) / (vParams.x + vParams.y));
  float glow = exp(-outside / max(vParams.y, 1.0)) * 0.4 * (1.0 - disc) * edge;
  outColor = vec4(vColor * (disc * lit + glow), 1.0);
}
`;

const UNIFORMS = ['uNdcScale', 'uViewport'] as const;

/** Equatorial radii, km. */
export const BODY_RADIUS_KM: Readonly<Record<string, number>> = {
  sun: 695_700,
  moon: 1_737.4,
  mercury: 2_439.7,
  venus: 6_051.8,
  mars: 3_389.5,
  jupiter: 69_911,
  saturn: 58_232,
  uranus: 25_362,
  neptune: 24_622,
};

export interface BodySprite {
  /** Camera-axis offset from the forward axis, computed in double precision. */
  readonly offset: Vec3;
  /** Disc radius in CSS pixels. */
  readonly radius: number;
  /** Glow radius in CSS pixels. */
  readonly glow: number;
  /** Illuminated fraction of the disc, 0..1. */
  readonly phase: number;
  readonly color: readonly [number, number, number];
  /** Unit on-screen direction towards the Sun, y up. */
  readonly sunDirection: readonly [number, number];
}

/** Angular radius of a body of the given radius at the given distance. */
export function angularRadius(bodyId: string, distanceAu: number): number {
  const radius = BODY_RADIUS_KM[bodyId];
  if (!radius || !(distanceAu > 0)) return 0;
  return radius / (distanceAu * AU_KM);
}

/**
 * Unit on-screen direction from one sprite to another, y up, for the Moon's
 * terminator. Falls back to "right" when the two are not both on screen.
 */
export function screenDirection(
  from: Vec3,
  to: Vec3,
  viewport: Viewport,
): readonly [number, number] {
  const a = offsetToPixel(from[0], from[1], from[2], viewport);
  const b = offsetToPixel(to[0], to[1], to[2], viewport);
  if (!a || !b) return [1, 0];
  const dx = b[0] - a[0];
  const dy = -(b[1] - a[1]);
  const n = Math.hypot(dx, dy);
  return n > 1e-6 ? [dx / n, dy / n] : [1, 0];
}

export class SolarSystemLayer {
  private readonly program: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly corners: WebGLBuffer;
  private readonly instance: WebGLBuffer;
  private readonly scratch = new Float32Array(12 * 16);

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERTEX, FRAGMENT, UNIFORMS);

    this.corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.instance = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // aCenter (3) + aSize (4) + aColor (3) + aSun (2) = 12 floats, 48 bytes.
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instance);
    const stride = 48;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 12);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 28);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, 40);
    gl.vertexAttribDivisor(4, 1);

    gl.bindVertexArray(null);
  }

  draw(sprites: readonly BodySprite[], width: number, height: number, scale: number): number {
    const gl = this.gl;
    const n = sprites.length;
    if (n === 0) return 0;

    const data = this.scratch;
    for (let i = 0; i < n; i++) {
      const s = sprites[i];
      const o = i * 12;
      data[o] = s.offset[0];
      data[o + 1] = s.offset[1];
      data[o + 2] = s.offset[2];
      data[o + 3] = s.radius;
      data[o + 4] = s.glow;
      data[o + 5] = s.phase;
      data[o + 6] = 0;
      data[o + 7] = s.color[0];
      data[o + 8] = s.color[1];
      data[o + 9] = s.color[2];
      data[o + 10] = s.sunDirection[0];
      data[o + 11] = s.sunDirection[1];
    }

    gl.useProgram(this.program.handle);
    gl.uniform2f(this.program.uniforms.uNdcScale, scale / (width / 2), scale / (height / 2));
    gl.uniform2f(this.program.uniforms.uViewport, width, height);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.instance);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n * 12), gl.DYNAMIC_DRAW);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    return n;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.corners);
    gl.deleteBuffer(this.instance);
    gl.deleteProgram(this.program.handle);
  }
}
