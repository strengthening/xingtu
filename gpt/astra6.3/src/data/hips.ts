import { clamp, type Vec, type Projection } from '../astro/geometry'
import { icrs, type Frame } from '../astro/sky'

// Continuous HEALPix face coordinates; NEST interleaves x (even) and y (odd).
export function healpix([x, y, z]: Vec, order: number) {
  const t = ((((Math.atan2(y, x) * 2) / Math.PI) % 4) + 4) % 4
  let face: number, u: number, v: number
  if (Math.abs(z) <= 2 / 3) {
    const a = t + 0.5 - z * 0.75,
      b = t + 0.5 + z * 0.75
    const i = Math.floor(a),
      j = Math.floor(b)
    face = i === j ? (i % 4) + 4 : i < j ? i % 4 : (j % 4) + 8
    u = b - j
    v = 1 - (a - i)
  } else {
    const q = Math.floor(t),
      h = Math.sqrt(3 * (1 - Math.abs(z)))
    const a = (t - q) * h,
      b = (q + 1 - t) * h
    face = q + (z < 0 ? 8 : 0)
    u = z > 0 ? 1 - b : a
    v = z > 0 ? 1 - a : b
  }
  const n = 2 ** order
  const ix = Math.min(n - 1, Math.floor(u * n)),
    iy = Math.min(n - 1, Math.floor(v * n))
  let id = face
  for (let i = order - 1; i >= 0; i--) id = id * 4 + ((ix >> i) & 1) + 2 * ((iy >> i) & 1)
  return { id, u: v * n - iy, v: u * n - ix }
}
export const base = 'https://alasky.cds.unistra.fr/2MASS/Color'
export const tileUrl = (order: number, id: number) =>
  order
    ? base + '/Norder' + order + '/Dir' + Math.floor(id / 10000) * 10000 + '/Npix' + id + '.jpg'
    : '/sky/Npix' + id + '.jpg'
export class Survey {
  private ready = new Map<string, number>()
  private loading = new Map<string, AbortController>()
  private failed = new Map<string, number>()
  private queue: string[] = []
  private slots = Array<string>(44).fill('')
  private texture: WebGLTexture
  private timer = 0
  private current = ''
  order = 0
  lookup = new Int32Array(256)
  constructor(
    private gl: WebGL2RenderingContext,
    private refresh: () => void,
  ) {
    const g = gl
    this.texture = g.createTexture()!
    g.bindTexture(g.TEXTURE_2D_ARRAY, this.texture)
    g.texStorage3D(g.TEXTURE_2D_ARRAY, 1, g.RGBA8, 512, 512, this.slots.length)
    g.texParameteri(g.TEXTURE_2D_ARRAY, g.TEXTURE_MIN_FILTER, g.LINEAR)
    g.texParameteri(g.TEXTURE_2D_ARRAY, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE)
    g.texParameteri(g.TEXTURE_2D_ARRAY, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE)
    this.pump()
  }
  private pump() {
    const required = Array.from({ length: 12 }, (_, i) => '0/' + i).concat(this.queue)
    for (const key of required) {
      if (this.loading.size >= 5) return
      if (this.loading.has(key) || this.ready.has(key) || (this.failed.get(key) ?? 0) > Date.now())
        continue
      const [order, id] = key.split('/').map(Number)
      const ctl = new AbortController()
      this.loading.set(key, ctl)
      const timeout = setTimeout(() => ctl.abort(), 15000)
      fetch(tileUrl(order, id), { signal: ctl.signal })
        .then(async (r) => {
          if (!r.ok) throw Error('HiPS ' + r.status)
          const b = await createImageBitmap(await r.blob())
          const g = this.gl
          const slot = order
            ? this.slots.findIndex((s, i) => i >= 12 && !this.queue.includes(s))
            : id
          if (slot >= 0 && (!order || this.queue.includes(key))) {
            g.bindTexture(g.TEXTURE_2D_ARRAY, this.texture)
            g.texSubImage3D(
              g.TEXTURE_2D_ARRAY,
              0,
              0,
              0,
              slot,
              512,
              512,
              1,
              g.RGBA,
              g.UNSIGNED_BYTE,
              b,
            )
            this.ready.delete(this.slots[slot])
            this.slots[slot] = key
            this.ready.set(key, slot)
          }
          b.close()
        })
        .catch(() => this.failed.set(key, Date.now() + 60000))
        .finally(() => {
          clearTimeout(timeout)
          this.loading.delete(key)
          this.pump()
          this.refresh()
        })
    }
  }
  update(p: Projection, f: Frame, enabled: boolean) {
    const order = enabled ? clamp(Math.round(Math.log2(p.s / 1000)), 0, 9) : 0
    const visible = new Set<string>()
    if (order) {
      const nx = Math.ceil(p.w / 96),
        ny = Math.ceil(p.h / 96)
      const add = (x: number, y: number) =>
        visible.add(order + '/' + healpix(icrs(p.ray(x, y), f), order).id)
      add(p.w / 2, p.h / 2)
      for (let i = 0; i <= nx; i++)
        for (let j = 0; j <= ny; j++) add((p.w * i) / nx, (p.h * j) / ny)
    }
    const keys = [...visible].slice(0, 32)
    const hash = keys.join()
    if (this.current !== hash) {
      this.current = hash
      clearTimeout(this.timer)
      this.timer = window.setTimeout(() => {
        this.queue = keys
        for (const [k, c] of this.loading) if (!k.startsWith('0/') && !keys.includes(k)) c.abort()
        this.pump()
      }, 160)
    }
    this.order = order
    this.lookup.fill(-1)
    for (const key of keys) {
      const layer = this.ready.get(key)
      if (layer === undefined) continue
      const id = Number(key.split('/')[1])
      let j = id % 128
      while (this.lookup[2 * j] >= 0) j = (j + 1) % 128
      this.lookup[j * 2] = id
      this.lookup[j * 2 + 1] = layer
    }
  }
}
