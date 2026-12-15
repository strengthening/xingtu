// 天象仪控制器：把天文核心（site）、相机、分块星表与渲染器接起来，处理指针/滚轮/触摸输入与点选。
// 不依赖 UI 框架；界面层通过 setXxx()/status/onPick 与它交互。

import { type Vec3, cross, normalize } from '@/astro/vector.ts';
import { timeFromDate, type AstroTime } from '@/astro/time.ts';
import { anp, createSite, dirFromAltAz, type Observer, type SiteState } from '@/astro/observer.ts';
import { npixOf, pixToVec } from '@/astro/healpix.ts';
import { angleBetween } from '@/astro/vector.ts';
import { starCountBrighterThan } from '@/data/star-format.ts';
import {
  type StarLevelInfo,
  StarTileStore,
  type FetchLike,
  type StarTile,
} from '@/data/star-tiles.ts';
import { Camera } from '@/render/camera.ts';
import {
  angularRadius,
  dirFromProjected,
  type ViewBasis,
  viewConeRadius,
} from '@/render/projection.ts';
import { Renderer } from '@/render/renderer.ts';
import { ExactStars, recordOf } from '@/render/exact-stars.ts';
import { pickStar, type PickedStar } from '@/render/picking.ts';
import { type StarFrame, horizonToIcrsApprox, starFrame } from '@/render/star-frame.ts';
import { NATURAL_SKY_LUMINANCE } from '@/astro/atmosphere.ts';

/** 视场角小于此值时改用 CPU 双精度精确路径。 */
export const EXACT_FOV_DEG = 1.0;
/** 视场角大于此值时用粗块（o2），否则用细块（o5）。 */
const COARSE_FOV_DEG = 30;
/** 细块阶与粗块阶（嵌套 scheme 下细块号右移 2·(5−2) 位得到粗块号）。 */
const FINE_ORDER = 5;
const COARSE_ORDER = 2;
const NEST_SHIFT = 2 * (FINE_ORDER - COARSE_ORDER);
const DEG = Math.PI / 180;

/** 视场角 → 星等上限（连续分段线性）。广视场只画亮星，放大时逐渐显示暗星。 */
const MAG_LIMIT_TABLE: ReadonlyArray<readonly [number, number]> = [
  [0, 13.5],
  [1, 13.5],
  [3, 12.5],
  [8, 11.5],
  [20, 10.5],
  [40, 9.5],
  [70, 8.8],
  [120, 8.3],
  [180, 8],
];

export function magLimitForFov(fovDeg: number): number {
  const t = MAG_LIMIT_TABLE;
  for (let i = 1; i < t.length; i++) {
    if (fovDeg <= t[i]![0]) {
      const [f0, m0] = t[i - 1]!;
      const [f1, m1] = t[i]!;
      return m0 + ((m1 - m0) * (fovDeg - f0)) / (f1 - f0);
    }
  }
  return t[t.length - 1]![1];
}

export interface ViewSpec {
  azDeg: number;
  altDeg: number;
  fovDeg: number;
}

export interface PlanetariumStatus {
  fovDeg: number;
  magLimit: number;
  /** 正在加载的块数 */
  loading: number;
  /** 本帧绘制的块数 */
  tiles: number;
  /** 估算的本帧恒星数 */
  stars: number;
  /** 是否使用 CPU 精确路径 */
  exact: boolean;
  hdr: boolean;
}

export interface PlanetariumOptions {
  /** 星表目录（相对站点根），默认 `<base>stars` */
  baseUrl?: string;
  fetch?: FetchLike;
  observer?: Observer;
  /** UTC 儒略日 */
  jdUtc?: number;
  view?: Partial<ViewSpec>;
  /** 大气消光系数（星等/大气质量） */
  extinction?: number;
  /** 天光亮度（cd/m²） */
  skyLuminance?: number;
}

interface LevelGeometry {
  centers: Float32Array;
  cosRadius: Float32Array;
  sinRadius: Float32Array;
}

export class Planetarium {
  readonly camera: Camera;
  readonly store: StarTileStore;
  readonly renderer: Renderer;
  observer: Observer;
  jdUtc: number;
  /** 天文条件（随时间/地点重算） */
  site!: SiteState;
  frame!: StarFrame;
  extinction: number;
  skyLuminance: number;
  skyColor: readonly [number, number, number] = [0.72, 0.82, 1.0];
  /** 天体运动的速率（天/秒），0 = 暂停 */
  timeRate = 0;
  /** 视向速度（km/s）按 HIP 编号，供精确路径使用（可选） */
  rvByHip: ReadonlyMap<number, number> | undefined;

