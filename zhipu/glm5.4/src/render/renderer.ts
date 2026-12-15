// 恒星渲染器（WebGL2）。两条路径共用同一个片元着色器与色调映射：
//   GPU 路径   星表记录直接作为顶点属性，每块一次 drawArraysInstanced，视位置在顶点着色器里用 float32 计算；
//   CPU 路径   小视场时由 exact-stars.ts 用双精度算好屏幕坐标，这里只排布精灵。
// 光照在线性空间叠加到 RGBA16F 的 HDR 目标，再由色调映射写到画布（见 tone.ts）。

import { STAR_RECORD_SIZE, starCountBrighterThan } from '@/data/star-format.ts';
import type { StarTile } from '@/data/star-tiles.ts';
import { buildColorLut } from './star-color.ts';
import { hipsGridIndices, HIPS_VERTEX_FLOATS } from './hips-mesh.ts';
import type { HipsTile } from '@/data/hips.ts';
import { EXACT_INSTANCE_FLOATS, type ExactStars } from './exact-stars.ts';
import {
  compileProgram,
  createGl,
  createHdrTarget,
  createLutTexture,
  uniformLocations,
} from './gl-util.ts';
import type { ViewBasis } from './projection.ts';
import {
  BODY_INSTANCE_FLOATS,
  bodyFragment,
  bodyVertex,
  groundFragment,
  hipsFragment,
  hipsVertex,
  lineFragment,
  lineVertex,
  skyFragment,
  FULLSCREEN_VERTEX,
  starFragment,
  starVertexGpu,
  starVertexPoints,
  toneFragment,
  toneVertex,
} from './shaders.ts';
import { type StarFrame, mat3ColumnMajor } from './star-frame.ts';
import { exposureForSkyLuminance, starLuminanceScale } from './tone.ts';
import { MOON_GLOW_LUMINANCE } from '@/astro/atmosphere.ts';
import { LUMINANCE_PER_MAG0 } from '@/astro/constants.ts';
import { LINE_VERTEX_FLOATS, type LineBatch } from './lines.ts';
import type { Vec3 } from '@/astro/vector.ts';

export interface RenderFrame {
  /** 每帧天文参数 */
  frame: StarFrame;
  basis: ViewBasis;
  /** 投影平面坐标 → NDC 的比例 */
  scale: number;
  magLimit: number;
  /** 大气消光系数（星等/大气质量），0 = 关闭 */
  extinction: number;
  /** 大气折射缩放（0 = 关闭） */
  refraction: number;
  /** GPU 路径要画的块（含亮星文件） */
  tiles: readonly StarTile[];
  /** CPU 精确路径的结果；非空时不画 tiles */
  exact: ExactStars | null;
  /** 曝光参考亮度（cd/m²，一般取天顶） */
  skyLuminance: number;
  /** 逐像素天空背景（HDR）；null = 关闭大气（黑天） */
  sky: SkyPass | null;
  /** 色调映射之后、地面之下绘制的线 */
  lines: LinePass | null;
  /** 地面 */
  ground: GroundPass | null;
  /** 地面之上绘制的线（地平线） */
  overLines: LinePass | null;
  /** 太阳、月亮与行星的实例数据（HDR，画在恒星之后）；null = 不画 */
  bodies: Float32Array | null;
  bodyCount: number;
  /** HiPS 巡天图像（HDR，画在天光之后、恒星之前）；null = 不画 */
  hips: HipsPass | null;
}

export interface HipsDrawTile {
  tile: HipsTile;
  /** 网格顶点（hipsTileMesh，HIPS_GRID_N 细分） */
  vertices: Float32Array;
}

export interface HipsPass {
  /** 粗阶数的替补瓦片（目标阶数的瓦片还没到时先画） */
  coarse: readonly HipsDrawTile[];
  /** 目标阶数的瓦片，覆盖在替补之上 */
  fine: readonly HipsDrawTile[];
  /** 像素值 1.0 对应的亮度（cd/m²） */
  gain: number;
  /** 底噪阈值（0–1） */
  floor: number;
  /** 提亮延展结构的幂指数 */
  gamma: number;
}

