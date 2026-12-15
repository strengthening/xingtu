// 天象仪控制器：把天文核心（site）、相机、分块星表与渲染器接起来，处理指针/滚轮/触摸输入与点选。
// 不依赖 UI 框架；界面层通过 setXxx()/status/onPick 与它交互。

import { type Vec3, cross, normalize } from '@/astro/vector.ts';
import { timeFromDate, type AstroTime } from '@/astro/time.ts';
import { anp, createSite, dirFromAltAz, type Observer, type SiteState } from '@/astro/observer.ts';
import { getTables, loadTables } from '@/astro/tables.ts';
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
import { HIPS_GRID_N, Renderer, type HipsDrawTile } from '@/render/renderer.ts';
import { ExactStars, recordOf } from '@/render/exact-stars.ts';
import { pickStar, type PickedStar } from '@/render/picking.ts';
import { type StarFrame, horizonToIcrsApprox, starFrame } from '@/render/star-frame.ts';
import {
  type AtmosphereConfig,
  DEFAULT_ATMOSPHERE,
  NATURAL_SKY_LUMINANCE,
  refractionFromApparent,
  refractionScalePt,
  refractedDirection,
  skyBrightness,
} from '@/astro/atmosphere.ts';
import { BODIES, computeBodies, type BodyId, type BodyState } from '@/astro/solarsystem.ts';
import {
  buildBodyInstances,
  surfaceLuminance,
  type PickedBody,
  BODY_INSTANCE_FLOATS,
} from '@/render/bodies.ts';
import {
  azimuthalGrid,
  cardinalDirs,
  equatorialGrid,
  type GridSpec,
  horizonCircle,
} from '@/render/grids.ts';
import { LineBatch } from '@/render/lines.ts';
import { PolylineSet, projectDirs } from '@/render/overlay.ts';
import {
  estimateTextWidth,
  layoutLabels,
  type LabelCandidate,
  type PlacedLabel,
} from '@/render/labels.ts';
import { loadSkyData, type SkyData } from '@/data/sky-data.ts';
import { DATA_SOURCES } from '@/data/sources.ts';
import {
  hipsOrderForView,
  hipsTileSize,
  loadHips,
  selectHipsTiles,
  type HipsTile,
  type HipsTileCache,
} from '@/data/hips.ts';
import { hipsTileMesh } from '@/render/hips-mesh.ts';
import { SkyAnchors } from '@/render/sky-anchors.ts';

/** 视场角小于此值时改用 CPU 双精度精确路径。 */
export const EXACT_FOV_DEG = 1.0;
/** 视场角大于此值时用粗块（o2），否则用细块（o5）。 */
const COARSE_FOV_DEG = 30;
/** 细块阶与粗块阶（嵌套 scheme 下细块号右移 2·(5−2) 位得到粗块号）。 */
const FINE_ORDER = 5;
const COARSE_ORDER = 2;
const NEST_SHIFT = 2 * (FINE_ORDER - COARSE_ORDER);
const DEG = Math.PI / 180;

/**
 * 星等上限随天光亮度的下降量：肉眼极限星等约随天光每亮 2.5 倍下降 1.9 等
 * （21.7 等/平方角秒 → 6.5 等；满月约 18.5 → 4 等）。满月约 −2.3 等，晨昏蒙影可达 −5 等以上。
 */
export function magLossForSkyLuminance(skyLuminance: number): number {
  const ratio = Math.max(1, skyLuminance / NATURAL_SKY_LUMINANCE);
  return 0.76 * 2.5 * Math.log10(ratio);
}

/** 视场角 → 星名标签的星等上限：默认 2 等，放大时逐渐放宽（最多 7 等）。 */
export function labelMagLimit(fovDeg: number): number {
  return Math.min(7, Math.max(2, 2 + 2.2 * Math.log10(60 / Math.max(0.05, fovDeg))));
}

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
  /** 巡天图像：本帧绘制的瓦片数（细阶 + 替补）、加载中数 */
  hipsTiles: number;
  hipsLoading: number;
  hipsState: 'off' | 'loading' | 'ready' | 'error';
}

