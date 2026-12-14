/**
 * HiPS survey background.
 *
 * Tiles are drawn as finely tessellated grids rather than plain quads: the
 * stereographic projection of a 50 degree tile is a long way from a straight
 * edged quadrilateral, and the grid is what keeps the image registered against
 * the stars at wide fields. The subdivision is chosen so that no cell spans
 * more than about a degree.
 *
 * Every order that has been downloaded is drawn, coarsest first, so a view is
 * never black while a finer order is still arriving.
 */

import { viewOffset, type SkyFrame } from '../astro/astrometry';
import { matTranspose, type Vec3 } from '../astro/mat3';
import { DEG } from '../astro/constants';
import { hipsUrl } from '../data/binary';
import type { HipsGeometry } from '../data/hips';
import { ATMOSPHERE_GLSL, PROJECTION_GLSL, createProgram, setMat3, type Program } from './gl';

const VERTEX = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 aGrid;

uniform vec3 uCorner[4];
uniform vec3 uTileOffset;
uniform mat3 uIcrsToView;
uniform mat3 uViewToHor;
uniform float uExtinction;

out vec2 vUv;
out float vExtinction;

${PROJECTION_GLSL}
${ATMOSPHERE_GLSL}

void main() {
  vec3 delta = mix(mix(uCorner[0], uCorner[1], aGrid.x), mix(uCorner[2], uCorner[3], aGrid.x), aGrid.y);
  vec3 d = uTileOffset + uIcrsToView * delta;
  vec3 dir = normalize(vec3(d.xy, 1.0 + d.z));
  float sinAlt = (uViewToHor * dir).z;
  vUv = aGrid;
  vExtinction = pow(10.0, -0.4 * uExtinction * airMass(sinAlt));
  gl_Position = vec4(projectOffset(d) * uNdcScale, 0.0, 1.0);
}
`;

/** Survey values below this stay linear, so the wide-field look is unchanged. */
const SURVEY_KNEE = 0.5;
/** The survey never reaches full white, which leaves headroom for the stars. */
const SURVEY_CEILING = 0.85;

const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D uTex;
uniform float uGain;
uniform float uPedestal;

in vec2 vUv;
in float vExtinction;

out vec4 outColor;

const float KNEE = ${SURVEY_KNEE.toFixed(3)};
const float CEILING = ${SURVEY_CEILING.toFixed(3)};

void main() {
  vec3 c = texture(uTex, vUv).rgb;
  vec3 x = max(c - uPedestal, 0.0) * (uGain * vExtinction);
  // Compress the highlights instead of clipping them. The survey is added to
  // the sky, so a background that saturates to flat white would hide both the
  // nebulosity it is showing and the stars drawn on top of it.
  vec3 over = max(x - KNEE, 0.0);
  outColor = vec4(min(x, vec3(KNEE)) + (CEILING - KNEE) * (1.0 - exp(-over / (CEILING - KNEE))), 1.0);
}
`;

const UNIFORMS = [
  'uCorner[0]',
  'uTileOffset',
  'uIcrsToView',
  'uViewToHor',
  'uNdcScale',
  'uExtinction',
  'uTex',
  'uGain',
  'uPedestal',
] as const;

const COMPOSITE_VERTEX = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;

out vec2 vUv;

void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const COMPOSITE_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D uTex;

in vec2 vUv;

out vec4 outColor;