/** 每个瓦片的网格细分数（8×8 个四边形）。 */
export const HIPS_GRID_N = 8;

/** 天空背景参数；方向均为地平系真位置。 */
export interface SkyPass {
  sunDir: Vec3;
  moonDir: Vec3;
  moonIllum: number;
  /** 消光系数（星等/大气质量） */
  extinction: number;
  /** 天光亮度倍率 */
  skyScale: number;
}

export interface LinePass {
  batch: LineBatch;
  /** 显示空间 RGB */
  color: readonly [number, number, number];
  /** 线宽（CSS 像素） */
  widthPx: number;
}

export interface GroundPass {
  /** 显示空间 RGB */
  color: readonly [number, number, number];
  /** 地面的界限（真高度角，弧度）：视线低于此值即为地面 */
  horizonRad: number;
}

interface TileGpu {
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
}

interface Program {
  program: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

interface Programs {
  star: Program;
  point: Program;
  tone: Program;
  sky: Program;
  ground: Program;
  line: Program;
  body: Program;
  hips: Program;
}

interface HipsGpu {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  tex: WebGLTexture;
}

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  readonly hdr: boolean;
  width = 1;
  height = 1;
  /** 设备像素比（控制器同步） */
  dpr = 1;
  private progs: Programs | null = null;
  private lutTex: WebGLTexture | null = null;
  private tileGpu = new Map<StarTile, TileGpu>();
  private exactBuffer: WebGLBuffer | null = null;
  private exactVao: WebGLVertexArrayObject | null = null;
  private toneVao: WebGLVertexArrayObject | null = null;
  private lineVao: WebGLVertexArrayObject | null = null;
  private lineBuffer: WebGLBuffer | null = null;
  private bodyVao: WebGLVertexArrayObject | null = null;
  private bodyBuffer: WebGLBuffer | null = null;
  private hipsIndexBuffer: WebGLBuffer | null = null;
  private hipsGpu = new WeakMap<HipsTile, HipsGpu>();
  private target: { fbo: WebGLFramebuffer; tex: WebGLTexture } | null = null;
  /** B−V 查色表（RGBA8），CPU 精确路径也用它取色 */
  readonly lut: Uint8Array;

  readonly canvas: HTMLCanvasElement;

