/**
 * Star rendering.
 *
 * Each catalogue tile owns one instance buffer holding every star's offset from
 * the tile's *apparent* centre. Per frame the CPU uploads a single vec3 - the
 * camera-axis offset of that centre - and the vertex shader adds it to the
 * rotated per-star offset. Nothing is recomputed per star per frame, and
 * because every number the shader touches is small, float32 stays accurate at
 * any zoom.
 *
 * Brightness, size, colour, extinction and the limiting-magnitude fade are all
 * evaluated in the vertex shader, so a tile of several thousand stars costs one
 * draw call and no CPU work.
 */

import { viewOffset, type SkyFrame } from '../astro/astrometry';
import { matTranspose } from '../astro/mat3';
import { STAR_FLOATS, STAR_OFFSET } from '../data/manifest';
import type { StarTile } from '../data/starCatalog';
import { ATMOSPHERE_GLSL, PROJECTION_GLSL, createProgram, setMat3, type Program } from './gl';

const VERTEX = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aOffset;
layout(location = 2) in vec2 aPhot;

uniform vec3 uTileOffset;
uniform mat3 uIcrsToView;
uniform mat3 uViewToHor;
uniform vec2 uViewport;
uniform float uZeroMag;
uniform float uSizeScale;
uniform float uMinRadius;
uniform float uMaxRadius;
uniform float uExtinction;
uniform float uLimit;
uniform float uGain;

out vec2 vLocal;
out float vAlpha;
out float vCore;
out vec3 vColor;

${PROJECTION_GLSL}
${ATMOSPHERE_GLSL}

// Tanner Helland's fit to the Planckian locus, 1000 K to 40000 K.
vec3 blackbody(float kelvin) {
  float t = clamp(kelvin, 1000.0, 40000.0) / 100.0;
  if (t <= 66.0) {
    return vec3(
      1.0,
      clamp((99.4708025861 * log(t) - 161.1195681661) / 255.0, 0.0, 1.0),
      t <= 19.0 ? 0.0 : clamp((138.5177312231 * log(t - 10.0) - 305.0447927307) / 255.0, 0.0, 1.0));
  }
  return vec3(
    clamp(329.698727446 * pow(t - 60.0, -0.1332047592) / 255.0, 0.0, 1.0),
    clamp(288.1221695283 * pow(t - 60.0, -0.0755148492) / 255.0, 0.0, 1.0),
    1.0);
}

// Ballesteros (2012): B-V to effective temperature.
vec3 starColor(float bv) {
  float b = clamp(bv, -0.4, 2.0);
  float kelvin = 4600.0 * (1.0 / (0.92 * b + 1.7) + 1.0 / (0.92 * b + 0.62));
  vec3 c = blackbody(kelvin);
  // Real stars look far less saturated than a blackbody of the same
  // temperature, so pull the colour most of the way to its luminance.
  float luma = dot(c, vec3(0.299, 0.587, 0.114));
  return mix(vec3(luma), c, 0.72);
}