  onPick: ((picked: PickedStar | null) => void) | null = null;
  onStatus: ((status: PlanetariumStatus) => void) | null = null;
  onReady: (() => void) | null = null;
  onError: ((message: string) => void) | null = null;

  readonly status: PlanetariumStatus = {
    fovDeg: 60,
    magLimit: 8,
    loading: 0,
    tiles: 0,
    stars: 0,
    exact: false,
    hdr: true,
  };
  private geometry = new Map<number, LevelGeometry>();
  private fineLevel!: StarLevelInfo;
  private coarseLevel!: StarLevelInfo;
  private exact = new ExactStars();
  private exactKey = '';
  private drawList: StarTile[] = [];
  private candidates: StarTile[] = [];
  private candidateKey = '';
  private lastSiteUpdate = 0;
  private raf = 0;
  private lastTime = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;
  private widthCss = 1;
  private heightCss = 1;
  private readonly abort = new AbortController();
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: {
    basis: ViewBasis;
    scale: number;
    from: Vec3;
    moved: boolean;
    x0: number;
    y0: number;
    samples: Array<{ t: number; dir: Vec3 }>;
  } | null = null;
  private pinch: { dist: number } | null = null;

  readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement, opts: PlanetariumOptions = {}) {
    this.canvas = canvas;
    const base = opts.baseUrl ?? `${import.meta.env.BASE_URL}stars`.replace(/\/$/, '');
    this.store = new StarTileStore(base, opts.fetch);
    this.renderer = new Renderer(
      canvas,
      () => this.onError?.('图形上下文丢失，正在恢复…'),
      () => {
        this.renderer.resize(this.widthCss, this.heightCss);
      },
    );
    this.observer = opts.observer ?? { latDeg: 31.23, lonDeg: 121.47, elevationM: 10 };
    this.jdUtc = opts.jdUtc ?? Date.now() / 86400000 + 2440587.5;
    this.extinction = opts.extinction ?? 0.2;
    this.skyLuminance = opts.skyLuminance ?? NATURAL_SKY_LUMINANCE;
    const view = opts.view ?? {};
    this.camera = new Camera(
      dirFromAltAz((view.altDeg ?? 35) * DEG, (view.azDeg ?? 180) * DEG),
      view.fovDeg ?? 70,
    );
    this.status.hdr = this.renderer.hdr;
    this.updateSite();
  }

  /** 加载星表并开始渲染循环。 */
  async init(): Promise<void> {
    await this.store.load();
    const levels = this.store.getCatalog().levels;
    const fine = levels.find((l) => l.order === FINE_ORDER);
    const coarse = levels.find((l) => l.order === COARSE_ORDER);
    if (!fine || !coarse) throw new Error(`星表清单需要 o${COARSE_ORDER} 与 o${FINE_ORDER} 两级块`);
    this.fineLevel = fine;
    this.coarseLevel = coarse;
    this.geometryFor(coarse);
    this.attachInput();
    this.resize();
    this.onReady?.();
    this.lastTime = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  // ---------------------------------------------------------------- 查询与设置

  getView(): ViewSpec {
    const c = this.camera.getCenter();
    return {
      altDeg: Math.asin(Math.max(-1, Math.min(1, c[1]))) / DEG,
      azDeg: Math.atan2(c[2], c[0]) / DEG,
      fovDeg: this.camera.getFovDeg(),
    };
  }

  setView(view: Partial<ViewSpec>): void {
    const cur = this.getView();
    const alt = (view.altDeg ?? cur.altDeg) * DEG;
    const az = ((view.azDeg ?? cur.azDeg) * Math.PI) / 180;
    this.camera.setView(dirFromAltAz(alt, az), view.fovDeg ?? cur.fovDeg);
    this.candidateKey = '';
  }

  setObserver(observer: Observer): void {
    this.observer = observer;
    this.updateSite(true);
  }

  setTime(jdUtc: number): void {
    this.jdUtc = jdUtc;
    this.updateSite(true);
  }

  /** 当前时刻的 AstroTime。 */
  get time(): AstroTime {
    return this.site.time;
  }

  get magLimit(): number {
    return magLimitForFov(this.camera.getFovDeg());
  }

  // ---------------------------------------------------------------- 内部：天文条件

  private updateSite(force = false): void {
    const now = performance.now();
    // 时间流动时最多每 120 ms 重算一次（满幅 1° 视场下天空移动 < 0.5 像素）
    if (!force && now - this.lastSiteUpdate < 120) return;
    this.lastSiteUpdate = now;
    const site = createSite(timeFromDate((this.jdUtc - 2440587.5) * 86400000), this.observer);
    this.site = site;
    this.frame = starFrame(site);
    this.exactKey = '';
  }

  // ---------------------------------------------------------------- 内部：块

  private geometryFor(level: StarLevelInfo): LevelGeometry {
    let g = this.geometry.get(level.order);
    if (g) return g;
    const n = npixOf(level.order);
    const centers = new Float32Array(n * 3);
    const cosRadius = new Float32Array(n);
    const sinRadius = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const c = pixToVec(level.order, i);
      centers[3 * i] = c[0];
      centers[3 * i + 1] = c[1];
      centers[3 * i + 2] = c[2];
      // 外接冠半径：到四个角的角距的最大值
      let r = 0;
      for (const [dx, dy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const) {
        r = Math.max(r, angleBetween(c, pixToVec(level.order, i, dx, dy)));
      }
      cosRadius[i] = Math.cos(r);
      sinRadius[i] = Math.sin(r);
    }
    g = { centers, cosRadius, sinRadius };
    this.geometry.set(level.order, g);
    return g;
  }

  /** 与视锥相交的块号（升序）。 */
  tilesInCone(level: StarLevelInfo, center: Vec3, radius: number): number[] {
    const g = this.geometryFor(level);
    const cosR = Math.cos(radius);
    const sinR = Math.sin(radius);
    const out: number[] = [];
    const c = g.centers;
    const n = c.length / 3;
    for (let i = 0; i < n; i++) {
      const x = c[3 * i]!;
      const y = c[3 * i + 1]!;
      const z = c[3 * i + 2]!;
      const d = x * center[0] + y * center[1] + z * center[2];
      // cos(radius + r) = cos r cos radius − sin r sin radius
      if (d >= g.cosRadius[i]! * cosR - g.sinRadius[i]! * sinR) out.push(i);
    }
    return out;
  }

  private activeLevel(): StarLevelInfo {
    return this.camera.getFovDeg() > COARSE_FOV_DEG ? this.coarseLevel : this.fineLevel;
  }

  private viewCenterIcrs(): Vec3 {
    return horizonToIcrsApprox(this.site, this.camera.getCenter());
  }

  private viewConeRadius(): number {
    const aspect = this.widthCss / Math.max(1, this.heightCss);
    // 余量：光行差 20″ 与光线偏转，再加 1′
    return Math.min(Math.PI, viewConeRadius(this.camera.getFovDeg(), aspect) + (90 / 3600) * DEG);
  }

  /** 组装本帧要画的块与候选块，并请求活动层缺的块（含被 LRU 淘汰后再次进入视场的块）。 */
  private collectTiles(): void {
    const center = this.viewCenterIcrs();
    const radius = this.viewConeRadius();
    const active = this.activeLevel();
    const other = active === this.fineLevel ? this.coarseLevel : this.fineLevel;
    const activeVisible = this.tilesInCone(active, center, radius);
    const activeReady: StarTile[] = [];
    let pending = false;
    for (const ipix of activeVisible) {
      const t = this.store.get(active, ipix);
      if (t) {
        activeReady.push(t);
        continue;
      }
      const status = this.store.statusOf(active, ipix);
      if (status === 'error') continue;
      pending = true;
      this.store.request(active, ipix);
    }
    const list: StarTile[] = [this.store.getBright()];
    if (pending) {
      // 活动层还没到齐：用另一层已加载的块补位，但跳过已被活动层覆盖的，避免重复画同一颗星
      for (const ipix of this.tilesInCone(other, center, radius)) {
        const f = this.store.get(other, ipix);
        if (!f) continue;
        const covered = activeReady.some((a) =>
          active === this.fineLevel
            ? a.ipix >> NEST_SHIFT === f.ipix
            : a.ipix === f.ipix >> NEST_SHIFT,
        );
        if (!covered) list.push(f);
      }
    }
    list.push(...activeReady);
    this.drawList = list;
    this.candidates = list;
    const ck = `${active.order}|${this.magLimit.toFixed(2)}|${list.map((t) => `${t.level.order}:${t.ipix}`).join(',')}`;
    if (ck !== this.candidateKey) {
      this.candidateKey = ck;
      this.exactKey = '';
    }
  }

  // ---------------------------------------------------------------- 内部：渲染循环

  private loop = (now: number): void => {
    if (this.disposed) return;
    const dt = Math.min(0.1, (now - this.lastTime) / 1000);
    this.lastTime = now;
    this.tick(dt);
    this.raf = requestAnimationFrame(this.loop);
  };

  /** 推进一帧（动画循环调用；测试与调试也可直接调用）。 */
  tick(dt: number): void {
    if (this.timeRate !== 0) {
      this.jdUtc += (this.timeRate * dt) / 86400;
      this.updateSite();
    }
    this.camera.step(dt);
    if (this.fineLevel) {
      this.collectTiles();
      this.pruneGpu();
    }
    this.render();
  }

  private pruneGpu(): void {
    if (this.renderer.gpuTileCount < 64) return;
    this.renderer.pruneTiles(
      (tile) =>
        tile === this.store.getBright() || this.store.statusOf(tile.level, tile.ipix) === 'ready',
    );
  }

  private render(): void {
    const cam = this.camera;
    const basis = cam.getBasis();
    const scale = cam.getNdcScale();
    const fov = cam.getFovDeg();
    const limit = this.magLimit;
    const dpr = this.renderer.dpr;
    let exact: ExactStars | null = null;
    if (fov < EXACT_FOV_DEG && this.fineLevel) {
      const key = `${this.exactKeyMeta()}|${this.candidateKey}`;
      if (key !== this.exactKey) {
        // 锥外多算 1.2°，相机在同一组块内平移时不用重算
        const cone = this.viewConeRadius() + 1.2 * DEG;
        this.exact.update(
          this.candidates,
          limit,
          this.site,
          this.viewCenterIcrs(),
          Math.cos(cone),
          this.rvByHip,
        );
        this.exactKey = key;
      }
      this.exact.project(
        basis,
        scale,
        this.renderer.width,
        this.renderer.height,
        dpr,
        this.extinction,
        this.renderer.lut,
      );
      exact = this.exact;
    }
    const lum = this.skyLuminance;
    const sky: [number, number, number] = [
      this.skyColor[0] * lum,
      this.skyColor[1] * lum,
      this.skyColor[2] * lum,
    ];
    this.renderer.render({
      frame: this.frame,
      basis,
      scale,
      magLimit: limit,
      extinction: this.extinction,
      tiles: this.drawList,
      exact,
      skyColor: sky,
      skyLuminance: lum,
    });
    // 状态
    const st = this.status;
    st.fovDeg = fov;
    st.magLimit = limit;
    st.loading = this.store.pending;
    st.tiles = exact ? this.candidates.length : this.drawList.length;
    st.exact = exact !== null;
    st.stars = exact
      ? exact.instanceCount
      : this.drawList.reduce((s, t) => s + starCountBrighterThan(t.header, limit), 0);
    this.onStatus?.(st);
  }

  private exactKeyMeta(): string {
    // site 每次重算都会换对象，用 jdUtc 与观测地作键
    return `${this.jdUtc.toFixed(8)}|${this.observer.latDeg},${this.observer.lonDeg}`;
  }

  // ---------------------------------------------------------------- 尺寸

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width || this.canvas.clientWidth || 1);
    const h = Math.max(1, rect.height || this.canvas.clientHeight || 1);
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    this.widthCss = w;
    this.heightCss = h;
    this.renderer.dpr = dpr;
    this.renderer.resize(w * dpr, h * dpr);
  }

  // ---------------------------------------------------------------- 输入

  private attachInput(): void {
    const el = this.canvas;
    const signal = this.abort.signal;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(el);
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', this.onPointerDown, { signal });
    el.addEventListener('pointermove', this.onPointerMove, { signal });
    el.addEventListener('pointerup', this.onPointerUp, { signal });
    el.addEventListener('pointercancel', this.onPointerUp, { signal });
    el.addEventListener('wheel', this.onWheel, { signal, passive: false });
    el.addEventListener('dblclick', this.onDoubleClick, { signal });
    el.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
  }

  private ndc(clientX: number, clientY: number): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [((clientX - r.left) / r.width) * 2 - 1, 1 - ((clientY - r.top) / r.height) * 2];
  }

  /** 屏幕点 → 地平系方向（用给定标架）。 */
  dirAt(
    clientX: number,
    clientY: number,
    basis = this.camera.getBasis(),
    scale = this.camera.getNdcScale(),
  ): Vec3 {
    const [x, y] = this.ndc(clientX, clientY);
    return dirFromProjected(basis, x / scale, y / scale);
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // 合成事件或指针已释放时捕获会失败，不影响拖拽逻辑
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.camera.stopFling();
    if (this.pointers.size === 1) {
      const basis = this.camera.getBasis();
      this.camera.beginDrag();
      this.drag = {
        basis,
        scale: this.camera.getNdcScale(),
        from: this.dirAt(e.clientX, e.clientY, basis),
        moved: false,
        x0: e.clientX,
        y0: e.clientY,
        samples: [{ t: performance.now(), dir: this.dirAt(e.clientX, e.clientY, basis) }],
      };
      this.pinch = null;
    } else if (this.pointers.size === 2) {
      this.pinch = { dist: this.pointerDistance() };
      this.drag = null;
    }
  };

  private pointerDistance(): number {
    const [a, b] = [...this.pointers.values()];
    return Math.hypot(a!.x - b!.x, a!.y - b!.y);
  }

  private onPointerMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (this.pointers.size === 2 && this.pinch) {
      const dist = this.pointerDistance();
      const [a, b] = [...this.pointers.values()];
      const mx = (a!.x + b!.x) / 2;
      const my = (a!.y + b!.y) / 2;
      const basis = this.camera.getBasis();
      const about = this.dirAt(mx, my, basis);
      if (dist > 0 && this.pinch.dist > 0) this.camera.zoom(this.pinch.dist / dist, about);
      this.pinch.dist = dist;
      return;
    }
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 3) return;
    d.moved = true;
    const to = this.dirAt(e.clientX, e.clientY, d.basis, d.scale);
    // 相对按下时的视图绝对定位（beginDrag），被抓住的点始终在指针下
    this.camera.drag(d.from, to);
    const now = performance.now();
    d.samples.push({ t: now, dir: to });
    while (d.samples.length > 2 && now - d.samples[0]!.t > 120) d.samples.shift();
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return;
    const d = this.drag;
    this.camera.endDrag();
    if (this.pointers.size === 0) {
      this.drag = null;
      this.pinch = null;
      if (!d) return;
      if (!d.moved) {
        this.pick(e.clientX, e.clientY);
        return;
      }
      // 惯性：最近 120 ms 的平均角速度
      const now = performance.now();
      const recent = d.samples.filter((s) => now - s.t <= 120);
      if (recent.length >= 2 && now - recent[recent.length - 1]!.t < 60) {
        const a = recent[0]!;
        const b = recent[recent.length - 1]!;
        // 与拖拽同一方向：拖拽作用的是“把 b.dir 转回 a.dir”的旋转，轴为 b × a
        const axis = cross(b.dir, a.dir);
        const len = Math.hypot(axis[0], axis[1], axis[2]);
        if (len > 1e-9) {
          const angle = angleBetween(a.dir, b.dir);
          this.camera.fling(normalize(axis), angle / Math.max(0.016, (b.t - a.t) / 1000));
        }
      }
    } else if (this.pointers.size === 1) {
      // 双指变单指：以剩下的手指重新开始拖拽
      const [rest] = [...this.pointers.values()];
      const basis = this.camera.getBasis();
      this.camera.beginDrag();
      this.pinch = null;
      this.drag = {
        basis,
        scale: this.camera.getNdcScale(),
        from: this.dirAt(rest!.x, rest!.y, basis),
        moved: true,
        x0: rest!.x,
        y0: rest!.y,
        samples: [],
      };
    }
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.heightCss : 1;
    const delta = e.deltaY * unit;
    const perPx = e.ctrlKey ? 0.01 : 0.0025;
    const about = this.dirAt(e.clientX, e.clientY);
    this.camera.zoom(Math.exp(delta * perPx), about);
  };

  private onDoubleClick = (e: MouseEvent): void => {
    this.camera.zoom(0.5, this.dirAt(e.clientX, e.clientY));
  };

  /** 在屏幕坐标处点选最近的恒星。 */
  pick(clientX: number, clientY: number): PickedStar | null {
    const dir = this.dirAt(clientX, clientY);
    const radius = angularRadius(this.camera.getFovDeg(), (12 / Math.max(1, this.heightCss)) * 2);
    const limit = this.magLimit;
    let picked: PickedStar | null = null;
    if (this.camera.getFovDeg() < EXACT_FOV_DEG && this.exact.count > 0) {
      const i = this.exact.nearest(dir, radius);
      if (i >= 0) {
        const h = this.exact.dirOf(i);
        picked = {
          record: recordOf(this.exact.refs[i]!),
          ref: this.exact.refs[i]!,
          dir: h,
          separation: angleBetween(h, dir),
          alt: Math.asin(Math.max(-1, Math.min(1, h[1]))),
          az: anp(Math.atan2(h[2], h[0])),
        };
      }
    } else {
      picked = pickStar(dir, radius, this.candidates, limit, this.site, this.rvByHip);
    }
    this.onPick?.(picked);
    return picked;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.abort.abort();
    this.resizeObserver?.disconnect();
    this.renderer.dispose();
  }
}