export interface PlanetariumOptions {
  /** 星表目录（相对站点根），默认 `<base>stars` */
  baseUrl?: string;
  fetch?: FetchLike;
  observer?: Observer;
  /** UTC 儒略日 */
  jdUtc?: number;
  view?: Partial<ViewSpec>;
  /** 大气参数（气压、气温、消光系数、天光倍率） */
  atmosphere?: Partial<AtmosphereConfig>;
  /** 天空文化数据目录（相对站点根），默认 `<base>sky` */
  skyDataUrl?: string;
  /** 历表系数表目录（相对站点根，其下有 tables.json 与 tables.bin），默认 `<base>tables` */
  tablesUrl?: string;
  /** HiPS 巡天图像服务地址（如 https://alasky.u-strasbg.fr/DSS/DSSColor/）；默认加载，null = 关闭 */
  hipsUrl?: string | null;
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
  /** 太阳、月亮与行星（随 site 重算） */
  bodies: BodyState[] = [];
  /** 大气参数 */
  atmosphere: AtmosphereConfig;
  /** 天光、消光与折射的总开关 */
  atmosphereOn = true;
  /** 显示选项 */
  showGround = true;
  showEquatorialGrid = false;
  showAzimuthalGrid = false;
  showConstellations = true;
  showChinese = false;
  showLabels = true;
  showCardinals = true;
  /** 绘制太阳、月亮与行星 */
  showBodies = true;
  /** 绘制 HiPS 巡天背景图像 */
  showHips = true;
  /**
   * 巡天图像的显示拉伸。彩色巡天是面向显示的合成图，像素值 c 按亮度比例
   * ((c − floor) / (1 − floor))^gamma × gain 叠加到天光上（单位：自然夜天亮度）。
   * DSS colored 的默认值让银河与亮星云约 5–30 倍夜天亮度，与肉眼在暗夜的观感相当。
   */
  hipsGain = 40;
  hipsFloor = 0.05;
  hipsGamma = 0.8;
  /** 巡天图像服务（加载完成后非 null） */
  hips: HipsTileCache | null = null;
  hipsState: 'off' | 'loading' | 'ready' | 'error' = 'off';
  /** 曝光参考亮度（cd/m²）：视线中心处的天光，经平滑；大气关闭时为自然夜天光 */
  skyLuminance = NATURAL_SKY_LUMINANCE;
  /** 地面的界限（真高度角，弧度）：折射开启时约 −29′ */
  horizonRad = 0;
  /** 天空文化数据（星名、星座连线、星官）；加载失败时为 null */
  skyData: SkyData | null = null;
  /** 连找不到位置的连线端点数（加载后统计一次） */
  missingAnchors = 0;
  /** 天体运动的速率（天/秒），0 = 暂停 */
  timeRate = 0;
  /** 视向速度（km/s）按 HIP 编号，供精确路径使用（可选） */
  rvByHip: ReadonlyMap<number, number> | undefined;
  /** 星名标签与连线端点 */
  readonly anchors = new SkyAnchors();

