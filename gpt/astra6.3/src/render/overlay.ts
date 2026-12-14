import {
  apply,
  add,
  scale as multiply,
  unit,
  dot,
  DEG,
  sphere,
  clamp,
  type Vec,
  type Point,
  type Projection,
} from '../astro/geometry'
import { horizontal, type Frame, type Planet } from '../astro/sky'
import type { Catalog, Named, Group } from '../data/catalog'
import type { State } from '../state'

export type Target = Named | Planet | Group
export const display = (obj: Target) =>
  obj.name ||
  ('hip' in obj && obj.hip
    ? 'HIP ' + obj.hip
    : ('alias' in obj && obj.alias) || 'AT ' + ('id' in obj ? obj.id : ''))
export const starName = (s: Named) => s.name || s.alias || display(s)
type Ctx = CanvasRenderingContext2D
interface Label {
  xy: Point
  title: string
  color: string
  font: number
  kind: 'star' | 'body' | 'group' | 'dir' | 'grid'
  offset?: number
  obj?: Target
}
type Box = [number, number, number, number]
type Hit = { box: Box; obj: Target }
function overlaps(a: Box, b: Box) {
  return a[0] < b[2] && a[1] < b[3] && a[2] > b[0] && a[3] > b[1]
}

export function groupPosition(group: Group, catalog: Catalog, f: Frame): Vec | undefined {
  let sum: Vec = [0, 0, 0]
  for (const id of new Set(group.lines.flat())) {
    const s = typeof id === 'number' && catalog.byHip.get(id)
    if (s) sum = add(sum, horizontal(s, f))
  }
  return dot(sum, sum) > 0 ? unit(sum) : undefined
}
export function position(target: Target, catalog: Catalog, f: Frame) {
  if ('lines' in target) return groupPosition(target, catalog, f)
  return 'h' in target ? target.h : horizontal(target, f)
}
export function overlay(
  ctx: Ctx,
  catalog: Catalog,
  p: Projection,
  f: Frame,
  state: State,
  bodies: Planet[],
  active?: Target,
) {
  const hits: Hit[] = [],
    labels: Label[] = [],
    groups: Label[] = [],
    marks: Label[] = []
  const occupied: Box[] = []
  const { w, h } = p
  const narrow = w < 730
  // Leave the persistent controls clear without reading layout during a frame.
  const railHeight = narrow ? 146 : 178,
    railY = h * (narrow ? 0.45 : 0.48)
  occupied.push(
    [0, railY - railHeight, narrow ? 58 : 85, railY + railHeight],
    [w - (narrow ? 56 : 80), h - (narrow ? 282 : 276), w, h - 83],
    [w / 2 - (narrow ? 156 : 270), h - 88, w / 2 + (narrow ? 156 : 270), h],
    [0, 0, w, narrow ? 54 : 72],
    [w - 115, h - 72, w, h],
  )
  ctx.clearRect(0, 0, w, h)
  const allowed = (v: Vec) => !state.ground || v[2] >= 0
  function path(v: Vec, prev?: Point) {
    const a = p.project(v)
    if (prev && Math.hypot(a[0] - prev[0], a[1] - prev[1]) < w + h) ctx.lineTo(...a)
    else ctx.moveTo(...a)
    return a
  }
  function grid(eq: boolean) {
    const color = eq ? '130,161,242' : '78,206,193'
    ctx.lineWidth = 0.8
    ctx.strokeStyle = 'rgba(' + color + ',.32)'
    const step =
      [15, 5, 2, 1, 0.5, 0.25, 0.1, 0.05, 0.025, 0.01, 0.005, 0.002].find(
        (v) => v <= state.fov * 0.24,
      ) ?? 0.002
    const map = (lon: number, lat: number) => {
      const v = sphere(lon, lat)
      return eq ? apply(f.basis, v) : v
    }
    const scaleStep = Math.min(2, Math.max(0.0004, state.fov / 25))
    // Restrict fine grids to a cap around the camera axis.
    const center = p.axes[2]
    const z = eq ? f.basis.reduce((sum, row, i) => sum + row[2] * center[i], 0) : center[2]
    const lat0 = Math.asin(clamp(z, -1, 1)) / DEG
    const lon0 =
      Math.atan2(
        eq ? f.basis.reduce((s, r, i) => s + r[1] * center[i], 0) : center[1],
        eq ? f.basis.reduce((s, r, i) => s + r[0] * center[i], 0) : center[0],
      ) / DEG
    const span = p.radius / DEG + step,
      delta =
        Math.abs(lat0) + span >= 90
          ? 180
          : Math.min(180, span / Math.cos((Math.abs(lat0) + span) * DEG))
    const low = Math.max(-90, lat0 - span),
      high = Math.min(90, lat0 + span)
    ctx.beginPath()
    for (let axis = 0; axis < 2; axis++) {
      const start = axis ? low : lon0 - delta,
        end = axis ? high : lon0 + delta
      const spacing = axis ? step : Math.max(step, Math.ceil((end - start) / 48 / step) * step)
      for (let k = Math.ceil(start / spacing) * spacing; k < end; k += spacing) {
        let prev: Point | undefined,
          marked = false
        const stop = axis ? lon0 + delta : high
        const inc = axis ? Math.min(3, scaleStep / Math.max(0.001, Math.cos(k * DEG))) : scaleStep
        for (let t = axis ? lon0 - delta : low; t <= stop + inc / 2; t += inc) {
          const v = axis ? map(t, k) : map(k, t)
          if (!allowed(v)) {
            prev = undefined
            continue
          }
          prev = path(v, prev)
          if (!marked && p.inside(prev, -36) && (axis ? prev[0] < 75 : prev[1] < 108)) {
            const value = axis ? k : (k + 360) % 360
            marks.push({
              xy: prev,
              title: eq && !axis ? +(value / 15).toFixed(2) + 'ʰ' : +value.toFixed(3) + '°',
              kind: 'grid',
              font: 10,
              color: 'rgb(' + color + ')',
            })
            marked = true
          }
        }
      }
    }
    ctx.stroke()
  }
  if (state.azimuth) grid(false)
  if (state.equator) grid(true)

  if (state.lines && state.fov > 1) {
    ctx.save()
    ctx.lineWidth = 1
    const chinese = state.culture === 'chinese'
    ctx.strokeStyle = chinese ? 'rgba(236,189,119,.46)' : 'rgba(121,167,234,.48)'
    ctx.globalAlpha = clamp((state.fov - 1) / 6, 0, 1)
    const cache = new Map<number, Vec>()
    ctx.beginPath()
    for (const g of catalog.groups[state.culture]) {
      let sum: Vec = [0, 0, 0]
      const seen = new Set<number>()
      for (const line of g.lines) {
        let prev: Vec | undefined
        for (const id of line) {
          const star = typeof id === 'number' ? catalog.byHip.get(id) : null
          if (!star) {
            prev = undefined
            continue
          }
          const v = cache.get(star.hip) ?? horizontal(star, f)
          cache.set(star.hip, v)
          if (!seen.has(star.hip)) {
            seen.add(star.hip)
            sum = add(sum, v)
          }
          if (
            prev &&
            (allowed(prev) || allowed(v)) &&
            dot(v, p.axes[2]) > Math.cos(Math.min(Math.PI, p.radius + 0.8))
          ) {
            const count = Math.max(1, Math.ceil(Math.acos(clamp(dot(prev, v), -1, 1)) / 0.042))
            let xy: Point | undefined
            for (let i = 0; i <= count; i++) {
              const t = i / count
              const q = unit(add(multiply(prev, 1 - t), v, t))
              if (allowed(q)) xy = path(q, xy)
            }
          }
          prev = v
        }
      }
      if (!seen.size || !allowed(sum)) continue
      const xy = p.project(unit(sum))
      if (p.inside(xy, -10))
        groups.push({
          xy,
          title: g.name,
          kind: 'group',
          font: chinese ? 12 : 14,
          color: chinese ? '#ddbb86' : '#9bbce9',
          obj: g,
        })
    }
    ctx.stroke()
    ctx.restore()
  }
  // The horizontal great circle is also the clipping boundary in the shaders.
  ctx.lineWidth = 1
  ctx.strokeStyle = 'rgba(153,221,233,.48)'
  ctx.beginPath()
  let prev: Point | undefined
  const arc = Math.min(180, p.radius / DEG + 1)
  if (Math.abs(state.alt) < arc)
    for (let i = 0; i <= 720; i++) prev = path(sphere(state.az - arc + (i * arc) / 360, 0), prev)
  ctx.stroke()
  const directions = ['北', '东北', '东', '东南', '南', '西南', '西', '西北']
  for (let i = 0; i < 8; i++) {
    const xy = p.project(sphere(i * 45, 0))
    if (!p.inside(xy)) continue
    ctx.fillStyle = '#acd7df'
    ctx.fillRect(xy[0] - 0.5, xy[1] - 3, 1, 7)
    labels.push({
      xy: [xy[0], xy[1] + 17],
      title: directions[i],
      color: i % 2 ? '#bbd0df' : '#ebfbff',
      font: i % 2 ? 12 : 14,
      kind: 'dir',
    })
  }
  if (state.planets) {
    const sun = p.project(bodies[0].h)
    for (const planet of bodies) {
      const { radius, h: v, color, phase } = planet
      if (!allowed(v)) continue
      const [a, b, c] = apply(p.axes, v)
      if (c < -0.995) continue
      const scale = p.s / (c + Math.cos(radius)),
        r = Math.max(
          planet.id === 'Sun' || planet.id === 'Moon' ? 5 : 2.8,
          Math.sin(radius) * scale,
        )
      const x = w / 2 + scale * a,
        y = h / 2 - scale * b
      if (!p.inside([x, y], r + 60)) continue
      const moon = planet.id === 'Moon',
        sol = planet.id === 'Sun'
      const extent = sol ? r * 12 + 30 : moon ? r * 5 + 8 : r * 5
      ctx.save()
      ctx.translate(x, y)
      const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, extent)
      glow.addColorStop(0, color + (sol ? 'f7' : 'c0'))
      glow.addColorStop(0.23, color + (sol ? '55' : '25'))
      glow.addColorStop(1, color + '00')
      ctx.fillStyle = glow
      ctx.fillRect(-extent, -extent, extent * 2, extent * 2)
      ctx.beginPath()
      ctx.arc(0, 0, r, 0, 2 * Math.PI)
      ctx.fillStyle = moon ? '#38435b' : sol ? '#fffce2' : color
      ctx.fill()
      if (moon) {
        ctx.rotate(Math.atan2(sun[1] - y, sun[0] - x))
        ctx.beginPath()
        ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2)
        ctx.ellipse(0, 0, Math.abs(1 - 2 * phase) * r, r, 0, Math.PI / 2, -Math.PI / 2, phase < 0.5)
        ctx.fillStyle = '#fff8e5'
        ctx.fill()
      }
      ctx.restore()
      hits.push({ box: [x - r - 5, y - r - 5, x + r + 5, y + r + 5], obj: planet })
      occupied.push([x - r - 2, y - r - 2, x + r + 2, y + r + 2])
      if (state.labels)
        labels.push({
          xy: [x, y],
          title: planet.name,
          color: '#ffdda1',
          kind: 'body',
          font: 13,
          offset: r + 6,
          obj: planet,
        })
    }
  }
  if (state.labels) {
    const max = clamp(2 + 3.8 * Math.log10(74 / state.fov), 2, 8.5)
    for (const star of catalog.named) {
      if (star.mag >= max) break
      if (!star.name && !star.alias && state.fov > 12) continue
      const v = horizontal(star, f)
      if (!allowed(v)) continue
      const xy = p.project(v)
      if (p.inside(xy))
        labels.push({
          xy,
          title: starName(star),
          color: '#e0ebfc',
          kind: 'star',
          font: 12,
          offset: 8,
          obj: star,
        })
    }
  }
  if (active) {
    const dir = position(active, catalog, f)
    if (dir && allowed(dir)) {
      const [x, y] = p.project(dir)
      ctx.strokeStyle = '#78edef'
      ctx.lineWidth = 1.6
      ctx.beginPath()
      for (let i = 0; i < 4; i++) {
        const start = (i * Math.PI) / 2 - 0.38
        ctx.moveTo(x + 16 * Math.cos(start), y + 16 * Math.sin(start))
        ctx.arc(x, y, 16, start, start + 0.76)
      }
      ctx.stroke()
    }
  }
  ctx.save()
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.shadowColor = '#000613'
  ctx.shadowBlur = 4
  for (const label of [...labels, ...groups, ...marks]) {
    const {
      xy: [x, y],
      font,
      title,
      kind,
      offset = 0,
      color,
      obj,
    } = label
    ctx.font = (kind === 'dir' ? '600 ' : '400 ') + font + 'px "PingFang SC",system-ui,sans-serif'
    ctx.letterSpacing = kind === 'group' ? '2px' : '0.4px'
    const hw = ctx.measureText(title).width / 2 + 3,
      hh = font / 2 + 3
    const candidates: Point[] = offset
      ? [
          [x + hw + offset, y - 5],
          [x - hw - offset, y - 5],
          [x, y + hh + offset],
        ]
      : [[x, y]]
    for (const [u, v] of candidates) {
      const box: Box = [u - hw, v - hh, u + hw, v + hh]
      if (u < hw || u > w - hw || v < 57 || v > h - 20 || occupied.some((b) => overlaps(box, b)))
        continue
      occupied.push(box)
      if (obj) hits.push({ box, obj })
      ctx.fillStyle = color
      ctx.globalAlpha = kind === 'group' ? 0.82 : 0.96
      ctx.fillText(title, u, v)
      break
    }
  }
  ctx.restore()
  return (x: number, y: number) =>
    hits.find(({ box: [l, t, r, b] }) => x >= l && x <= r && y >= t && y <= b)?.obj
}
