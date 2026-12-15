import { describe, expect, it } from 'vitest';
import {
  STAR_BRIGHT_PIXEL,
  STAR_HEADER_SIZE,
  STAR_RECORD_SIZE,
  decodeStarRecord,
  encodeStarHeader,
  encodeStarRecord,
  type StarRecord,
} from './star-format.ts';
import { type StarCatalogManifest, StarTileStore, type FetchLike } from './star-tiles.ts';

const rec = (ra: number, mag: number): StarRecord => ({
  ra,
  dec: 10,
  pmRa: 1,
  pmDec: -2,
  plx: 3,
  mag,
  bv: 0.6,
  flags: 0,
  hip: 0,
  tyc: 0,
});

function tileBytes(ipix: number, order: number, mags: number[]): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(STAR_HEADER_SIZE + mags.length * STAR_RECORD_SIZE);
  const view = new DataView(buf.buffer);
  const cumulative = [8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, Infinity].map(
    (b) => mags.filter((m) => m <= b).length,
  );
  encodeStarHeader(view, { ipix, order, recordSize: STAR_RECORD_SIZE, count: mags.length, cumulative });
  mags.forEach((m, i) => encodeStarRecord(view, STAR_HEADER_SIZE + i * STAR_RECORD_SIZE, rec(i, m)));
  return buf;
}

const manifest: StarCatalogManifest = {
  format: 'xingtu-stars/2',
  generated: 't',
  recordSize: STAR_RECORD_SIZE,
  headerSize: STAR_HEADER_SIZE,
  healpixScheme: 'nest',
  brightLimit: 8,
  magBins: [8.5, null],
  counts: { total: 10, bright: 2, inTiles: 8, tiles: 2, maxStarsInTile: 4, byMag: {} },
  bytes: { bright: 0, tiles: 0, total: 0 },
  levels: [
    {
      order: 2,
      magMin: 8,
      magMax: 9.5,
      counts: { stars: 2, tiles: 2, maxStarsInTile: 1 },
      bytes: 0,
      tiles: [
        { ipix: 1, count: 1, bytes: 0 },
        { ipix: 5, count: 1, bytes: 0 },
      ],
    },
    {
      order: 5,
      magMin: 8,
      magMax: null,
      counts: { stars: 6, tiles: 2, maxStarsInTile: 4 },
      bytes: 0,
      tiles: [
        { ipix: 7, count: 2, bytes: 0 },
        { ipix: 9, count: 4, bytes: 0 },
      ],
    },
  ],
};

/** 可控的假 fetch：记录请求，按需放行。 */
function fakeFetch(files: Record<string, Uint8Array<ArrayBuffer> | 'HTTP404'>, delay = 0): {
  fetch: FetchLike;
  calls: string[];
} {
  const calls: string[] = [];
  const f: FetchLike = async (url: string) => {
    const name = url.replace('stars/', '');
    calls.push(name);
    if (name === 'manifest.json') return new Response(JSON.stringify(manifest), { status: 200 });
    if (name === 'bright.bin') return new Response(tileBytes(STAR_BRIGHT_PIXEL, 0, [1, 5]), { status: 200 });
    const body = files[name];
    if (body === undefined || body === 'HTTP404') return new Response('', { status: 404 });
    if (delay) await new Promise((r) => setTimeout(r, delay));
    return new Response(body, { status: 200 });
  };
  return { fetch: f, calls };
}

