import { DEG, dot, sphere, type Vec } from '../astro/geometry'
import type { Star } from '../astro/sky'
export const STRIDE = 14
export type Named = Star & { name: string; alias: string }
export type Group = { name: string; alias: string; lines: (number | string)[][] }
export type Culture = 'modern' | 'chinese'
export type Tile = { id: number; min: number; center: Vec; radius: number; count: number }
interface Manifest {
  tiles: [number, number, number, number, number][]
  counts: number[]
  stride: number
}

async function resource(file: string, signal?: AbortSignal) {
  const r = await fetch('/sky/' + file, { signal })
  if (!r.ok) throw Error('无法读取 ' + file)
  return r
}
const floats = async (file: string, signal?: AbortSignal) =>
  new Float32Array(await (await resource(file, signal)).arrayBuffer())
export function decode(a: Float32Array, index: number): Star {
  const o = STRIDE * index
  return {
    direction: [a[o] + a[o + 3], a[o + 1] + a[o + 4], a[o + 2] + a[o + 5]],
    motion: [a[o + 6], a[o + 7], a[o + 8]],
    parallax: a[o + 9],
    mag: a[o + 10],
    bv: a[o + 11],
    hip: a[o + 12],
    id: a[o + 13],
  }
}
export async function openCatalog() {
  const [manifest, groups, labels, stars, eop, bright]: [
    Manifest,
    Record<Culture, Group[]>,
    string[][],
    Float32Array,
    Float32Array,
    Float32Array,
  ] = await Promise.all([
    resource('index.json').then((r) => r.json()),
    resource('cultures.json').then((r) => r.json()),
    resource('names.json').then((r) => r.json()),
    floats('named.bin'),
    floats('eop.bin'),
    floats('0.bin'),
  ])
  if (
    manifest.stride !== STRIDE * 4 ||
    labels.length * STRIDE !== stars.length ||
    bright.length !== manifest.counts[0] * STRIDE
  )
    throw Error('星表格式不符，请重新运行 pnpm data:build')
  const named = labels
    .map(([name, alias], i) => ({ ...decode(stars, i), name, alias }))
    .sort((a, b) => a.mag - b.mag)
  const byHip = new Map(named.filter((s) => s.hip).map((s) => [s.hip, s]))
  const byId = new Map(named.map((s) => [s.id, s]))
  const tiles = manifest.tiles.map(([level, ra, dec, radius, count], id) => ({
    id,
    min: [-2, 6.5, 8.5, 10.5][level],
    center: sphere(ra, dec),
    radius: DEG * radius,
    count,
  }))
  let index: Uint32Array | undefined
  async function lookup(hip: number) {
    if (byHip.has(hip)) return byHip.get(hip)
    index ??= new Uint32Array(await (await resource('hip.bin')).arrayBuffer())
    const p = index[hip]
    if (!p) return
    const star = decode(await floats((p >>> 16) + '.bin'), (p & 65535) - 1)
    return { ...star, name: '', alias: '' }
  }
  return {
    tiles,
    bright,
    named,
    byHip,
    byId,
    lookup,
    groups,
    eop,
    total: manifest.counts.reduce((a, b) => a + b, 0),
  }
}
export type Catalog = Awaited<ReturnType<typeof openCatalog>>
export function visibleCount(a: Float32Array, mag: number) {
  let lo = 0,
    hi = a.length / STRIDE
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (a[mid * STRIDE + 10] <= mag) lo = mid + 1
    else hi = mid
  }
  return lo
}

// Unrequested buffers are retained up to the LRU budget. Never walk all catalog rows.
export class Stream<T> {
  cache = new Map<number, { data: Float32Array; handle: T; used: number }>()
  pending = new Map<number, AbortController>()
  retry = new Map<number, number>()
  tick = 0
  constructor(
    public tiles: Tile[],
    private upload: (a: Float32Array) => T,
    private release: (handle: T) => void,
    private invalidate: () => void,
  ) {}
  select(center: Vec, radius: number, limit: number) {
    const tick = ++this.tick
    const desired = this.tiles.filter(
      (t) =>
        t.min < limit &&
        dot(center, t.center) >= Math.cos(Math.min(Math.PI, radius + t.radius + 0.01)),
    )
    const wanted = new Set(desired.map((t) => t.id))
    for (const [id, c] of this.pending) if (!wanted.has(id)) c.abort()
    desired.sort((a, b) => a.min - b.min || dot(center, b.center) - dot(center, a.center))
    const result = []
    for (const tile of desired) {
      const { id } = tile,
        item = this.cache.get(id)
      if (item) {
        item.used = tick
        const n = visibleCount(item.data, limit)
        if (n) result.push({ ...item, n })
      } else if (
        !this.pending.has(id) &&
        this.pending.size < 6 &&
        (this.retry.get(id) ?? 0) < Date.now()
      ) {
        const ctl = new AbortController()
        this.pending.set(id, ctl)
        floats(id + '.bin', ctl.signal)
          .then((data) => {
            if (data.length !== tile.count * STRIDE) throw Error('损坏的星表分块 ' + id)
            this.cache.set(id, { data, handle: this.upload(data), used: this.tick })
          })
          .catch((err) => {
            if (!ctl.signal.aborted) {
              this.retry.set(id, Date.now() + 10000)
              console.warn(err)
            }
          })
          .finally(() => {
            this.pending.delete(id)
            this.invalidate()
          })
      }
    }
    if (this.cache.size > 100) {
      const sorted = [...this.cache.entries()].sort((a, b) => a[1].used - b[1].used)
      for (const [id, item] of sorted) {
        if (item.used === tick || this.cache.size <= 100) break
        this.release(item.handle)
        this.cache.delete(id)
      }
    }
    return result
  }
}
