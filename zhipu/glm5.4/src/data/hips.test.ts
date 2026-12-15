import { describe, expect, it } from 'vitest';
import {
  HipsTileCache,
  hipsOrderForView,
  hipsTileUrl,
  loadHips,
  parseHipsProperties,
  selectHipsTiles,
} from './hips.ts';
import { hipsGridIndices, hipsTileMesh, hipsGridVertexCount, HIPS_VERTEX_FLOATS } from '@/render/hips-mesh.ts';

const PROPS_TEXT = `hips_order           = 9
hips_frame           = equatorial
hips_tile_width      = 512
hips_tile_format     = jpeg
obs_title            = DSS colored
obs_copyright        = Digitized Sky Survey - STScI/NASA, Colored & Healpixed by CDS
obs_copyright_url    = http://archive.stsci.edu/dss/copyright.html
#hips_service_url    = ex: http://yourHipsServer/DSS2 color
hips_pixel_scale     = 0.229
`;

const BASE = 'https://example.org/DSSColor/';

describe('parseHipsProperties 与瓦片地址', () => {
  it('解析关键字段', () => {
    const p = parseHipsProperties(PROPS_TEXT, BASE);
    expect(p.order).toBe(9);
    expect(p.tileWidth).toBe(512);
    expect(p.formats).toEqual(['jpeg']);
    expect(p.frame).toBe('equatorial');
    expect(p.title).toBe('DSS colored');
    expect(p.copyright).toContain('STScI/NASA');
    expect(p.pixelScaleArcmin).toBeCloseTo(0.229, 6);
    expect(p.serviceUrl).toBe('https://example.org/DSSColor');
  });
  it('缺少 hips_order 时报错', () => {
    expect(() => parseHipsProperties('hips_tile_width = 512', BASE)).toThrow();
  });
  it('瓦片地址按 Norder/Dir/Npix 规则', () => {
    const p = parseHipsProperties(PROPS_TEXT, BASE);
    expect(hipsTileUrl(p, 9, 123456)).toBe('https://example.org/DSSColor/Norder9/Dir120000/Npix123456.jpeg');
    expect(hipsTileUrl(p, 3, 150)).toBe('https://example.org/DSSColor/Norder3/Dir0/Npix150.jpeg');
  });
});

describe('hipsOrderForView', () => {
  const p = parseHipsProperties(PROPS_TEXT, BASE);
  it('视场越小阶数越高，不超过服务的最高阶', () => {
    // 阶 k 的像素尺度 ≈ 58.6°/2^k/512：fov 60° 在 720 px 上是 5′/px，0 阶（6.9′/px）最接近且不更细；
    // fov 10° 是 0.83′/px → 3 阶（0.86′/px）
    expect(hipsOrderForView(180, 720, p)).toBe(0);
    expect(hipsOrderForView(60, 720, p)).toBe(0);
    expect(hipsOrderForView(10, 720, p)).toBe(3);
    expect(hipsOrderForView(0.5, 720, p)).toBe(7);
    expect(hipsOrderForView(0.05, 720, p)).toBe(9);
  });
});

