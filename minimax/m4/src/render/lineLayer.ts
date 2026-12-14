/**
 * WebGL side of the line pipeline.
 *
 * The geometry is already screen space (see lineGeometry.ts), so the shader
 * does no projection at all: it only widens each segment into a quad and
 * anti-aliases the two long edges with a one pixel ramp. Segments arrive as
 * instances, which keeps the upload small even for a dense grid at high zoom.
 */

import { createProgram, type Program } from './gl';
import type { LineBuilder } from './lineGeometry';

const VERTEX = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSegment;
layout(location = 2) in vec4 aColor;
layout(location = 3) in float aHalfWidth;

uniform vec2 uViewport;

out float vSide;
flat out float vEdge;
flat out vec4 vColor;

void main() {
  vec2 along = aSegment.zw - aSegment.xy;
  float len = max(length(along), 1e-6);
  vec2 normal = vec2(-along.y, along.x) / len;
  vec2 p = mix(aSegment.xy, aSegment.zw, aCorner.x) + normal * (aCorner.y * aHalfWidth);
  vSide = aCorner.y * aHalfWidth;
  vEdge = aHalfWidth;
  vColor = aColor;
  gl_Position = vec4(
    p.x / (0.5 * uViewport.x) - 1.0,
    1.0 - p.y / (0.5 * uViewport.y),
    0.0,
    1.0);
}
`;

const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

in float vSide;
flat in float vEdge;
flat in vec4 vColor;

out vec4 outColor;

void main() {
  float a = 1.0 - smoothstep(vEdge - 1.0, vEdge, abs(vSide));
  outColor = vec4(vColor.rgb, vColor.a * a);
}
`;

const UNIFORMS = ['uViewport'] as const;

export class LineLayer {
  private readonly program: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly corners: WebGLBuffer;
  private readonly segments: WebGLBuffer;
  private readonly colors: WebGLBuffer;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERTEX, FRAGMENT, UNIFORMS);

    this.corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

    this.segments = gl.createBuffer()!;
    this.colors = gl.createBuffer()!;

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.segments);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 20, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 20, 16);
    gl.vertexAttribDivisor(3, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.colors);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.vertexAttribDivisor(2, 1);

    gl.bindVertexArray(null);
  }

  /**
   * Upload the builder's contents and draw them. The viewport is in CSS
   * pixels, matching the units the geometry was built in.
   */
  draw(builder: LineBuilder, width: number, height: number): number {
    const gl = this.gl;
    const quads = builder.quads;
    if (quads === 0) return 0;

    gl.useProgram(this.program.handle);
    gl.uniform2f(this.program.uniforms.uViewport, width, height);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.segments);
    gl.bufferData(gl.ARRAY_BUFFER, builder.segments.subarray(0, quads * 5), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colors);
    gl.bufferData(gl.ARRAY_BUFFER, builder.colors.subarray(0, quads * 4), gl.DYNAMIC_DRAW);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, quads);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    return quads;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.corners);
    gl.deleteBuffer(this.segments);
    gl.deleteBuffer(this.colors);
    gl.deleteProgram(this.program.handle);
  }
}
