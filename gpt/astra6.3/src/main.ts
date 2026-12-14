import './ui/style.css'
import { angles, apply, clamp, pin, Projection, sphere, wrap, type Point } from './astro/geometry'
import { environment, orientation, solarSystem, type Frame, type Planet } from './astro/sky'
import { openCatalog } from './data/catalog'
import { createGpu } from './render/gpu'
import { overlay, position, type Target } from './render/overlay'
import { readState } from './state'
import { controls } from './ui/controls'

const sky = document.querySelector<HTMLCanvasElement>('#sky')!
const map = document.querySelector<HTMLCanvasElement>('#map')!
const toast = document.querySelector<HTMLElement>('#toast')!
let messageTimer = 0
function message(msg: string, delay = 2400) {
  clearTimeout(messageTimer)
  toast.textContent = msg
  toast.hidden = false
  if (delay) messageTimer = window.setTimeout(() => (toast.hidden = true), delay)
}
async function start() {
  const state = readState(location.search)
  const catalog = await openCatalog()
  const ctx = map.getContext('2d')!
  let dirty = true,
    updateTime = 0,
    last = performance.now(),
    lastFrame = 0
  const refresh = () => {
    dirty = true
  }
  const gpu = createGpu(sky, catalog, refresh)
  let p: Projection, f: Frame, bodies: Planet[], pickLabel: ReturnType<typeof overlay>
  let active: Target | undefined,
    tracking = false
  const aim = (az: number, alt: number) => {
    state.az = wrap(az)
    state.alt = clamp(alt, -90, 90)
    refresh()
  }
  function timing() {
    f = environment(state.ms, state, orientation(catalog.eop, state.ms))
    bodies = solarSystem(f)
    updateTime = state.ms
  }
  timing()
  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio)
    for (const c of [sky, map]) {
      const w = Math.round(innerWidth * dpr),
        h = Math.round(innerHeight * dpr)
      if (c.width !== w || c.height !== h) {
        c.width = w
        c.height = h
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    p = new Projection(state, innerWidth, innerHeight)
    return dpr
  }
  function home() {
    // Find a rich part of the actual sky above this observer's horizon.
    const candidates = [
      [266.4, -29],
      [279, -10],
      [297, 29],
      [85, -3],
      [99, -16],
      [160, -60],
      [24, 60],
      [193, -58],
    ]
    const ranked = candidates
      .map(([ra, dec], i) => {
        const [az, alt] = angles(apply(f.basis, sphere(ra, dec)))
        return { az, alt, score: Math.abs(alt - 31) + i * 1.4 + (alt < 12 ? 50 : 0) }
      })
      .sort((a, b) => a.score - b.score)
    state.fov = innerWidth < 650 ? 86 : 74
    aim(ranked[0].az, state.fov * 0.31)
  }
  if (!new URLSearchParams(location.search).has('az')) home()
  function select(t?: Target, center = false) {
    active = t
    tracking = center && !!t
    if (t && center) {
      const v = position(t, catalog, f)
      if (v) {
        if (v[2] < 0 && state.ground) {
          state.ground = false
          message('目标在地平线下，已关闭地景')
        }
        aim(...angles(v))
      }
    }
    refresh()
  }
  function zoom(ratio: number, x = innerWidth / 2, y = innerHeight / 2) {
    const before = new Projection(state, p.w, p.h).ray(x, y)
    state.fov = clamp(state.fov * ratio, 0.02, 155)
    if (!tracking) aim(...pin(state, new Projection(state, p.w, p.h), before, x, y))
    refresh()
  }
  const ui = controls({
    state,
    catalog,
    select,
    zoom,
    message,
    home: () => {
      select()
      home()
    },
    refresh: () => {
      timing()
      refresh()
    },
    getBodies: () => bodies,
  })
  function draw(now: number) {
    const elapsed = now - last
    last = now
    if (state.speed) {
      state.ms += elapsed * state.speed
      if (state.ms > Date.UTC(2200, 0, 1) || state.ms < Date.UTC(1800, 0, 1)) {
        ui.speed(0)
        state.ms = clamp(state.ms, Date.UTC(1800, 0, 1), Date.UTC(2200, 0, 1))
        message('时间超出星历显示范围')
      }
    }
    const interval = state.speed === 1 ? clamp(state.fov * 10, 0, 400) : 0
    if (dirty || (state.speed !== 0 && now - lastFrame >= interval)) {
      if (state.ms !== updateTime) timing()
      if (active && 'h' in active) {
        const id = active.id
        active = bodies.find((o) => o.id === id)
      }
      if (active && tracking) {
        const v = position(active, catalog, f)
        if (v) aim(...angles(v))
      }
      const dpr = resize()
      dirty = false
      lastFrame = now
      gpu.render(p, f, state, bodies, dpr)
      pickLabel = overlay(ctx, catalog, p, f, state, bodies, active)
      ui.update(active, f, tracking)
    }
    requestAnimationFrame(draw)
  }
  toast.hidden = true
  draw(performance.now())
  const pointers = new Map<number, Point>()
  let moved = false,
    origin: Point = [0, 0]
  map.onpointerdown = (e) => {
    if (e.button !== 0) return
    map.setPointerCapture(e.pointerId)
    origin = [e.clientX, e.clientY]
    pointers.set(e.pointerId, origin)
    moved = pointers.size > 1
  }
  map.onpointermove = (e) => {
    const prev = pointers.get(e.pointerId)
    if (!prev) return
    const x = e.clientX,
      y = e.clientY
    if (Math.hypot(x - origin[0], y - origin[1]) > 3) moved = true
    if (!moved) return
    tracking = false
    if (pointers.size === 2) {
      const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1]
      zoom(
        Math.hypot(prev[0] - other[0], prev[1] - other[1]) /
          Math.max(1, Math.hypot(x - other[0], y - other[1])),
        (x + other[0]) / 2,
        (y + other[1]) / 2,
      )
    } else {
      const live = new Projection(state, p.w, p.h)
      aim(...pin(state, live, live.ray(...prev), x, y))
    }
    pointers.set(e.pointerId, [x, y])
  }
  map.onpointercancel = (e) => pointers.delete(e.pointerId)
  map.onpointerup = (e) => {
    if (!pointers.delete(e.pointerId) || moved) return
    const { clientX: x, clientY: y } = e
    select(pickLabel(x, y) ?? gpu.pick(x, y, p, f, state))
  }
  map.onwheel = (e) => {
    e.preventDefault()
    zoom(
      Math.exp(clamp(e.deltaY * (e.deltaMode === 1 ? 0.04 : 0.0018), -0.42, 0.42)),
      e.clientX,
      e.clientY,
    )
  }
  window.addEventListener('keydown', (e) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      e.target instanceof HTMLButtonElement
    )
      return
    if (e.key === '+' || e.key === '=') zoom(0.75)
    if (e.key === '-') zoom(1.33)
    if (e.key.startsWith('Arrow')) {
      tracking = false
      const k = state.fov / 15
      aim(
        state.az + (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * k,
        state.alt + (Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown')) * k,
      )
    }
  })
  window.addEventListener('resize', refresh)
  sky.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    message('图形上下文已丢失，正在恢复…', 0)
  })
  sky.addEventListener('webglcontextrestored', () => location.reload())
}
start().catch((e) => {
  console.error(e)
  message(String(e), 0)
})
