// HiPS（Hierarchical Progressive Survey）客户端：读取 properties、拼瓦片地址、按阶数与视锥选瓦片，
// 带并发限制与 LRU 的瓦片缓存。不依赖 WebGL（解码器可注入，便于测试）。
// 运行时在线加载，来源与许可证见 sources.ts 的 hips-dss2 / hips-ps1 条目。

import { npixOf, pixToVec, queryCone } from '@/astro/healpix.ts';
import type { Vec3 } from '@/astro/vector.ts';

export type FetchLike = (url: string) => Promise<Response>;
export type HipsImage = ImageBitmap | HTMLImageElement;
export type ImageDecoder = (blob: Blob) => Promise<HipsImage>;

export interface HipsProperties {
  serviceUrl: string;
  order: number;
  tileWidth: number;
  formats: string[];
  frame: string;
  title: string;
  copyright: string;
  copyrightUrl: string;
  /** 像素尺度（角分/像素），可选 */
  pixelScaleArcmin?: number;
}

/** 解析 HiPS properties 文本（key = value 每行一条）。 */
export function parseHipsProperties(text: string, serviceUrl: string): HipsProperties {
  const kv = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(\S+)\s*=\s*(.*)$/.exec(line);
    if (m) kv.set(m[1]!, m[2]!.trim());
  }
  const order = Number(kv.get('hips_order'));
  if (!Number.isFinite(order) || order < 0) throw new Error('HiPS properties 缺少 hips_order');
  const formats = (kv.get('hips_tile_format') ?? 'jpeg')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return {
    serviceUrl: serviceUrl.replace(/\/$/, ''),
    order,
    tileWidth: Number(kv.get('hips_tile_width') ?? 512),
    formats: formats.length ? formats : ['jpeg'],
    frame: kv.get('hips_frame') ?? 'equatorial',
    title: kv.get('obs_title') ?? kv.get('obs_collection') ?? 'HiPS',
    copyright: kv.get('obs_copyright') ?? '',
    copyrightUrl: kv.get('obs_copyright_url') ?? '',
    pixelScaleArcmin: kv.has('hips_pixel_scale') ? Number(kv.get('hips_pixel_scale')) : undefined,
  };
}

/** 瓦片地址：Norder{N}/Dir{D}/Npix{P}.{ext}，D = ⌊P/10000⌋·10000。 */
export function hipsTileUrl(props: HipsProperties, order: number, ipix: number, format = props.formats[0] ?? 'jpeg'): string {
  const dir = Math.floor(ipix / 10000) * 10000;
  return `${props.serviceUrl}/Norder${order}/Dir${dir}/Npix${ipix}.${format}`;
}

/** 阶 k 的瓦片边长（弧度）：每瓦片立体角 4π/(12·4^k) 的平方根，约 58.6°/2^k。 */
export function hipsTileSize(order: number): number {
  return Math.sqrt((4 * Math.PI) / npixOf(order));
}

/**
 * 视场角对应的瓦片阶数：取像素尺度（瓦片边长 / 瓦片像素数）不小于屏幕像素尺度的最高阶数
 * （图像像素至少有一个屏幕像素大，不浪费流量；再高也不会更清晰）。
 */
export function hipsOrderForView(fovDeg: number, heightPx: number, props: HipsProperties): number {
  const screenScale = ((fovDeg * Math.PI) / 180) / Math.max(1, heightPx);
  for (let order = props.order; order >= 0; order--) {
    if (hipsTileSize(order) / props.tileWidth >= screenScale) return order;
  }
  return 0;
}

export type HipsTileState = 'loading' | 'ready' | 'error';

export interface HipsTile {
  order: number;
  ipix: number;
  url: string;
  state: HipsTileState;
  image: HipsImage | null;
  error: string | null;
  /** 最近一次被绘制/访问的单调计数（LRU） */
  lastUse: number;
}

export interface HipsCacheOptions {
  maxTiles?: number;
  concurrency?: number;
  fetchImpl?: FetchLike;
  decode?: ImageDecoder;
  format?: string;
}

export const hipsTileKey = (order: number, ipix: number): string => `${order}/${ipix}`;

/** 一种格式名对应的候选文件扩展名。 */
export function extensionsFor(format: string): string[] {
  const f = format.toLowerCase();
  if (f === 'jpeg' || f === 'jpg') return ['jpeg', 'jpg'];
  return [f];
}

/** 瓦片缓存：请求去重、并发限制、LRU 淘汰。 */
export class HipsTileCache {
  readonly props: HipsProperties;
  private readonly tiles = new Map<string, HipsTile>();
  private readonly maxTiles: number;
  private readonly concurrency: number;
  private readonly fetchImpl: FetchLike | undefined;
  private readonly decode: ImageDecoder | undefined;
  private readonly format: string;
  private queue: HipsTile[] = [];
  private active = 0;
  private clock = 0;
  /** 依次尝试的文件扩展名（成功的排到最前） */
  private extensions: string[];

  constructor(props: HipsProperties, opts: HipsCacheOptions = {}) {
    this.props = props;
    this.maxTiles = opts.maxTiles ?? 200;
    this.concurrency = opts.concurrency ?? 8;
    this.fetchImpl = opts.fetchImpl;
    this.decode = opts.decode;
    this.format = opts.format ?? props.formats[0] ?? 'jpeg';
    this.extensions = extensionsFor(this.format);
  }