  onPick: ((picked: PickedStar | PickedBody | null) => void) | null = null;
  onStatus: ((status: PlanetariumStatus) => void) | null = null;
  /** 每帧的标签布局结果（界面层据此更新 DOM） */
  onLabels: ((labels: readonly PlacedLabel[]) => void) | null = null;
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
    hipsTiles: 0,
    hipsLoading: 0,
    hipsState: 'off',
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
  private readonly skyDataUrl: string;
  private readonly tablesUrl: string;
  private readonly fetchImpl: FetchLike | undefined;
  // 覆盖图层
  private gridEq = new PolylineSet();
  private gridAz = new PolylineSet();
  private horizonSet = new PolylineSet();
  private gridBatch = new LineBatch(1, 1);
  private overBatch = new LineBatch(1, 1, 1024);
  private points = new Float64Array(2 * 8192);
  private gridKey = '';
  private gridCenter: Vec3 | null = null;
  private gridFov = 0;
  private labelCandidates: LabelCandidate[] = [];
  private bodyData = new Float32Array(BODY_INSTANCE_FLOATS * 16);
  private exposureValid = false;
  private exposureTime = 0;
  private hipsUrl: string | null;
  private hipsToken = 0;
  // 巡天瓦片：视锥查询缓存、本帧绘制列表、LRU 保留集
  private hipsQuery = { key: '', order: 0, tiles: [] as number[] };
  private hipsCoarse: HipsDrawTile[] = [];
  private hipsFine: HipsDrawTile[] = [];
  private hipsKeep = new Set<HipsTile>();
  private hipsVertices = new WeakMap<HipsTile, Float32Array>();
  private placedLabels: PlacedLabel[] = [];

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
    this.atmosphere = { ...DEFAULT_ATMOSPHERE, ...(opts.atmosphere ?? {}) };
    this.skyDataUrl = opts.skyDataUrl ?? `${import.meta.env.BASE_URL}sky`.replace(/\/$/, '');
    this.tablesUrl = opts.tablesUrl ?? `${import.meta.env.BASE_URL}tables`.replace(/\/$/, '');
    this.fetchImpl = opts.fetch;
    this.hipsUrl = opts.hipsUrl === undefined ? DEFAULT_HIPS_URL : opts.hipsUrl;
    const view = opts.view ?? {};
    this.camera = new Camera(
      dirFromAltAz((view.altDeg ?? 35) * DEG, (view.azDeg ?? 180) * DEG),
      view.fovDeg ?? 70,
    );
    this.status.hdr = this.renderer.hdr;
    // 天文条件（site / frame / bodies）要等历表系数表加载后才能算：见 init() 与 updateSite()
  }

  /**
   * 加载历表系数表、星表与天空文化数据，然后开始渲染循环。
   * 系数表是生成的数据文件（data/build/web/tables），不随代码打包：先加载并注入同步注册表，
   * 之后的全部天文计算（经 requireTables()）才有表可取。
   */
  async init(): Promise<void> {
    // 三者并行加载；天空文化数据失败不影响星图（只是没有连线与星名），系数表与星表失败则中止
    const [skyData] = await Promise.all([
      loadSkyData(this.skyDataUrl, this.fetchImpl).catch((e: unknown) => {
        this.onError?.(`天空文化数据加载失败：${e instanceof Error ? e.message : String(e)}`);
        return null;
      }),
      this.store.load(),
      loadTables(this.tablesUrl, this.fetchImpl),
    ]);
    const levels = this.store.getCatalog().levels;
    const fine = levels.find((l) => l.order === FINE_ORDER);
    const coarse = levels.find((l) => l.order === COARSE_ORDER);
    if (!fine || !coarse) throw new Error(`星表清单需要 o${COARSE_ORDER} 与 o${FINE_ORDER} 两级块`);
    this.fineLevel = fine;
    this.coarseLevel = coarse;
    this.geometryFor(coarse);
    if (skyData) {
      this.skyData = skyData;
      this.missingAnchors = this.anchors.resolve(this.store.getBright(), skyData);
    }
    this.updateSite(true);
    this.attachInput();
    this.resize();
    this.loadHips();
    this.onReady?.();
    this.lastTime = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  /** 后台加载巡天图像服务；失败不影响星图（hipsState = 'error'）。 */
  private loadHips(): void {
    if (!this.hipsUrl) return;
    this.hipsState = 'loading';
    const url = this.hipsUrl;
    const token = ++this.hipsToken;
    loadHips(url, { fetchImpl: this.fetchImpl, maxTiles: 220 })
      .then((cache) => {
        // 期间用户切换了巡天：丢弃这次结果
        if (token !== this.hipsToken || this.disposed) return;
        this.hips = cache;
        this.hipsState = 'ready';
        this.hipsQuery.key = '';
      })
      .catch((e: unknown) => {
        if (token !== this.hipsToken) return;
        this.hipsState = 'error';
        this.onError?.(`巡天图像不可用：${e instanceof Error ? e.message : String(e)}`);
      });
  }

  /** 当前巡天图像服务地址（null = 关闭）。 */
  get hipsServiceUrl(): string | null {
    return this.hipsUrl;
  }

  /** 切换巡天图像服务（null 关闭）：释放旧瓦片的 GPU 资源，重新加载。 */
  setHips(url: string | null): void {
    if (url === this.hipsUrl) return;
    this.hipsToken++;
    if (this.hips) this.renderer.releaseHipsTiles(this.hips.allTiles());
    this.hips = null;
    this.hipsQuery.key = '';
    this.hipsUrl = url;
    this.hipsState = url ? 'loading' : 'off';
    this.loadHips();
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

  /** 设置大气参数（消光、天光、气压、气温）与总开关。 */
  setAtmosphere(cfg: AtmosphereConfig, on = this.atmosphereOn): void {
    this.atmosphere = { ...cfg };
    this.atmosphereOn = on;
    this.exposureValid = false;
    this.updateSite(true);
  }

  /** 当前时刻的 AstroTime。 */
  get time(): AstroTime {
    return this.site.time;
  }

  /** 恒星的显示名：中文名 / IAU 专名 / 拜耳名；没有命名为 null。 */
  starName(hip: number): { title: string; iau?: string; bayer?: string } | null {
    const n = this.skyData?.names.get(hip);
    if (!n) return null;
    const title = n.zh ?? n.iau ?? n.bayer;
    return title ? { title, iau: n.iau, bayer: n.bayer } : null;
  }

  /** 生效的消光系数（星等/大气质量）；大气关闭时为 0。 */
  get extinction(): number {
    return this.atmosphereOn ? this.atmosphere.extinction : 0;
  }

  set extinction(k: number) {
    this.atmosphere.extinction = k;
  }

  /** 视线方向 dir（地平系）附近的天光亮度（cd/m²，只含散射光，不含日月圆面）；大气关闭时取自然夜天光。 */
  skyLuminanceAt(dir: Vec3): number {
    if (!this.atmosphereOn) return NATURAL_SKY_LUMINANCE;
    const sun = this.bodies[0];
    const moon = this.bodies[1];
    if (!sun || !moon) return NATURAL_SKY_LUMINANCE;
    const alt = Math.asin(Math.max(-1, Math.min(1, dir[1])));
    return skyBrightness(
      Math.max(0, alt),
      angleBetween(dir, sun.dirHor),
      angleBetween(dir, moon.dirHor),
      {
        sunAlt: (sun.altDeg * Math.PI) / 180,
        moonAlt: (moon.altDeg * Math.PI) / 180,
        moonIlluminated: moon.illuminatedFraction,
      },
      this.atmosphere,
    ).luminance;
  }

  /**
   * 曝光参考亮度：视线中心处的天光（眼睛适应的是眼前这片天空，而不是天顶——否则盯着月亮看时
   * 整个视场都会被月光散射冲成灰色）。按时间常数 ADAPTATION_SECONDS 平滑，模拟眼睛的适应过程。
   */
  private updateExposureReference(center: Vec3, now: number): void {
    const target = this.skyLuminanceAt(center);
    if (!this.exposureValid) {
      this.skyLuminance = target;
      this.exposureValid = true;
      this.exposureTime = now;
      return;
    }
    const dt = Math.min(1, Math.max(0, (now - this.exposureTime) / 1000));
    this.exposureTime = now;
    this.skyLuminance += (target - this.skyLuminance) * (1 - Math.exp(-dt / ADAPTATION_SECONDS));
  }

  /** 立刻把曝光参考设为当前视线中心的天光（跳过适应平滑；截图与测试用）。 */
  snapExposure(): void {
    this.exposureValid = false;
    this.render();
  }

  /** 地平系方向 → 视位置（大气关闭时原样返回）。 */
  refracted(dir: Vec3): Vec3 {
    return this.atmosphereOn ? refractedDirection(dir, this.atmosphere) : dir;
  }

  /** 当前绘制的星等上限：随视场放宽，随天光变亮而收紧。 */
  get magLimit(): number {
    return magLimitForFov(this.camera.getFovDeg()) - magLossForSkyLuminance(this.skyLuminance);
  }

  // ---------------------------------------------------------------- 内部：天文条件

  private updateSite(force = false): void {
    // 历表系数表尚未加载（构造之后、init() 完成之前）：init() 末尾会补算一次
    if (!getTables()) return;
    const now = performance.now();
    // 时间流动时最多每 120 ms 重算一次（满幅 1° 视场下天空移动 < 0.5 像素）
    if (!force && now - this.lastSiteUpdate < 120) return;
    this.lastSiteUpdate = now;
    const site = createSite(timeFromDate((this.jdUtc - 2440587.5) * 86400000), this.observer);
    this.site = site;
    this.frame = starFrame(site);
    this.exactKey = '';
    this.gridKey = '';
    this.bodies = computeBodies(site);
    this.horizonRad = this.atmosphereOn ? -refractionFromApparent(0, this.atmosphere) : 0;
    this.exposureValid = false;
    if (this.skyData) {
      this.anchors.update(this.exactKeyMeta(), site);
      this.anchors.toHorizon(
        this.frame,
        this.atmosphereOn ? (d) => refractedDirection(d, this.atmosphere) : null,
      );
    }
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
    const cone = viewConeRadius(this.camera.getFovDeg(), aspect);
    // 余量：光行差 20″ 与光线偏转，再加 1′；折射开启时按视锥边缘的最低高度角取折射量
    // （贴着地平线看时最多 29′，高角度小视场只有 1′ 左右，不至于多查一圈块）
    let margin = (90 / 3600) * DEG;
    if (this.atmosphereOn) {
      const altEdge = Math.asin(Math.max(-1, Math.min(1, this.camera.getCenter()[1]))) - cone;
      margin += refractionFromApparent(Math.max(0, altEdge), this.atmosphere);
    }
    return Math.min(Math.PI, cone + margin);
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
    this.updateExposureReference(basis.center, performance.now());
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
          this.atmosphereOn ? (d) => refractedDirection(d, this.atmosphere) : null,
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
    const lines = this.buildOverlays(basis, scale, fov);
    const hips = this.buildHips(fov);
    const sun = this.bodies[0];
    const moon = this.bodies[1];
    const bodyCount = this.showBodies
      ? buildBodyInstances(
          {
            bodies: this.bodies,
            basis,
            scale,
            widthPx: this.renderer.width,
            heightPx: this.renderer.height,
            dpr,
            intensityScale: this.renderer.intensityScaleFor(this.skyLuminance),
            extinction: this.extinction,
            refract: (d) => this.refracted(d),
            sunHalo: SUN_HALO_GAIN * this.skyLuminance,
          },
          this.bodyData,
        )
      : 0;
    this.renderer.render({
      frame: this.frame,
      basis,
      scale,
      magLimit: limit,
      extinction: this.extinction,
      refraction: this.atmosphereOn
        ? refractionScalePt(this.atmosphere.pressureMbar, this.atmosphere.temperatureC)
        : 0,
      tiles: this.drawList,
      exact,
      skyLuminance: this.skyLuminance,
      sky:
        this.atmosphereOn && sun && moon
          ? {
              sunDir: sun.dirHor,
              moonDir: moon.dirHor,
              moonIllum: moon.illuminatedFraction,
              extinction: this.atmosphere.extinction,
              skyScale: this.atmosphere.skyGlowScale,
            }
          : null,
      ...lines,
      bodies: bodyCount > 0 ? this.bodyData : null,
      bodyCount,
      hips,
    });
    this.updateLabels(basis, scale, fov);
    // 状态
    const st = this.status;
    st.fovDeg = fov;
    st.magLimit = limit;
    st.loading = this.store.pending;
    st.tiles = exact ? this.candidates.length : this.drawList.length;
    st.exact = exact !== null;
    st.hipsTiles = hips ? hips.fine.length + hips.coarse.length : 0;
    st.hipsLoading = this.hips ? this.hips.pending : 0;
    st.hipsState = this.hipsState;
    st.stars = exact
      ? exact.instanceCount
      : this.drawList.reduce((s, t) => s + starCountBrighterThan(t.header, limit), 0);
    this.onStatus?.(st);
  }

  // ---------------------------------------------------------------- 内部：覆盖图层

  /** 网格几何缓存：视线移动超过视场的 8% 或视场变化超过 1% 时重新生成。 */
  private ensureGridGeometry(center: Vec3, fov: number): void {
    const key = `${this.exactKeyMeta()}|${this.atmosphereOn ? 'r' : 'n'}`;
    const moved =
      !this.gridCenter ||
      angleBetween(center, this.gridCenter) > 0.08 * fov * DEG ||
      Math.abs(fov / this.gridFov - 1) > 0.01 ||
      key !== this.gridKey;
    if (!moved) return;
    this.gridCenter = center;
    this.gridFov = fov;
    this.gridKey = key;
    const radius = Math.min(Math.PI, this.viewConeRadius() + 0.1 * fov * DEG + (1 / 60) * DEG);
    const spec: GridSpec = {
      site: this.site,
      center,
      radius,
      fovDeg: fov,
      refracted: this.atmosphereOn,
    };
    if (this.showEquatorialGrid) {
      this.gridEq.clear();
      for (const p of equatorialGrid(spec)) this.gridEq.push(p);
    }
    if (this.showAzimuthalGrid) {
      this.gridAz.clear();
      for (const p of azimuthalGrid(spec)) this.gridAz.push(p);
    }
    this.horizonSet.clear();
    for (const p of horizonCircle(spec)) this.horizonSet.push(p);
  }

  private ensurePoints(count: number): Float64Array {
    if (this.points.length < count)
      this.points = new Float64Array(Math.max(count, this.points.length * 2));
    return this.points;
  }

  /**
   * 组装巡天图像图层：按视场角选阶数，查询视锥内的瓦片（相机不大幅移动时复用上次查询），
   * 已到的目标阶瓦片直接画，没到的用已到的粗阶祖先替补；并请求缺的瓦片、淘汰久未使用的。
   */
  private buildHips(fov: number): {
    coarse: HipsDrawTile[];
    fine: HipsDrawTile[];
    gain: number;
    floor: number;
    gamma: number;
  } | null {
    const cache = this.hips;
    if (!this.showHips || !cache) return null;
    const center = this.viewCenterIcrs();
    const order = hipsOrderForView(fov, this.renderer.height, cache.props);
    // 查询锥在视锥外加一圈余量：相机小幅移动时不必重新查询，邻近瓦片也已就绪。
    // 余量随瓦片尺度走（至少半块、至多视锥半径的 20% 与 2°），高阶小视场不会一次请求几百块
    const cone = Math.min(Math.PI, this.viewConeRadius());
    const radius = Math.min(
      Math.PI,
      cone + Math.min(2 * DEG, Math.max(0.6 * hipsTileSize(order), 0.2 * cone)),
    );
    // 键：阶数 + 视心方向（按视场角 3% 量化）+ 锥角
    const q = Math.max(1e-4, 0.03 * fov);
    const key = `${order}|${(center[0] / q).toFixed(0)},${(center[1] / q).toFixed(0)},${(center[2] / q).toFixed(0)}|${radius.toFixed(4)}`;
    if (key !== this.hipsQuery.key) {
      this.hipsQuery = { key, order, tiles: selectHipsTiles(order, center, radius) };
    }
    const { tiles, order: o } = this.hipsQuery;
    const fine = this.hipsFine;
    const coarse = this.hipsCoarse;
    fine.length = 0;
    coarse.length = 0;
    const keep = this.hipsKeep;
    keep.clear();
    for (const ipix of tiles) {
      const t = cache.get(o, ipix);
      if (t?.state === 'ready') {
        fine.push(this.hipsDrawTile(t));
        keep.add(t);
        continue;
      }
      if (!t) {
        cache.request(o, ipix);
        // 同时预取三级祖先，视场移动时先有粗图可看
        if (o >= 3) cache.request(o - 3, ipix >> 6);
      }
      // 沿祖先上溯到第一块已到的粗阶瓦片（中间层级未必在缓存里，跳过继续找）
      for (let a = o - 1, p = ipix >> 2; a >= 0; a--, p >>= 2) {
        const anc = cache.get(a, p);
        if (!anc) continue;
        if (anc.state === 'ready') {
          if (!keep.has(anc)) {
            keep.add(anc);
            coarse.push(this.hipsDrawTile(anc));
          }
          break;
        }
        if (anc.state === 'error') break;
      }
    }
    const victims = cache.evict(keep);
    if (victims.length > 0) this.renderer.releaseHipsTiles(victims);
    cache.touch(keep);
    return {
      coarse,
      fine,
      gain: this.hipsGain * NATURAL_SKY_LUMINANCE,
      floor: this.hipsFloor,
      gamma: this.hipsGamma,
    };
  }

  private hipsDrawTile(tile: HipsTile): HipsDrawTile {
    let v = this.hipsVertices.get(tile);
    if (!v) {
      v = hipsTileMesh(tile.order, tile.ipix, HIPS_GRID_N);
      this.hipsVertices.set(tile, v);
    }
    return { tile, vertices: v };
  }

  /** 组装本帧的线段图层。 */
  private buildOverlays(
    basis: ViewBasis,
    scale: number,
    fov: number,
  ): {
    lines: { batch: LineBatch; color: readonly [number, number, number]; widthPx: number } | null;
    ground: { color: readonly [number, number, number]; horizonRad: number } | null;
    overLines: {
      batch: LineBatch;
      color: readonly [number, number, number];
      widthPx: number;
    } | null;
  } {
    const grid = this.showEquatorialGrid || this.showAzimuthalGrid || this.showGround;
    if (grid) this.ensureGridGeometry(basis.center, fov);
    this.gridBatch.clear();
    this.overBatch.clear();
    if (this.showEquatorialGrid) {
      const pts = this.ensurePoints(2 * this.gridEq.count);
      const n = this.gridEq.project(basis, scale, pts);
      this.gridBatch.polyline(pts, n, this.gridEq.starts, 0.5);
    }
    if (this.showAzimuthalGrid) {
      const pts = this.ensurePoints(2 * this.gridAz.count);
      const n = this.gridAz.project(basis, scale, pts);
      this.gridBatch.polyline(pts, n, this.gridAz.starts, 0.5);
    }
    if (this.skyData && (this.showConstellations || this.showChinese)) {
      const a = this.anchors;
      if (a.length > 0) {
        const pts = this.ensurePoints(2 * a.length);
        projectDirs(a.dirsHor, a.length, basis, scale, pts);
        if (this.showConstellations) this.emitLines(a.western.polylines, pts, 0.75);
        if (this.showChinese) this.emitLines(a.chinese.polylines, pts, 0.85);
      }
    }
    if (this.showGround) {
      const pts = this.ensurePoints(2 * this.horizonSet.count);
      const n = this.horizonSet.project(basis, scale, pts);
      this.overBatch.polyline(pts, n, this.horizonSet.starts, 0.9);
    }
    const dark = this.skyLuminance > 20 * NATURAL_SKY_LUMINANCE;
    return {
      lines:
        this.gridBatch.count > 0
          ? {
              batch: this.gridBatch,
              color: dark ? [0.05, 0.08, 0.12] : [0.55, 0.62, 0.78],
              widthPx: 1,
            }
          : null,
      ground: this.showGround
        ? { color: dark ? [0.32, 0.3, 0.24] : [0.045, 0.05, 0.035], horizonRad: this.horizonRad }
        : null,
      overLines:
        this.overBatch.count > 0
          ? {
              batch: this.overBatch,
              color: dark ? [0.1, 0.1, 0.1] : [0.75, 0.78, 0.7],
              widthPx: 1.2,
            }
          : null,
    };
  }

  /** 折线（锚点下标）→ 线段。端点在视线反方向附近（NaN）时跳过该段。 */
  private emitLines(polylines: readonly number[][], pts: Float64Array, alpha: number): void {
    for (const line of polylines) {
      for (let i = 1; i < line.length; i++) {
        const a = 2 * line[i - 1]!;
        const b = 2 * line[i]!;
        const ax = pts[a]!;
        const ay = pts[a + 1]!;
        const bx = pts[b]!;
        const by = pts[b + 1]!;
        if (ax !== ax || bx !== bx) continue;
        this.gridBatch.segment(ax, ay, bx, by, alpha);
      }
    }
  }

  /** 标签：星名（按视场放宽星等）、方位点；贪心防重叠。 */
  private updateLabels(basis: ViewBasis, scale: number, fov: number): void {
    if (!this.onLabels) return;
    const cands = this.labelCandidates;
    cands.length = 0;
    // 天光很亮（晨昏蒙影、白昼）时不显示星名
    const starLabels = this.skyLuminance < 100 * NATURAL_SKY_LUMINANCE;
    if (this.showLabels && starLabels && this.skyData) {
      const limit = labelMagLimit(fov);
      const a = this.anchors;
      const h = a.dirsHor;
      const c = basis.center;
      const cosR = Math.cos(this.viewConeRadius() + 0.5 * DEG);
      for (const i of a.order) {
        const an = a.anchors[i]!;
        if (an.mag > limit) break; // order 按星等升序
        if (!an.name) continue;
        const x = h[3 * i]!;
        const y = h[3 * i + 1]!;
        const z = h[3 * i + 2]!;
        if (x * c[0] + y * c[1] + z * c[2] < cosR) continue;
        const text = an.name.zh ?? an.name.iau ?? (fov < 45 ? an.name.bayer : undefined);
        if (!text) continue;
        cands.push({
          id: `s${an.hip}`,
          text,
          dir: [x, y, z],
          priority: an.mag,
          size: an.mag < 1.5 ? 13 : 12,
          cls: an.name.zh || an.name.iau ? 'star' : 'bayer',
          alt: a.alts[i]!,
        });
      }
    }
    if (this.showBodies && this.showLabels) {
      // 太阳、月亮与行星：圆面（或光晕）明亮到可见时才标名
      const exposure = this.renderer.exposureFor(this.skyLuminance);
      const scalePx = (this.camera.getNdcScale() * this.heightCss) / 2;
      for (const b of this.bodies) {
        const info = BODIES.find((x) => x.id === b.id);
        if (!info) continue;
        const lum =
          surfaceLuminance(b.magnitude, b.angularRadius) *
          Math.min(1, Math.PI * (b.angularRadius * 206264.8) ** 2);
        if (lum * exposure < 0.25) continue;
        const v = this.refracted(b.dirHor);
        const discPx = Math.max(b.angularRadius * scalePx, 3);
        cands.push({
          id: `b:${b.id}`,
          text: info.nameZh,
          dir: v,
          priority: b.magnitude,
          size: 13,
          cls: 'body',
          dx: discPx + 5,
          dy: -discPx - 4,
          alt: (b.altDeg * Math.PI) / 180,
        });
      }
    }
    if (this.showCardinals) {
      const names = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
      for (const cd of cardinalDirs({
        site: this.site,
        center: basis.center,
        radius: Math.PI,
        fovDeg: fov,
        refracted: this.atmosphereOn,
      })) {
        cands.push({
          id: `c${cd.azDeg}`,
          text: names[cd.azDeg / 45]!,
          dir: cd.dir,
          priority: -1,
          size: 14,
          cls: 'cardinal',
          dx: -estimateHalf(names[cd.azDeg / 45]!),
          dy: -8,
        });
      }
    }
    layoutLabels(
      cands,
      basis,
      scale,
      {
        widthPx: this.widthCss,
        heightPx: this.heightCss,
        maxLabels: 220,
        horizonRad: this.showGround ? this.horizonRad : -Math.PI / 2,
      },
      this.placedLabels,
    );
    this.onLabels(this.placedLabels);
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
    this.gridBatch = new LineBatch(w, h);
    this.overBatch = new LineBatch(w, h, 1024);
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

  /** 在屏幕坐标处点选：先试太阳/月亮/行星的圆面，再找最近的恒星。 */
  pick(clientX: number, clientY: number): PickedStar | PickedBody | null {
    const dir = this.dirAt(clientX, clientY);
    const fov = this.camera.getFovDeg();
    const radius = angularRadius(fov, (12 / Math.max(1, this.heightCss)) * 2);
    const body = this.showBodies ? this.pickBody(dir, fov) : null;
    if (body) {
      this.onPick?.(body);
      return body;
    }
    const limit = this.magLimit;
    let picked: PickedStar | null = null;
    if (fov < EXACT_FOV_DEG && this.exact.count > 0) {
      const i = this.exact.nearest(dir, radius);
      if (i >= 0) {
        const h = this.exact.dirOf(i);
        picked = {
          kind: 'star',
          record: recordOf(this.exact.refs[i]!),
          ref: this.exact.refs[i]!,
          dir: h,
          separation: angleBetween(h, dir),
          alt: this.exact.alts[i]!,
          az: anp(Math.atan2(h[2], h[0])),
        };
      }
    } else {
      picked = pickStar(
        dir,
        radius,
        this.candidates,
        limit,
        this.site,
        this.rvByHip,
        this.atmosphereOn ? (d) => refractedDirection(d, this.atmosphere) : null,
      );
    }
    this.onPick?.(picked);
    return picked;
  }

  /** 方向 dir 附近（角距 radius 内或落在圆面上）的天体。 */
  pickBody(dir: Vec3, fovDeg: number): PickedBody | null {
    let best: PickedBody | null = null;
    let bestSep = Infinity;
    for (const b of this.bodies) {
      const v = this.refracted(b.dirHor);
      const sep = angleBetween(v, dir);
      // 命中范围：圆面本身，或 12 像素（取大者）
      const reach = Math.max(
        b.angularRadius,
        angularRadius(fovDeg, (12 / this.renderer.height) * 2),
      );
      if (sep > reach) continue;
      if (sep < bestSep) {
        bestSep = sep;
        const info = BODIES.find((x) => x.id === b.id);
        best = {
          kind: 'body',
          id: b.id as BodyId,
          nameZh: info?.nameZh ?? b.id,
          nameEn: info?.nameEn ?? b.id,
          magnitude: b.magnitude,
          angularRadiusDeg: (b.angularRadius * 180) / Math.PI,
          illuminatedFraction: b.illuminatedFraction,
          phaseAngleDeg: b.phaseAngleDeg,
          distAu: b.distAu,
          raDeg: b.raDeg,
          decDeg: b.decDeg,
          altDeg: b.altDeg,
          azDeg: b.azDeg,
        };
      }
    }
    return best;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.abort.abort();
    this.resizeObserver?.disconnect();
    this.renderer.dispose();
  }
}

/** 默认巡天图像：CDS 的 DSS 彩色 HiPS（在线加载；地址、来源与许可证只在 data/sources.ts 维护一份）。 */
export const DEFAULT_HIPS_URL: string =
  DATA_SOURCES.find((s) => s.id === 'hips-dss2')?.url ??
  'https://alasky.cds.unistra.fr/DSS/DSSColor/';
/** 当前巡天图像的来源条目（界面的来源与许可面板用）。 */
export const DEFAULT_HIPS_SOURCE = DATA_SOURCES.find((s) => s.id === 'hips-dss2') ?? null;

/** 太阳光晕振幅相对天光亮度的倍数。 */
const SUN_HALO_GAIN = 6;
/** 眼睛适应的时间常数（秒）。 */
const ADAPTATION_SECONDS = 0.4;

/** 方位标签居中放置：估算文字宽度的一半，作为负的水平偏移。 */
function estimateHalf(text: string): number {
  return estimateTextWidth(text, 14) / 2;
}