const flush = async (n = 20): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('StarTileStore', () => {
  it('加载清单与亮星文件，按需取块并解析文件头', async () => {
    const { fetch, calls } = fakeFetch({
      'tiles/o5/7.bin': tileBytes(7, 5, [8.3, 9.1]),
    });
    const store = new StarTileStore('stars', fetch);
    expect(store.ready).toBe(false);
    await store.load();
    expect(store.ready).toBe(true);
    expect(store.getCatalog().counts.total).toBe(10);
    const bright = store.getBright();
    expect(bright.header.count).toBe(2);
    expect(decodeStarRecord(new DataView(bright.records.buffer, bright.records.byteOffset), 0).mag).toBe(1);

    const fine = store.level(5);
    expect(store.statusOf(fine, 7)).toBe('none');
    expect(store.get(fine, 7)).toBeUndefined();
    store.request(fine, 7);
    expect(store.statusOf(fine, 7)).toBe('loading');
    await flush();
    expect(store.statusOf(fine, 7)).toBe('ready');
    const t = store.get(fine, 7)!;
    expect(t.header.count).toBe(2);
    expect(t.header.cumulative[0]).toBe(1);
    const view = new DataView(t.records.buffer, t.records.byteOffset);
    expect(decodeStarRecord(view, STAR_RECORD_SIZE).mag).toBe(9.1);
    expect(calls.filter((c) => c === 'tiles/o5/7.bin')).toHaveLength(1);
    expect(store.loadedBytes).toBe(52 + 2 * STAR_RECORD_SIZE);
  });

  it('同一块重复请求只发一次；失败的块再请求时重试', async () => {
    let fail = true;
    const calls: string[] = [];
    const f: FetchLike = async (url: string) => {
      const name = url.replace('stars/', '');
      calls.push(name);
      if (name === 'manifest.json') return new Response(JSON.stringify(manifest));
      if (name === 'bright.bin') return new Response(tileBytes(STAR_BRIGHT_PIXEL, 0, [1, 5]));
      if (fail) return new Response('', { status: 500 });
      return new Response(tileBytes(1, 2, [8.4]));
    };
    const store = new StarTileStore('stars', f, 600, 1 << 30, 2, 0);
    await store.load();
    const coarse = store.level(2);
    store.requestMany(coarse, [1, 1, 1]);
    expect(store.pending).toBe(1);
    await flush();
    expect(store.statusOf(coarse, 1)).toBe('error');
    expect(store.get(coarse, 1)).toBeUndefined();
    expect(store.errorCount).toBe(1);
    fail = false;
    store.request(coarse, 1);
    await flush();
    expect(store.statusOf(coarse, 1)).toBe('ready');
    expect(calls.filter((c) => c === 'tiles/o2/1.bin')).toHaveLength(2);
  });

  it('并发受限，队列按请求顺序执行', async () => {
    const { fetch, calls } = fakeFetch(
      {
        'tiles/o5/7.bin': tileBytes(7, 5, [8.3, 9.1]),
        'tiles/o5/9.bin': tileBytes(9, 5, [8.3, 9.1, 9.5, 10]),
        'tiles/o2/1.bin': tileBytes(1, 2, [8.3]),
      },
      5,
    );
    const store = new StarTileStore('stars', fetch, 600, 1 << 30, 2);
    await store.load();
    const fine = store.level(5);
    const coarse = store.level(2);
    store.requestMany(fine, [7, 9]);
    store.request(coarse, 1);
    expect(store.pending).toBe(3);
    const during = calls.filter((c) => c.startsWith('tiles/')).length;
    expect(during).toBe(2); // 并发上限 2
    await flush(50);
    expect(store.pending).toBe(0);
    expect(store.get(fine, 7)).toBeDefined();
    expect(store.get(fine, 9)!.header.count).toBe(4);
    expect(store.get(coarse, 1)).toBeDefined();
    expect(calls.filter((c) => c.startsWith('tiles/'))).toEqual([
      'tiles/o5/7.bin',
      'tiles/o5/9.bin',
      'tiles/o2/1.bin',
    ]);
  });

  it('超出容量时淘汰最久未使用的块，重新请求可再加载', async () => {
    const files: Record<string, Uint8Array<ArrayBuffer>> = {};
    for (const ipix of [1, 5, 8, 13]) files[`tiles/o2/${ipix}.bin`] = tileBytes(ipix, 2, [8.3, 9]);
    const m = {
      ...manifest,
      levels: [
        {
          ...manifest.levels[0]!,
          tiles: [1, 5, 8, 13].map((ipix) => ({ ipix, count: 2, bytes: 0 })),
        },
      ],
    };
    const calls: string[] = [];
    const f: FetchLike = async (url: string) => {
      const name = url.replace('stars/', '');
      calls.push(name);
      if (name === 'manifest.json') return new Response(JSON.stringify(m));
      if (name === 'bright.bin') return new Response(tileBytes(STAR_BRIGHT_PIXEL, 0, [1]));
      return new Response(files[name]!);
    };
    const store = new StarTileStore('stars', f, 3, 1 << 30, 8);
    await store.load();
    const coarse = store.level(2);
    store.requestMany(coarse, [1, 5, 8]);
    await flush();
    expect(store.loadedTiles).toBe(3);
    // 访问 1 和 5，使 8 成为最久未用
    store.get(coarse, 1);
    store.get(coarse, 5);
    store.request(coarse, 13);
    await flush();
    expect(store.loadedTiles).toBe(3);
    expect(store.get(coarse, 8)).toBeUndefined();
    expect(store.statusOf(coarse, 8)).toBe('none');
    for (const ipix of [1, 5, 13]) expect(store.get(coarse, ipix)).toBeDefined();
    expect(store.loadedBytes).toBe(3 * (52 + 2 * STAR_RECORD_SIZE));
    store.request(coarse, 8);
    await flush();
    expect(store.get(coarse, 8)).toBeDefined();
    expect(calls.filter((c) => c === 'tiles/o2/8.bin')).toHaveLength(2);
  });

  it('出错的块在重试间隔内不会重复请求', async () => {
    let calls = 0;
    const f: FetchLike = async (url: string) => {
      const name = url.replace('stars/', '');
      if (name === 'manifest.json') return new Response(JSON.stringify(manifest));
      if (name === 'bright.bin') return new Response(tileBytes(STAR_BRIGHT_PIXEL, 0, [1]));
      calls++;
      return new Response('', { status: 500 });
    };
    const store = new StarTileStore('stars', f, 600, 1 << 30, 2, 1000);
    await store.load();
    const coarse = store.level(2);
    for (let i = 0; i < 10; i++) store.request(coarse, 1);
    await flush();
    expect(calls).toBe(1);
    expect(store.statusOf(coarse, 1)).toBe('error');
  });

  it('文件头与请求不符视为失败', async () => {
    const { fetch } = fakeFetch({ 'tiles/o5/7.bin': tileBytes(8, 5, [8.3]) });
    const store = new StarTileStore('stars', fetch);
    await store.load();
    store.request(store.level(5), 7);
    await flush();
    expect(store.statusOf(store.level(5), 7)).toBe('error');
    expect(store.get(store.level(5), 7)).toBeUndefined();
  });
});