void main() {
  vec3 d = uTileOffset + uIcrsToView * aOffset;
  vec3 dir = normalize(vec3(d.xy, 1.0 + d.z));
  float sinAlt = (uViewToHor * dir).z;

  float mag = aPhot.x + uExtinction * airMass(sinAlt);
  float flux = pow(10.0, -0.4 * (mag - uZeroMag));
  float radius = uSizeScale * sqrt(flux);

  // A star smaller than the minimum drawable size is drawn at that size with
  // its intensity scaled down. The amplitude is compressed rather than the
  // light conserved: conserving it leaves a sixth-magnitude star at one per
  // cent of full brightness, which is indistinguishable from the background.
  float drawn = clamp(radius, uMinRadius, uMaxRadius);
  float energy = min(1.0, sqrt(radius / drawn));
  float fade = clamp((uLimit + 0.5 - mag) * 0.5, 0.0, 1.0);

  // The sprite is a Moffat profile, which has a bright core and the long
  // faint wings that read as an optical halo around bright stars.
  float alpha = 0.7 * drawn;
  float extent = max(alpha * 4.0, 2.0);

  vec2 ndc = projectOffset(d) * uNdcScale;
  vLocal = aCorner * extent;
  vCore = alpha;
  vAlpha = energy * fade * uGain;
  vColor = starColor(aPhot.y);
  gl_Position = vec4(ndc + aCorner * extent / (0.5 * uViewport), 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

in vec2 vLocal;
in float vAlpha;
in float vCore;
in vec3 vColor;

out vec4 outColor;

void main() {
  float r2 = dot(vLocal, vLocal) / (vCore * vCore);
  float profile = pow(1.0 + r2, -2.5);
  outColor = vec4(vColor * (profile * vAlpha), 1.0);
}
`;

const UNIFORMS = [
  'uTileOffset',
  'uIcrsToView',
  'uViewToHor',
  'uNdcScale',
  'uViewport',
  'uZeroMag',
  'uSizeScale',
  'uMinRadius',
  'uMaxRadius',
  'uExtinction',
  'uLimit',
  'uGain',
] as const;

interface TileBuffers {
  readonly vao: WebGLVertexArrayObject;
  readonly phot: WebGLBuffer;
  readonly offset: WebGLBuffer;
  revision: number;
  count: number;
}

export interface StarRenderParams {
  /** Radians per CSS pixel at the centre of the view. */
  readonly pixelAngle: number;
  /** Pixels per unit of projected radius. */
  readonly scale: number;
  readonly width: number;
  readonly height: number;
  /** Faintest magnitude drawn at full strength. */
  readonly limitMagnitude: number;
  /** Extinction coefficient, magnitudes per air mass. */
  readonly extinction: number;
  readonly gain: number;
}

export class StarLayer {
  private readonly program: Program;
  private readonly quad: WebGLBuffer;
  private readonly tiles = new Map<string, TileBuffers>();

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERTEX, FRAGMENT, UNIFORMS);

    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  }

  /** Release the GPU buffers of a tile the catalogue has evicted. */
  forget(key: string): void {
    const buffers = this.tiles.get(key);
    if (!buffers) return;
    this.gl.deleteVertexArray(buffers.vao);
    this.gl.deleteBuffer(buffers.phot);
    this.gl.deleteBuffer(buffers.offset);
    this.tiles.delete(key);
  }

  private buffersFor(key: string): TileBuffers {
    const existing = this.tiles.get(key);
    if (existing) return existing;
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    const phot = gl.createBuffer()!;
    const offset = gl.createBuffer()!;
    gl.bindVertexArray(vao);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, phot);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, offset);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.bindVertexArray(null);
    const buffers: TileBuffers = { vao, phot, offset, revision: -1, count: 0 };
    this.tiles.set(key, buffers);
    return buffers;
  }

  /** Upload a tile's star data if the astrometry has been refreshed. */
  private sync(tile: StarTile, buffers: TileBuffers): void {
    if (buffers.revision === tile.revision) return;
    const gl = this.gl;
    const n = tile.count;

    const phot = new Float32Array(n * 2);
    const raw = tile.raw;
    for (let i = 0; i < n; i++) {
      phot[i * 2] = raw[i * STAR_FLOATS + STAR_OFFSET.vmag];
      phot[i * 2 + 1] = raw[i * STAR_FLOATS + STAR_OFFSET.bv];
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.phot);
    gl.bufferData(gl.ARRAY_BUFFER, phot, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.offset);
    gl.bufferData(gl.ARRAY_BUFFER, tile.apparent, gl.DYNAMIC_DRAW);

    buffers.revision = tile.revision;
    buffers.count = n;
  }

  draw(frame: SkyFrame, params: StarRenderParams, tiles: readonly StarTile[]): number {
    const gl = this.gl;
    if (tiles.length === 0) return 0;
    const { program } = this;
    gl.useProgram(program.handle);

    setMat3(gl, program.uniforms.uIcrsToView, frame.icrsToView);
    setMat3(gl, program.uniforms.uViewToHor, matTranspose(frame.horToView));
    gl.uniform2f(
      program.uniforms.uNdcScale,
      params.scale / (params.width / 2),
      params.scale / (params.height / 2),
    );
    gl.uniform2f(program.uniforms.uViewport, params.width, params.height);
    gl.uniform1f(program.uniforms.uZeroMag, 0);
    // Radius grows with zoom, but less than linearly, so a bright star stays a
    // star instead of turning into a disc when the field narrows.
    gl.uniform1f(program.uniforms.uSizeScale, 0.018 * Math.pow(params.scale, 0.7));
    gl.uniform1f(program.uniforms.uMinRadius, 0.85);
    gl.uniform1f(program.uniforms.uMaxRadius, 20);
    gl.uniform1f(program.uniforms.uExtinction, params.extinction);
    gl.uniform1f(program.uniforms.uLimit, params.limitMagnitude);
    gl.uniform1f(program.uniforms.uGain, params.gain);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    let drawn = 0;
    for (const tile of tiles) {
      const key = `${tile.tier}/${tile.ipix}`;
      const buffers = this.buffersFor(key);
      this.sync(tile, buffers);
      gl.uniform3f(program.uniforms.uTileOffset, ...viewOffset(frame, tile.apparentCentre));
      gl.bindVertexArray(buffers.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, buffers.count);
      drawn += buffers.count;
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    return drawn;
  }

  dispose(): void {
    for (const key of [...this.tiles.keys()]) this.forget(key);
    this.gl.deleteBuffer(this.quad);
    this.gl.deleteProgram(this.program.handle);
  }
}
