/** Small WebGL2 helpers shared by every layer. */

import type { Mat3 } from '../astro/mat3';

export interface Program {
  readonly handle: WebGLProgram;
  readonly uniforms: Readonly<Record<string, WebGLUniformLocation | null>>;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('could not create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? '';
    gl.deleteShader(shader);
    throw new Error(`shader compile failed: ${log}\n${source}`);
  }
  return shader;
}

/**
 * Compile and link a program, then look up every uniform named in
 * `uniformNames`. Attribute locations are declared with `layout(location = n)`
 * in the shader source, so they never need looking up.
 */
export function createProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
  uniformNames: readonly string[],
): Program {
  const vs = compile(gl, gl.VERTEX_SHADER, vertexSource);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const handle = gl.createProgram();
  if (!handle) throw new Error('could not create program');
  gl.attachShader(handle, vs);
  gl.attachShader(handle, fs);
  gl.linkProgram(handle);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(handle) ?? '';
    gl.deleteProgram(handle);
    throw new Error(`program link failed: ${log}`);
  }
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const name of uniformNames) uniforms[name] = gl.getUniformLocation(handle, name);
  return { handle, uniforms };
}

/** Upload a row-major Mat3 as a column-major GLSL mat3. */
export function setMat3(
  gl: WebGL2RenderingContext,
  location: WebGLUniformLocation | null,
  m: Mat3,
): void {
  if (!location) return;
  gl.uniformMatrix3fv(location, false, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
}

/** A growable float32 vertex buffer that is re-uploaded when its contents change. */
export class DynamicBuffer {
  private buffer: WebGLBuffer | null = null;
  private data = new Float32Array(4096);
  private length = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {}

  /** Append one vertex's worth of floats, growing the backing array as needed. */
  push(...values: number[]): void {
    if (this.length + values.length > this.data.length) {
      const grown = new Float32Array(Math.max(this.data.length * 2, this.length + values.length));
      grown.set(this.data.subarray(0, this.length));
      this.data = grown;
    }
    this.data.set(values, this.length);
    this.length += values.length;
  }

  get vertexCount(): number {
    return this.length;
  }

  clear(): void {
    this.length = 0;
  }

  /** Upload the current contents and return the buffer, or null when empty. */
  upload(): WebGLBuffer | null {
    if (this.length === 0) return null;
    const gl = this.gl;
    if (!this.buffer) {
      this.buffer = gl.createBuffer();
      if (!this.buffer) throw new Error('could not create buffer');
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, this.length), gl.DYNAMIC_DRAW);
    return this.buffer;
  }

  dispose(): void {
    if (this.buffer) this.gl.deleteBuffer(this.buffer);
    this.buffer = null;
  }
}

/**
 * GLSL shared by every layer: the stereographic projection applied to an
 * offset from the camera's forward axis.
 *
 * `d` is the offset, so the direction is `(d.xy, 1 + d.z)`. Working in this
 * form means the shader never forms `1 + z` from two float32 numbers that are
 * both close to 1, which is what keeps stars rock steady at extreme zoom.
 * `projectOffset` in astro/projection.ts is the same expression in double
 * precision, and the CPU-side layers use it for lines, labels and picking.
 */
export const PROJECTION_GLSL = /* glsl */ `
uniform vec2 uNdcScale;

vec2 projectOffset(vec3 d) {
  float s = 1.0 / sqrt(1.0 + 2.0 * d.z + dot(d, d));
  float denom = max(1.0 + (1.0 + d.z) * s, 1e-5);
  return vec2(d.x, d.y) * (s / denom);
}
`;

/**
 * GLSL for the atmosphere: air mass and extinction from the sine of the
 * altitude. Mirrors `airMass` in astro/atmosphere.ts.
 */
export const ATMOSPHERE_GLSL = /* glsl */ `
float airMass(float sinAlt) {
  float s = max(sinAlt, sin(radians(-1.0)));
  float h = degrees(asin(clamp(s, -1.0, 1.0)));
  return min(40.0, 1.0 / (s + 0.50572 * pow(h + 6.07995, -1.6364)));
}
`;