  constructor(
    canvas: HTMLCanvasElement,
    onContextLost?: () => void,
    onContextRestored?: () => void,
  ) {
    const gl = createGl(canvas);
    if (!gl) throw new Error('浏览器不支持 WebGL2');
    this.canvas = canvas;
    this.gl = gl;
    this.lut = buildColorLut();
    const ext = gl.getExtension('EXT_color_buffer_float');
    this.hdr = ext !== null;
    this.initResources();
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.progs = null;
      this.tileGpu.clear();
      this.target = null;
      this.hipsGpu = new WeakMap();
      onContextLost?.();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.initResources();
      onContextRestored?.();
    });
  }

  private initResources(): void {
    const gl = this.gl;
    const prog = (vs: string, fs: string, name: string): Program => {
      const program = compileProgram(gl, vs, fs, name);
      return { program, u: uniformLocations(gl, program) };
    };
    this.progs = {
      star: prog(starVertexGpu, starFragment, '恒星'),
      point: prog(starVertexPoints, starFragment, '恒星（精确路径）'),
      tone: prog(toneVertex, toneFragment, '色调映射'),
      sky: prog(FULLSCREEN_VERTEX, skyFragment, '天空背景'),
      ground: prog(FULLSCREEN_VERTEX, groundFragment, '地面'),
      line: prog(lineVertex, lineFragment, '线段'),
      body: prog(bodyVertex, bodyFragment, '太阳月亮行星'),
      hips: prog(hipsVertex, hipsFragment, '巡天图像'),
    };
    this.lutTex = createLutTexture(gl, this.lut);
    this.exactBuffer = gl.createBuffer();
    this.exactVao = this.setupExactVao();
    this.toneVao = gl.createVertexArray();
    this.lineBuffer = gl.createBuffer();
    this.lineVao = this.setupLineVao();
    this.bodyBuffer = gl.createBuffer();
    this.bodyVao = this.setupBodyVao();
    this.hipsIndexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.hipsIndexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, hipsGridIndices(HIPS_GRID_N), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    this.target = null;
    if (this.width > 1 || this.height > 1) this.resize(this.width, this.height);
  }

  private setupExactVao(): WebGLVertexArrayObject | null {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.exactBuffer);
    const stride = EXACT_INSTANCE_FLOATS * 4;
    for (let i = 0; i < 4; i++) gl.vertexAttribDivisor(i, 1);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 28);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return vao;
  }

  private setupLineVao(): WebGLVertexArrayObject | null {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuffer);
    const stride = LINE_VERTEX_FLOATS * 4;
    for (let i = 0; i < 5; i++) gl.vertexAttribDivisor(i, 0);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 20);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 24);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return vao;
  }

  private setupBodyVao(): WebGLVertexArrayObject | null {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bodyBuffer);
    const stride = BODY_INSTANCE_FLOATS * 4;
    // 0 中心 vec2 · 1 半宽 vec2 · 2 圆面/光晕 vec3 · 3 照亮方向 vec3 · 4 亮度 · 5 光晕 · 6 颜色 vec3 · 7 类别
    const layout: Array<[number, number]> = [
      [2, 0],
      [2, 8],
      [3, 16],
      [3, 28],
      [1, 40],
      [1, 44],
      [3, 48],
      [1, 60],
    ];
    for (let i = 0; i < layout.length; i++) {
      const [size, offset] = layout[i]!;
      gl.vertexAttribDivisor(i, 1);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return vao;
  }

  /** 设备像素尺寸（乘以 devicePixelRatio 后的值）。 */
  resize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.width && h === this.height && this.target) return;
    this.width = w;
    this.height = h;
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    if (this.progs) {
      this.deleteTarget();
      const t = createHdrTarget(this.gl, w, h);
      this.target = { fbo: t.fbo, tex: t.tex };
    }
  }

  private deleteTarget(): void {
    if (this.target) {
      this.gl.deleteFramebuffer(this.target.fbo);
      this.gl.deleteTexture(this.target.tex);
      this.target = null;
    }
  }

  private tileResources(tile: StarTile): TileGpu | null {
    let g = this.tileGpu.get(tile);
    if (g) return g;
    const gl = this.gl;
    const buffer = gl.createBuffer();
    const vao = gl.createVertexArray();
    if (!buffer || !vao) return null;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, tile.records, gl.STATIC_DRAW);
    gl.bindVertexArray(vao);
    const S = STAR_RECORD_SIZE;
    // 每条记录是一个实例：属性按实例推进（除数 1），4 个顶点读同一条记录
    for (let i = 0; i < 7; i++) gl.vertexAttribDivisor(i, 1);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, S, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 1, gl.INT, S, 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 2, gl.SHORT, S, 8);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 1, gl.SHORT, S, 12);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_SHORT, S, 14);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribIPointer(5, 1, gl.SHORT, S, 16);
    gl.enableVertexAttribArray(6);
    gl.vertexAttribIPointer(6, 1, gl.UNSIGNED_BYTE, S, 18);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    g = { vao, buffer };
    this.tileGpu.set(tile, g);
    return g;
  }

  /** 释放已不再缓存的块的 GPU 资源。 */
  pruneTiles(isLive: (tile: StarTile) => boolean): void {
    for (const [tile, g] of this.tileGpu) {
      if (isLive(tile)) continue;
      this.gl.deleteBuffer(g.buffer);
      this.gl.deleteVertexArray(g.vao);
      this.tileGpu.delete(tile);
    }
  }

  /** 丢弃全部块资源（上下文恢复后）。 */
  dropTileResources(): void {
    for (const g of this.tileGpu.values()) {
      this.gl.deleteBuffer(g.buffer);
      this.gl.deleteVertexArray(g.vao);
    }
    this.tileGpu.clear();
  }

  get gpuTileCount(): number {
    return this.tileGpu.size;
  }

  /** 恒星强度（L_night 单位）→ HDR 缓冲亮度的系数（无 HDR 时含曝光）；控制器组装天体实例时用。 */
  intensityScaleFor(skyLuminance: number): number {
    return (
      starLuminanceScale(skyLuminance) * (this.hdr ? 1 : exposureForSkyLuminance(skyLuminance))
    );
  }

  /** 色调映射用的曝光。 */
  exposureFor(skyLuminance: number): number {
    return exposureForSkyLuminance(skyLuminance);
  }

  render(f: RenderFrame): void {
    const gl = this.gl;
    const p = this.progs;
    if (!p || !this.target) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    // 恒星强度以自然夜天亮度为单位，写入 HDR 缓冲时换算成 cd/m²；没有 HDR 目标时再预先乘上曝光
    const exposure = this.hdr ? 1 : exposureForSkyLuminance(f.skyLuminance);
    // 恒星强度（L_night 单位）→ 亮度：补偿曝光的自适应；无 HDR 目标时再预先乘上曝光
    const intensityScale = starLuminanceScale(f.skyLuminance) * exposure;
    // 顺序：清屏 → 巡天图像（不透明：粗阶先画，细阶覆盖）→ 天光（相加）→ 恒星（相加）→ 日月行星
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (f.hips) {
      this.drawHips(p.hips, f, f.hips.coarse);
      this.drawHips(p.hips, f, f.hips.fine);
    }
    if (f.sky) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.drawSky(p.sky, f, exposure);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);

    if (f.exact) {
      gl.useProgram(p.point.program);
      const u = p.point.u;
      gl.uniform2f(u.uViewport!, this.width, this.height);
      gl.uniform1f(u.uIntensityScale!, intensityScale);
      gl.bindVertexArray(this.exactVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.exactBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        f.exact.data.subarray(0, f.exact.instanceCount * EXACT_INSTANCE_FLOATS),
        gl.STREAM_DRAW,
      );
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, f.exact.instanceCount);
      gl.bindVertexArray(null);
    } else {
      gl.useProgram(p.star.program);
      const u = p.star.u;
      const fr = f.frame;
      gl.uniformMatrix3fv(u.uToHorizon!, false, mat3ColumnMajor(fr.toHorizon));
      gl.uniform3f(u.uBeta!, fr.beta[0], fr.beta[1], fr.beta[2]);
      gl.uniform3f(u.uObsPos!, fr.obsPos[0], fr.obsPos[1], fr.obsPos[2]);
      gl.uniform3f(u.uSunDir!, fr.sunDir[0], fr.sunDir[1], fr.sunDir[2]);
      gl.uniform1f(u.uDeflectK!, fr.deflectK);
      gl.uniform1f(u.uDt2000!, fr.dt2000);
      gl.uniform1f(u.uDt1991!, fr.dt1991);
      gl.uniform3f(u.uCenter!, f.basis.center[0], f.basis.center[1], f.basis.center[2]);
      gl.uniform3f(u.uRight!, f.basis.right[0], f.basis.right[1], f.basis.right[2]);
      gl.uniform3f(u.uUp!, f.basis.up[0], f.basis.up[1], f.basis.up[2]);
      gl.uniform1f(u.uScale!, f.scale);
      gl.uniform2f(u.uViewport!, this.width, this.height);
      gl.uniform1f(u.uDpr!, this.dpr);
      gl.uniform1f(u.uMagLimit!, f.magLimit);
      gl.uniform1f(u.uExtinction!, f.extinction);
      gl.uniform1f(u.uRefraction!, f.refraction);
      gl.uniform1f(u.uIntensityScale!, intensityScale);
      gl.uniform1i(u.uColorLut!, 0);
      for (const tile of f.tiles) {
        const g = this.tileResources(tile);
        if (!g) continue;
        const count = starCountBrighterThan(tile.header, f.magLimit);
        if (count === 0) continue;
        gl.bindVertexArray(g.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      }
      gl.bindVertexArray(null);
    }
    // 太阳、月亮与行星：预乘 alpha 混合，圆面遮住背后的星
    if (f.bodies && f.bodyCount > 0) {
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(p.body.program);
      gl.uniform2f(p.body.u.uViewport!, this.width, this.height);
      gl.bindVertexArray(this.bodyVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bodyBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        f.bodies.subarray(0, f.bodyCount * BODY_INSTANCE_FLOATS),
        gl.STREAM_DRAW,
      );
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, f.bodyCount);
      gl.bindVertexArray(null);
    }
    gl.disable(gl.BLEND);

    // 色调映射到画布
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p.tone.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.target.tex);
    gl.uniform1i(p.tone.u.uImage!, 0);
    gl.uniform1f(p.tone.u.uExposure!, exposureForSkyLuminance(f.skyLuminance));
    gl.bindVertexArray(this.toneVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    // 显示空间：网格与星座线 → 地面 → 地平线
    if (!f.lines && !f.ground && !f.overLines) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (f.lines) this.drawLines(p.line, f.lines);
    if (f.ground) this.drawGround(p.ground, f.ground, f.basis, f.scale);
    if (f.overLines) this.drawLines(p.line, f.overLines);
    gl.disable(gl.BLEND);
  }

  /** 巡天瓦片：每个瓦片一次 drawElements（纹理 + 顶点缓冲按键复用）。 */
  private drawHips(prog: Program, f: RenderFrame, tiles: readonly HipsDrawTile[]): void {
    const gl = this.gl;
    if (tiles.length === 0) return;
    gl.useProgram(prog.program);
    const u = prog.u;
    const fr = f.frame;
    gl.uniformMatrix3fv(u.uToHorizon!, false, mat3ColumnMajor(fr.toHorizon));
    gl.uniform3f(u.uCenter!, f.basis.center[0], f.basis.center[1], f.basis.center[2]);
    gl.uniform3f(u.uRight!, f.basis.right[0], f.basis.right[1], f.basis.right[2]);
    gl.uniform3f(u.uUp!, f.basis.up[0], f.basis.up[1], f.basis.up[2]);
    gl.uniform1f(u.uScale!, f.scale);
    gl.uniform1f(u.uGain!, f.hips!.gain);
    gl.uniform1f(u.uFloor!, f.hips!.floor);
    gl.uniform1f(u.uGamma!, f.hips!.gamma);
    gl.uniform1f(u.uRefraction!, f.refraction);
    gl.uniform3f(u.uBeta!, fr.beta[0], fr.beta[1], fr.beta[2]);
    gl.uniform1f(u.uExtinction!, f.extinction);
    gl.uniform1i(u.uTex!, 0);
    gl.activeTexture(gl.TEXTURE0);
    const count = HIPS_GRID_N * HIPS_GRID_N * 6;
    for (const d of tiles) {
      const g = this.hipsResources(d);
      if (!g) continue;
      gl.bindVertexArray(g.vao);
      gl.bindTexture(gl.TEXTURE_2D, g.tex);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);
  }

  private hipsResources(d: HipsDrawTile): HipsGpu | null {
    const gl = this.gl;
    let g = this.hipsGpu.get(d.tile);
    if (g) return g;
    const image = d.tile.image;
    if (!image) return null;
    const tex = gl.createTexture();
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!tex || !vao || !vbo) {
      if (tex) gl.deleteTexture(tex);
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      return null;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    // 彩色巡天 JPEG 是面向显示的合成图（已经过拉伸），像素值直接当作线性亮度比例使用，
    // 不做 sRGB 解码——否则暗至 0.003 的底噪会让整幅图像几乎不可见
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, d.vertices, gl.STATIC_DRAW);
    gl.bindVertexArray(vao);
    // 共享的索引缓冲绑定属于 VAO 状态，必须在 VAO 绑定时设置
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.hipsIndexBuffer);
    const stride = HIPS_VERTEX_FLOATS * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 12);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    g = { vao, vbo, tex };
    this.hipsGpu.set(d.tile, g);
    return g;
  }

  /** 释放已淘汰瓦片的 GPU 资源。 */
  releaseHipsTiles(tiles: readonly HipsTile[]): void {
    for (const t of tiles) {
      const g = this.hipsGpu.get(t);
      if (!g) continue;
      this.gl.deleteVertexArray(g.vao);
      this.gl.deleteBuffer(g.vbo);
      this.gl.deleteTexture(g.tex);
      this.hipsGpu.delete(t);
    }
  }

  /** 天空背景（HDR，覆盖整个目标）。 */
  private drawSky(prog: Program, f: RenderFrame, exposure: number): void {
    const gl = this.gl;
    const s = f.sky!;
    // 天光叠加在巡天图像上（相加混合，由 render() 设置）：大气散射光与天体的光相加
    gl.useProgram(prog.program);
    const u = prog.u;
    gl.uniform2f(u.uScale2!, f.scale, f.scale);
    gl.uniform3f(u.uCenter!, f.basis.center[0], f.basis.center[1], f.basis.center[2]);
    gl.uniform3f(u.uRight!, f.basis.right[0], f.basis.right[1], f.basis.right[2]);
    gl.uniform3f(u.uUp!, f.basis.up[0], f.basis.up[1], f.basis.up[2]);
    gl.uniform3f(u.uSunDir!, s.sunDir[0], s.sunDir[1], s.sunDir[2]);
    gl.uniform3f(u.uMoonDir!, s.moonDir[0], s.moonDir[1], s.moonDir[2]);
    gl.uniform1f(u.uMoonIllum!, s.moonIllum);
    gl.uniform1f(u.uExtinction!, s.extinction);
    gl.uniform1f(u.uSkyScale!, s.skyScale * exposure);
    gl.uniform1f(u.uAtmosphere!, 1);
    gl.uniform1f(u.uLumMag0!, LUMINANCE_PER_MAG0);
    gl.uniform1f(u.uMoonGlow!, MOON_GLOW_LUMINANCE);
    gl.bindVertexArray(this.toneVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  private drawGround(prog: Program, g: GroundPass, basis: ViewBasis, scale: number): void {
    const gl = this.gl;
    gl.useProgram(prog.program);
    const u = prog.u;
    // 一像素的角尺寸：屏幕高度上视场角约为 fov（视场角定义为上下边缘的张角）
    gl.uniform2f(u.uScale2!, scale, scale);
    gl.uniform3f(u.uCenter!, basis.center[0], basis.center[1], basis.center[2]);
    gl.uniform3f(u.uRight!, basis.right[0], basis.right[1], basis.right[2]);
    gl.uniform3f(u.uUp!, basis.up[0], basis.up[1], basis.up[2]);
    gl.uniform3f(u.uGroundColor!, g.color[0], g.color[1], g.color[2]);
    gl.uniform1f(u.uHorizonRad!, g.horizonRad);
    gl.uniform1f(u.uEdgeRad!, 1 / (scale * this.height));
    gl.bindVertexArray(this.toneVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  private drawLines(prog: Program, pass: LinePass): void {
    const gl = this.gl;
    const batch = pass.batch;
    if (batch.count === 0) return;
    gl.useProgram(prog.program);
    const u = prog.u;
    const half = (pass.widthPx * this.dpr) / 2;
    gl.uniform2f(u.uViewport!, this.width, this.height);
    gl.uniform1f(u.uHalfWidthPx!, half);
    gl.uniform1f(u.uExtendPx!, half + 0.75);
    gl.uniform3f(u.uColor!, pass.color[0], pass.color[1], pass.color[2]);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, batch.bytes, gl.STREAM_DRAW);
    gl.bindVertexArray(this.lineVao);
    gl.drawArrays(gl.TRIANGLES, 0, batch.count);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    this.dropTileResources();
    this.deleteTarget();
    if (this.progs) {
      for (const p of Object.values(this.progs)) gl.deleteProgram(p.program);
    }
    if (this.lutTex) gl.deleteTexture(this.lutTex);
    if (this.exactBuffer) gl.deleteBuffer(this.exactBuffer);
    if (this.exactVao) gl.deleteVertexArray(this.exactVao);
    if (this.toneVao) gl.deleteVertexArray(this.toneVao);
    if (this.lineBuffer) gl.deleteBuffer(this.lineBuffer);
    if (this.lineVao) gl.deleteVertexArray(this.lineVao);
    if (this.bodyBuffer) gl.deleteBuffer(this.bodyBuffer);
    if (this.bodyVao) gl.deleteVertexArray(this.bodyVao);
    if (this.hipsIndexBuffer) gl.deleteBuffer(this.hipsIndexBuffer);
    this.hipsGpu = new WeakMap();
    this.progs = null;
  }
}