  get(order: number, ipix: number): HipsTile | undefined {
    return this.tiles.get(hipsTileKey(order, ipix));
  }

  /** 正在加载的瓦片数 */
  get pending(): number {
    return this.active + this.queue.length;
  }

  get size(): number {
    return this.tiles.size;
  }

  /** 缓存中的全部瓦片（丢弃服务前释放 GPU 资源用）。 */
  allTiles(): HipsTile[] {
    return [...this.tiles.values()];
  }

  /** 取瓦片；不在缓存里就创建并开始加载（已存在则原样返回）。 */
  request(order: number, ipix: number): HipsTile {
    const key = hipsTileKey(order, ipix);
    let t = this.tiles.get(key);
    if (!t) {
      t = {
        order,
        ipix,
        url: hipsTileUrl(this.props, order, ipix, this.format),
        state: 'loading',
        image: null,
        error: null,
        lastUse: 0,
      };
      this.tiles.set(key, t);
      this.queue.push(t);
      this.pump();
    }
    this.touch(t);
    return t;
  }

  touch(tile: HipsTile | Iterable<HipsTile>): void {
    if (Symbol.iterator in tile) {
      for (const t of tile) t.lastUse = ++this.clock;
    } else {
      tile.lastUse = ++this.clock;
    }
  }

  /** 出错的瓦片允许重试。 */
  retry(tile: HipsTile): void {
    if (tile.state !== 'error') return;
    tile.state = 'loading';
    tile.error = null;
    this.queue.push(tile);
    this.pump();
  }

  /** 全部加载完成（测试用）。 */
  async waitForIdle(): Promise<void> {
    while (this.pending > 0) await new Promise((r) => setTimeout(r, 10));
  }

  private pump(): void {
    while (this.active < this.concurrency && this.queue.length > 0) {
      const t = this.queue.shift()!;
      this.active++;
      void this.loadTile(t)
        .catch((e: unknown) => {
          t.state = 'error';
          t.error = e instanceof Error ? e.message : String(e);
        })
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  /**
   * 下载并解码。文件扩展名以 properties 的格式名为准，但有的服务写 jpeg 而文件是 .jpg：
   * 首选扩展名 404 时按候选列表依次尝试，并把成功的扩展名记下来供后续瓦片直接使用。
   */
  private async loadTile(t: HipsTile): Promise<void> {
    const fetchImpl = this.fetchImpl ?? fetch;
    let lastError: unknown = null;
    for (const ext of this.extensions) {
      const url = t.url.replace(/\.[a-zA-Z0-9]+$/, `.${ext}`);
      const res = await fetchImpl(url);
      if (res.ok) {
        const blob = await res.blob();
        t.image = await (this.decode ?? defaultDecode)(blob);
        t.url = url;
        t.state = 'ready';
        if (ext !== this.extensions[0]) this.extensions = [ext, ...this.extensions.filter((e) => e !== ext)];
        return;
      }
      lastError = new Error(`HTTP ${res.status}`);
      if (res.status !== 404) break;
    }
    throw lastError;
  }

  /**
   * 淘汰：缓存超过上限时，按最近最少使用淘汰不在 keep 集合里的瓦片。返回被淘汰的瓦片
   * （调用方据此释放 GPU 资源）。
   */
  evict(keep: ReadonlySet<HipsTile>, excess = this.tiles.size - this.maxTiles): HipsTile[] {
    if (excess <= 0) return [];
    const victims = [...this.tiles.values()]
      .filter((t) => !keep.has(t) && t.state !== 'loading')
      .sort((a, b) => a.lastUse - b.lastUse)
      .slice(0, excess);
    for (const t of victims) this.tiles.delete(hipsTileKey(t.order, t.ipix));
    return victims;
  }
}

async function defaultDecode(blob: Blob): Promise<HipsImage> {
  if (typeof createImageBitmap === 'function') return createImageBitmap(blob);
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => reject(new Error('图像解码失败'));
    img.src = url;
  });
}

export interface HipsSelection {
  order: number;
  tiles: number[];
}

/** 视锥内的瓦片（目标阶数），按离视心由近到远排序：视场中心先填满。 */
export function selectHipsTiles(order: number, center: Vec3, radius: number): number[] {
  const tiles = queryCone(order, center, radius);
  const d = new Map<number, number>();
  for (const p of tiles) {
    const v = pixToVec(order, p);
    d.set(p, v[0] * center[0] + v[1] * center[1] + v[2] * center[2]);
  }
  return tiles.sort((a, b) => d.get(b)! - d.get(a)!);
}

/** 加载 properties 并建立缓存。 */
export async function loadHips(baseUrl: string, opts: HipsCacheOptions & { propertiesUrl?: string } = {}): Promise<HipsTileCache> {
  const url = opts.propertiesUrl ?? `${baseUrl.replace(/\/$/, '')}/properties`;
  const res = await (opts.fetchImpl ?? fetch)(url);
  if (!res.ok) throw new Error(`加载 HiPS properties 失败：HTTP ${res.status}`);
  const props = parseHipsProperties(await res.text(), baseUrl);
  return new HipsTileCache(props, opts);
}