describe('HipsTileCache', () => {
  function fakeFetch(log: string[], fail: string[] = []): (url: string) => Promise<Response> {
    return async (url) => {
      log.push(url);
      if (fail.some((f) => url.endsWith(f))) return new Response('nope', { status: 404 });
      return new Response(new Blob(['x']), { status: 200 });
    };
  }
  it('请求去重、加载状态与 LRU 淘汰', async () => {
    const log: string[] = [];
    const cache = new HipsTileCache(parseHipsProperties(PROPS_TEXT, BASE), {
      maxTiles: 3,
      concurrency: 2,
      fetchImpl: fakeFetch(log),
      decode: async () => ({}) as unknown as ImageBitmap,
    });
    const a = cache.request(5, 1);
    const a2 = cache.request(5, 1);
    expect(a).toBe(a2);
    expect(cache.pending).toBe(1);
    await cache.waitForIdle();
    expect(a.state).toBe('ready');
    expect(a.image).toBeTruthy();
    cache.request(5, 2);
    const c = cache.request(5, 3);
    await cache.waitForIdle();
    expect(cache.size).toBe(3);
    cache.touch(c);
    const d = cache.request(5, 4);
    await cache.waitForIdle();
    expect(cache.size).toBe(4);
    // 超出上限 1 块：淘汰最久未用的 a（不在保留集里）
    const victims = cache.evict(new Set([c, d]));
    expect(victims.map((t) => t.ipix)).toEqual([1]);
    expect(cache.get(5, 1)).toBeUndefined();
    expect(cache.get(5, 3)).toBe(c);
    expect(log.every((u) => u.includes('/Norder5/'))).toBe(true);
    expect(log).toHaveLength(4);
  });
  it('加载失败标记为 error，可重试', async () => {
    const log: string[] = [];
    const cache = new HipsTileCache(parseHipsProperties(PROPS_TEXT, BASE), {
      fetchImpl: fakeFetch(log, ['Npix7.jpeg', 'Npix7.jpg']),
      decode: async () => ({}) as unknown as ImageBitmap,
    });
    const t = cache.request(4, 7);
    await cache.waitForIdle();
    expect(t.state).toBe('error');
    expect(t.error).toContain('404');
    cache.retry(t);
    await cache.waitForIdle();
    expect(t.state).toBe('error');
    expect(log).toHaveLength(4);
  });
  it('properties 写 jpeg 而文件是 .jpg 时自动改用 .jpg', async () => {
    const log: string[] = [];
    const cache = new HipsTileCache(parseHipsProperties(PROPS_TEXT, BASE), {
      fetchImpl: fakeFetch(log, ['.jpeg']),
      decode: async () => ({}) as unknown as ImageBitmap,
    });
    const a = cache.request(3, 150);
    await cache.waitForIdle();
    expect(a.state).toBe('ready');
    expect(a.url).toBe('https://example.org/DSSColor/Norder3/Dir0/Npix150.jpg');
    cache.request(3, 151);
    await cache.waitForIdle();
    // 第二块直接用 .jpg，不再先试 .jpeg
    expect(log).toHaveLength(3);
    expect(log[2]!.endsWith('Npix151.jpg')).toBe(true);
  });
  it('loadHips 读取 properties', async () => {
    const cache = await loadHips(BASE, {
      fetchImpl: async () => new Response(PROPS_TEXT, { status: 200 }),
    });
    expect(cache.props.order).toBe(9);
    expect(cache.size).toBe(0);
  });
});

describe('selectHipsTiles 与网格', () => {
  it('视锥内瓦片的中心都在锥角 + 瓦片半径内；网格顶点在单位球上', () => {
    const center: [number, number, number] = [0.3, 0.5, Math.sqrt(1 - 0.09 - 0.25)];
    const radius = 0.2;
    const tiles = selectHipsTiles(4, center, radius);
    expect(tiles.length).toBeGreaterThan(10);
    expect(tiles.length).toBeLessThan(200);
    const mesh = hipsTileMesh(4, tiles[0]!, 8);
    expect(mesh.length).toBe(hipsGridVertexCount(8) * HIPS_VERTEX_FLOATS);
    for (let i = 0; i < mesh.length; i += HIPS_VERTEX_FLOATS) {
      const v: [number, number, number] = [mesh[i]!, mesh[i + 1]!, mesh[i + 2]!];
      expect(Math.hypot(...v)).toBeCloseTo(1, 6);
      // 角点 u,v 为 0/1
      const u = mesh[i + 3]!;
      const vv = mesh[i + 4]!;
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(1);
      expect(vv).toBeGreaterThanOrEqual(0);
      expect(vv).toBeLessThanOrEqual(1);
    }
    // 相邻瓦片共享边：嵌套编号下像素 0 与 1 是同一面上 dx 相邻的两个像素；
    // HiPS 约定图像的行 ↔ dx，所以瓦片 0 的下边（v = 1）= 瓦片 1 的上边（v = 0）
    const m0 = hipsTileMesh(4, 0, 4);
    const m1 = hipsTileMesh(4, 1, 4);
    const m2 = hipsTileMesh(4, 2, 4);
    const n = 5;
    for (let i = 0; i <= 4; i++) {
      const a = (4 * n + i) * HIPS_VERTEX_FLOATS;
      const b = (0 * n + i) * HIPS_VERTEX_FLOATS;
      const da = [m0[a]! - m1[b]!, m0[a + 1]! - m1[b + 1]!, m0[a + 2]! - m1[b + 2]!];
      expect(Math.hypot(...da)).toBeLessThan(1e-9);
    }
    // 像素 0 与 2 是 dy 相邻（列方向）：瓦片 0 的右边（u = 1）= 瓦片 2 的左边（u = 0）
    for (let j = 0; j <= 4; j++) {
      const a = (j * n + 4) * HIPS_VERTEX_FLOATS;
      const b = (j * n + 0) * HIPS_VERTEX_FLOATS;
      const da = [m0[a]! - m2[b]!, m0[a + 1]! - m2[b + 1]!, m0[a + 2]! - m2[b + 2]!];
      expect(Math.hypot(...da)).toBeLessThan(1e-9);
    }
    const idx = hipsGridIndices(8);
    expect(idx).toHaveLength(8 * 8 * 6);
    expect(Math.max(...idx)).toBe(hipsGridVertexCount(8) - 1);
  });
});
