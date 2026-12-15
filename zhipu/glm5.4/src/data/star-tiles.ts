// 分块星表的按需加载：清单、亮星文件、HEALPix 块的 LRU 缓存与并发队列。
// 只依赖可注入的 fetch，不依赖 WebGL，可在 Node 里测试。

import { STAR_HEADER_SIZE, decodeStarHeader, type StarFileHeader } from './star-format.ts';

export interface StarLevelInfo {
  /** HEALPix 阶 */
  order: number;
  /** 本层收录的星等范围（V）：亮星文件已含 magMin 以下的星 */
  magMin: number;
  magMax: number | null;
  counts: { stars: number; tiles: number; maxStarsInTile: number };
  bytes: number;
  tiles: Array<{ ipix: number; count: number; bytes: number }>;
}

export interface StarCatalogManifest {
  format: string;
  generated: string;
  recordSize: number;
  headerSize: number;
  healpixScheme: string;
  brightLimit: number;
  magBins: Array<number | null>;
  counts: {
    total: number;
    bright: number;
    inTiles: number;
    tiles: number;
    maxStarsInTile: number;
    byMag: Record<string, number>;
  };
  bytes: { bright: number; tiles: number; total: number };
  levels: StarLevelInfo[];
}

export interface StarTile {
  level: StarLevelInfo;
  ipix: number;
  header: StarFileHeader;
  /** 记录区（不含 52 字节文件头） */
  records: Uint8Array;
}

export type TileStatus = 'none' | 'loading' | 'ready' | 'error';

export type FetchLike = (url: string) => Promise<Response>;

const tileKey = (order: number, ipix: number): string => `${order}:${ipix}`;

export class StarTileStore {
  private manifest: StarCatalogManifest | null = null;
  private brightTile: StarTile | null = null;
  private levels = new Map<number, StarLevelInfo>();
  private tiles = new Map<string, StarTile>();
  private statuses = new Map<string, TileStatus>();
  private errorTimes = new Map<string, number>();
  private queue: Array<{ level: StarLevelInfo; ipix: number }> = [];
  private inFlight = 0;
  private bytes = 0;
  private errors = 0;
  private idleWaiters: Array<() => void> = [];

  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly maxTiles: number;
  private readonly maxBytes: number;
  private readonly concurrency: number;
  /** 出错的块在这么长时间内不重试（毫秒），避免每帧重发 */
  private readonly retryDelayMs: number;

  constructor(
    baseUrl: string,
    fetchImpl: FetchLike = (url: string) => fetch(url),
    maxTiles = 3000,
    maxBytes = 128 * 1024 * 1024,
    concurrency = 8,
    retryDelayMs = 2000,
  ) {
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl;
    this.maxTiles = maxTiles;
    this.maxBytes = maxBytes;
    this.concurrency = concurrency;
    this.retryDelayMs = retryDelayMs;
  }

  /** 读取清单与亮星文件。 */
  async load(): Promise<StarCatalogManifest> {
    const manifest = (await (await this.fetchImpl(`${this.baseUrl}/manifest.json`)).json()) as StarCatalogManifest;
    if (manifest.format !== 'xingtu-stars/2') throw new Error(`不支持的星表清单格式 ${manifest.format}`);
    if (manifest.levels.length === 0) throw new Error('星表清单没有块层级');
    for (const level of manifest.levels) this.levels.set(level.order, level);
    this.manifest = manifest;
    const buf = new Uint8Array(await (await this.fetchImpl(`${this.baseUrl}/bright.bin`)).arrayBuffer());
    this.brightTile = {
      level: { ...manifest.levels[0]!, order: 0, tiles: [] },
      ipix: 0xffff,
      header: decodeStarHeader(new DataView(buf.buffer, buf.byteOffset, buf.byteLength)),
      records: buf.subarray(STAR_HEADER_SIZE),
    };
    return manifest;
  }

  get ready(): boolean {
    return this.manifest !== null;
  }