void main() {
  outColor = vec4(texture(uTex, vUv).rgb, 1.0);
}
`;

const COMPOSITE_UNIFORMS = ['uTex'] as const;

/** Largest grid cell, radians. Smaller cells keep the registration tight. */
const MAX_CELL = 1 * DEG;
const MAX_CELLS_PER_SIDE = 64;
/** Tiles kept on the GPU. A 512x512 RGBA tile is 1 MiB, so this is the budget. */
const MAX_TEXTURES = 192;
const MAX_CONCURRENT_LOADS = 6;

interface OrderGrid {
  readonly vao: WebGLVertexArrayObject;
  readonly indexCount: number;
}

interface TileTexture {
  readonly texture: WebGLTexture;
  lastUsed: number;
}

interface PendingLoad {
  readonly key: string;
  readonly order: number;
  readonly ipix: number;
  readonly controller: AbortController;
}

export interface HipsRenderParams {
  readonly width: number;
  readonly height: number;
  /** Pixels per unit of projected radius. */
  readonly scale: number;
  readonly extinction: number;
  readonly gain: number;
  readonly pedestal: number;
}

export class HipsLayer {
  private readonly program: Program;
  private readonly composite: Program;
  private readonly compositeVao: WebGLVertexArrayObject;
  private readonly compositeQuad: WebGLBuffer;
  private readonly grids = new Map<number, OrderGrid>();
  private readonly textures = new Map<string, TileTexture>();
  private readonly loading = new Map<string, PendingLoad>();
  /** Tiles that could not be loaded; asking for them again would not help. */
  private readonly failed = new Set<string>();
  private queue: PendingLoad[] = [];
  private readonly visibleBuffer = new Int32Array(4096);
  private readonly cornerScratch = new Float32Array(12);
  private readonly drawList: { order: number; ipix: number; texture: WebGLTexture }[] = [];
  private target: WebGLTexture | null = null;
  private targetFramebuffer: WebGLFramebuffer | null = null;
  private targetWidth = 0;
  private targetHeight = 0;
  private frameCount = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly geometry: HipsGeometry,
  ) {
    this.program = createProgram(gl, VERTEX, FRAGMENT, UNIFORMS);
    this.composite = createProgram(gl, COMPOSITE_VERTEX, COMPOSITE_FRAGMENT, COMPOSITE_UNIFORMS);
    this.compositeQuad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.compositeQuad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.compositeVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.compositeVao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    for (const order of geometry.orders) this.grids.set(order, this.buildGrid(order));
  }

  private buildGrid(order: number): OrderGrid {
    const gl = this.gl;
    const cells = Math.max(
      1,
      Math.min(MAX_CELLS_PER_SIDE, Math.ceil(this.geometry.tileSide(order) / MAX_CELL)),
    );
    const side = cells + 1;
    const vertices = new Float32Array(side * side * 2);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const o = (y * side + x) * 2;
        vertices[o] = x / cells;
        vertices[o + 1] = y / cells;
      }
    }
    const indices = new Uint16Array(cells * cells * 6);
    let k = 0;
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const a = y * side + x;
        indices[k++] = a;
        indices[k++] = a + 1;
        indices[k++] = a + side;
        indices[k++] = a + side;
        indices[k++] = a + 1;
        indices[k++] = a + side + 1;
      }
    }
    const vao = gl.createVertexArray()!;
    const vbo = gl.createBuffer()!;
    const ibo = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, indexCount: indices.length };
  }

  private tileUrl(order: number, ipix: number): string {
    return hipsUrl(`${order}/${ipix}.jpg`);
  }

  private request(order: number, ipix: number): void {
    const key = `${order}/${ipix}`;
    if (this.textures.has(key) || this.loading.has(key) || this.failed.has(key)) return;
    if (this.queue.some((load) => load.key === key)) return;
    this.queue.push({ key, order, ipix, controller: new AbortController() });
  }

  private pump(): void {
    while (this.loading.size < MAX_CONCURRENT_LOADS && this.queue.length > 0) {
      const load = this.queue.shift();
      if (!load) break;
      this.loading.set(load.key, load);
      void this.load(load);
    }
  }

  private async load(load: PendingLoad): Promise<void> {
    const gl = this.gl;
    try {
      const response = await fetch(this.tileUrl(load.order, load.ipix), {
        signal: load.controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) {
        throw new Error(`${this.tileUrl(load.order, load.ipix)} is not an image (${blob.type})`);
      }
      const bitmap = await createImageBitmap(blob, {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
      if (load.controller.signal.aborted) {
        bitmap.close();
        return;
      }
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      bitmap.close();
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.textures.set(load.key, { texture, lastUsed: this.frameCount });
      this.evict();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        this.failed.add(load.key);
        console.warn(`hips tile ${load.key} failed`, error);
      }
    } finally {
      this.loading.delete(load.key);
      this.pump();
    }
  }

  /** Drop the least recently drawn tile, never the coarsest order. */
  private evict(): void {
    if (this.textures.size <= MAX_TEXTURES) return;
    let oldestKey: string | null = null;
    let oldest = Infinity;
    for (const [key, entry] of this.textures) {
      if (key.startsWith('0/')) continue;
      if (entry.lastUsed < oldest) {
        oldest = entry.lastUsed;
        oldestKey = key;
      }
    }
    if (!oldestKey) return;
    const entry = this.textures.get(oldestKey)!;
    this.gl.deleteTexture(entry.texture);
    this.textures.delete(oldestKey);
  }

  /**
   * Work out which tiles this view needs, start loading the missing ones and
   * rebuild the draw list. Call once per frame.
   *
   * The view is painted from a single order: the finest one whose visible tiles
   * have all arrived. A coarse tile next to a fine one shows the boundary
   * between them, because the two resolutions do not agree on brightness at
   * the pixel level, so an order that is still arriving falls back to a
   * complete coarser one instead of leaving holes in the finer one.
   */
  update(forward: Vec3, halfAngle: number, fov: number, height: number): void {
    this.frameCount++;
    const best = this.geometry.bestOrder(fov, height);
    const coarsest = this.geometry.minOrder;
    const orders = this.geometry.orders;
    const wanted = new Set<string>();
    this.drawList.length = 0;

    let chosen = -1;
    for (let i = orders.length - 1; i >= 0 && chosen < 0; i--) {
      const order = orders[i];
      if (order > best) continue;
      const n = this.geometry.visible(order, forward, halfAngle, this.visibleBuffer);
      if (n === 0) continue;
      let complete = true;
      for (let k = 0; k < n; k++) {
        const ipix = this.visibleBuffer[k];
        const key = `${order}/${ipix}`;
        if (!this.textures.has(key)) complete = false;
        // The coarsest order is always fetched so there is a background from
        // the first frame, whatever order the view happens to want.
        if (order === best || order === coarsest) {
          wanted.add(key);
          this.request(order, ipix);
        }
      }
      if (complete) chosen = order;
    }

    if (chosen >= 0) {
      const n = this.geometry.visible(chosen, forward, halfAngle, this.visibleBuffer);
      for (let k = 0; k < n; k++) {
        const ipix = this.visibleBuffer[k];
        const entry = this.textures.get(`${chosen}/${ipix}`);
        if (!entry) continue;
        entry.lastUsed = this.frameCount;
        this.drawList.push({ order: chosen, ipix, texture: entry.texture });
      }
    }

    for (const load of this.queue) {
      if (!wanted.has(load.key)) load.controller.abort();
    }
    this.queue = this.queue.filter((load) => wanted.has(load.key));
    this.pump();
  }

  get residentTiles(): number {
    return this.textures.size;
  }

  /** Offscreen target the survey is painted into before it is added to the sky. */
  private ensureTarget(width: number, height: number): void {
    if (this.target && this.targetWidth === width && this.targetHeight === height) return;
    const gl = this.gl;
    if (this.targetFramebuffer) gl.deleteFramebuffer(this.targetFramebuffer);
    if (this.target) gl.deleteTexture(this.target);
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.target = texture;
    this.targetFramebuffer = framebuffer;
    this.targetWidth = width;
    this.targetHeight = height;
  }

  draw(frame: SkyFrame, params: HipsRenderParams): number {
    const gl = this.gl;
    if (this.drawList.length === 0) return 0;
    const { program, geometry, cornerScratch } = this;
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    this.ensureTarget(width, height);

    // Painter's order into an offscreen target: coarse orders first, finer
    // orders overwrite them. Blending a parent with its children would show
    // every tile boundary, because the two resolutions do not agree on
    // brightness at the pixel level.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targetFramebuffer);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);

    gl.useProgram(program.handle);
    setMat3(gl, program.uniforms.uIcrsToView, frame.icrsToView);
    setMat3(gl, program.uniforms.uViewToHor, matTranspose(frame.horToView));
    gl.uniform2f(
      program.uniforms.uNdcScale,
      params.scale / (params.width / 2),
      params.scale / (params.height / 2),
    );
    gl.uniform1f(program.uniforms.uExtinction, params.extinction);
    gl.uniform1f(program.uniforms.uGain, params.gain);
    gl.uniform1f(program.uniforms.uPedestal, params.pedestal);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(program.uniforms.uTex, 0);

    const beta = frame.beta;
    for (const item of this.drawList) {
      const grid = this.grids.get(item.order);
      if (!grid) continue;

      // Aberration shifts the whole sky, background included, so the survey is
      // placed with the same apparent direction the stars use.
      const centre = geometry.centre(item.order, item.ipix);
      let ax = centre[0] + beta[0];
      let ay = centre[1] + beta[1];
      let az = centre[2] + beta[2];
      let inv = 1 / Math.hypot(ax, ay, az);
      ax *= inv;
      ay *= inv;
      az *= inv;
      for (let i = 0; i < 4; i++) {
        const corner = geometry.corner(item.order, item.ipix, i);
        let x = corner[0] + beta[0];
        let y = corner[1] + beta[1];
        let z = corner[2] + beta[2];
        inv = 1 / Math.hypot(x, y, z);
        x *= inv;
        y *= inv;
        z *= inv;
        cornerScratch[i * 3] = x - ax;
        cornerScratch[i * 3 + 1] = y - ay;
        cornerScratch[i * 3 + 2] = z - az;
      }
      gl.uniform3fv(program.uniforms['uCorner[0]'], cornerScratch);
      const offset = viewOffset(frame, [ax, ay, az]);
      gl.uniform3f(program.uniforms.uTileOffset, offset[0], offset[1], offset[2]);

      gl.bindTexture(gl.TEXTURE_2D, item.texture);
      gl.bindVertexArray(grid.vao);
      gl.drawElements(gl.TRIANGLES, grid.indexCount, gl.UNSIGNED_SHORT, 0);
    }

    // The survey is light added to the sky gradient, so the target is composited
    // additively rather than replacing what is underneath.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.composite.handle);
    gl.bindTexture(gl.TEXTURE_2D, this.target);
    gl.uniform1i(this.composite.uniforms.uTex, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(this.compositeVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    return this.drawList.length;
  }

  dispose(): void {
    const gl = this.gl;
    for (const entry of this.textures.values()) gl.deleteTexture(entry.texture);
    this.textures.clear();
    for (const grid of this.grids.values()) gl.deleteVertexArray(grid.vao);
    if (this.targetFramebuffer) gl.deleteFramebuffer(this.targetFramebuffer);
    if (this.target) gl.deleteTexture(this.target);
    gl.deleteVertexArray(this.compositeVao);
    gl.deleteBuffer(this.compositeQuad);
    gl.deleteProgram(this.composite.handle);
    gl.deleteProgram(this.program.handle);
  }
}
