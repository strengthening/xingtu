/**
 * Sky gradient and ground.
 *
 * Both are full-screen passes that reconstruct the view direction from the
 * pixel and rotate it into the horizontal frame, so the horizon is exactly
 * where the projection says it is at every zoom level and aspect ratio.
 *
 * The sky pass runs first, under the survey and the stars. The ground pass runs
 * last, over them, so anything below the horizon is occluded rather than
 * merely dimmed.
 */

import { matTranspose, type Mat3, type Vec3 } from '../astro/mat3';
import { createProgram, setMat3, type Program } from './gl';
import type { SkyColors } from './skyColor';

const VERTEX = /* glsl */ `#version 300 es
precision highp float;

out vec2 vNdc;

void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  vNdc = p;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

uniform mat3 uViewToHor;
uniform vec2 uInvNdcScale;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uMoonGlow;
uniform vec3 uTwilight;
uniform vec3 uMoonDir;
uniform vec3 uSunDir;
uniform vec3 uGround;
uniform vec3 uGroundDeep;
uniform float uPixelAngle;
uniform int uMode;

in vec2 vNdc;
out vec4 outColor;

// Inverse stereographic projection: screen position -> unit view direction.
// This is the same map as unprojectPixel in astro/projection.ts.
vec3 viewDirection(vec2 ndc) {
  vec2 p = ndc * uInvNdcScale;
  float r2 = dot(p, p);
  float d = 1.0 + r2;
  return vec3(2.0 * p.x, 2.0 * p.y, 1.0 - r2) / d;
}

void main() {
  vec3 dir = viewDirection(vNdc);
  vec3 hor = uViewToHor * dir;
  float sinAlt = hor.z;

  if (uMode == 0) {
    float h = clamp(sinAlt, 0.0, 1.0);
    vec3 sky = mix(uHorizon, uZenith, pow(h, 0.5));
    float moonRho = acos(clamp(dot(hor, uMoonDir), -1.0, 1.0));
    sky += uMoonGlow * (1.0 + 3.0 * exp(-moonRho / 0.25));
    float sunRho = acos(clamp(dot(hor, uSunDir), -1.0, 1.0));
    sky += uTwilight * exp(-sunRho / 0.45);
    outColor = vec4(sky, 1.0);
    return;
  }

  // Ground: opaque below the horizon, with an edge a couple of pixels wide so
  // it does not crawl when the view moves.
  float depth = clamp(-sinAlt, 0.0, 1.0);
  vec3 ground = mix(uGround, uGroundDeep, pow(depth, 0.6));
  float cover = smoothstep(uPixelAngle, -uPixelAngle, sinAlt);
  outColor = vec4(ground, cover);
}
`;

const UNIFORMS = [
  'uViewToHor',
  'uInvNdcScale',
  'uZenith',
  'uHorizon',
  'uMoonGlow',
  'uTwilight',
  'uMoonDir',
  'uSunDir',
  'uGround',
  'uGroundDeep',
  'uPixelAngle',
  'uMode',
] as const;

export interface SkyRenderParams {
  readonly width: number;
  readonly height: number;
  /** Pixels per unit of projected radius. */
  readonly scale: number;
  readonly colors: SkyColors;
  /** Moon direction in the horizontal frame (East, North, Up). */
  readonly moonDirection: Vec3;
  /** Sun direction in the horizontal frame. */
  readonly sunDirection: Vec3;
}

export class SkyLayer {
  private readonly program: Program;
  private readonly vao: WebGLVertexArrayObject;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERTEX, FRAGMENT, UNIFORMS);
    this.vao = gl.createVertexArray()!;
  }

  private setCommon(params: SkyRenderParams, horToView: Mat3): void {
    const gl = this.gl;
    const { uniforms } = this.program;
    setMat3(gl, uniforms.uViewToHor, matTranspose(horToView));
    gl.uniform2f(
      uniforms.uInvNdcScale,
      params.width / 2 / params.scale,
      params.height / 2 / params.scale,
    );
    const { colors } = params;
    gl.uniform3f(uniforms.uZenith, ...colors.zenith);
    gl.uniform3f(uniforms.uHorizon, ...colors.horizon);
    gl.uniform3f(uniforms.uMoonGlow, ...colors.moonGlow);
    gl.uniform3f(uniforms.uTwilight, ...colors.twilight);
    gl.uniform3f(uniforms.uGround, ...colors.ground);
    gl.uniform3f(uniforms.uGroundDeep, ...colors.groundDeep);
    gl.uniform3f(uniforms.uMoonDir, ...params.moonDirection);
    gl.uniform3f(uniforms.uSunDir, ...params.sunDirection);
    gl.uniform1f(uniforms.uPixelAngle, params.scale > 0 ? 1 / params.scale : 1e-3);
  }

  /** Draw the sky gradient. Call before the survey and the stars. */
  drawSky(params: SkyRenderParams, horToView: Mat3): void {
    const gl = this.gl;
    gl.useProgram(this.program.handle);
    this.setCommon(params, horToView);
    gl.uniform1i(this.program.uniforms.uMode, 0);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** Draw the ground over everything. Call after the stars and the lines. */
  drawGround(params: SkyRenderParams, horToView: Mat3): void {
    const gl = this.gl;
    gl.useProgram(this.program.handle);
    this.setCommon(params, horToView);
    gl.uniform1i(this.program.uniforms.uMode, 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  dispose(): void {
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.program.handle);
  }
}