  getCatalog(): StarCatalogManifest {
    if (!this.manifest) throw new Error('星表尚未加载');
    return this.manifest;
  }

  /** 亮星文件（V ≤ brightLimit，启动时整载）。 */
  getBright(): StarTile {
    if (!this.brightTile) throw new Error('星表尚未加载');
    return this.brightTile;
  }

  level(order: number): StarLevelInfo {
    const l = this.levels.get(order);
    if (!l) throw new Error(`星表没有 o${order} 块层级`);
    return l;
  }

  /** 某层某个块的状态。 */
  statusOf(level: StarLevelInfo, ipix: number): TileStatus {
    return this.statuses.get(tileKey(level.order, ipix)) ?? 'none';
  }

  /** 取已加载的块（并刷新 LRU 顺序）；未加载返回 undefined。 */
  get(level: StarLevelInfo, ipix: number): StarTile | undefined {
    const key = tileKey(level.order, ipix);
    const t = this.tiles.get(key);
    if (t) {
      this.tiles.delete(key);
      this.tiles.set(key, t);
    }
    return t;
  }

  /** 请求加载块（已加载、正在加载的自动忽略；出错的块过一段时间后再次请求会重试）。 */
  request(level: StarLevelInfo, ipix: number): void {
    const key = tileKey(level.order, ipix);
    const s = this.statuses.get(key);
    if (s === 'ready' || s === 'loading') return;
    const failedAt = this.errorTimes.get(key);
    if (s === 'error' && failedAt !== undefined && Date.now() - failedAt < this.retryDelayMs) return;
    this.statuses.set(key, 'loading');
    this.queue.push({ level, ipix });
    this.pump();
  }

  requestMany(level: StarLevelInfo, ipixList: readonly number[]): void {
    for (const ipix of ipixList) this.request(level, ipix);
  }

  /** 正在排队的请求数（含下载中）。 */
  get pending(): number {
    return this.queue.length + this.inFlight;
  }

  /** 已加载块占用字节数。 */
  get loadedBytes(): number {
    return this.bytes;
  }

  get loadedTiles(): number {
    return this.tiles.size;
  }

  get errorCount(): number {
    return this.errors;
  }

  /** 所有排队与下载中的请求都结束后 resolve（没有请求时立即 resolve）。 */
  waitForIdle(): Promise<void> {
    if (this.pending === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private pump(): void {
    while (this.inFlight < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.inFlight++;
      void this.fetchTile(job.level, job.ipix).finally(() => {
        this.inFlight--;
        this.pump();
      });
    }
    if (this.pending === 0 && this.idleWaiters.length > 0) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const w of waiters) w();
    }
  }

  private async fetchTile(level: StarLevelInfo, ipix: number): Promise<void> {
    const key = tileKey(level.order, ipix);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/tiles/o${level.order}/${ipix}.bin`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      const header = decodeStarHeader(new DataView(buf.buffer, buf.byteOffset, buf.byteLength));
      if (header.ipix !== ipix || header.order !== level.order) throw new Error('块文件头与请求不符');
      if (buf.length !== STAR_HEADER_SIZE + header.count * header.recordSize) throw new Error('块文件长度不符');
      this.tiles.set(key, { level, ipix, header, records: buf.subarray(STAR_HEADER_SIZE) });
      this.statuses.set(key, 'ready');
      this.bytes += buf.byteLength;
      this.evict();
    } catch {
      this.statuses.set(key, 'error');
      this.errorTimes.set(key, Date.now());
      this.errors++;
    }
  }

  /** 超出容量时淘汰最久未使用的块。 */
  private evict(): void {
    while (this.tiles.size > this.maxTiles || this.bytes > this.maxBytes) {
      const oldest = this.tiles.keys().next().value;
      if (oldest === undefined) break;
      const t = this.tiles.get(oldest)!;
      this.tiles.delete(oldest);
      this.statuses.delete(oldest);
      this.errorTimes.delete(oldest);
      this.bytes -= STAR_HEADER_SIZE + t.records.byteLength;
    }
  }
}
