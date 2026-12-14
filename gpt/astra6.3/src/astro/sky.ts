import {
  AstroTime,
  BaryState,
  Body,
  Equator,
  Illumination,
  Observer,
  ObserverState,
  Rotation_EQJ_EQD,
  SiderealTime,
  type StateVector,
} from 'astronomy-engine'
import {
  add,
  apply,
  DEG,
  dot,
  inverse,
  scale,
  sphere,
  unit,
  type Basis,
  type Vec,
} from './geometry'

export interface Site {
  lat: number
  lon: number
}
export interface Star {
  direction: Vec
  motion: Vec
  parallax: number
  mag: number
  bv: number
  hip: number
  id: number
}
export interface Eop {
  dut1: number
  xp: number
  yp: number
}
export function orientation(data: Float32Array, ms: number): Eop | undefined {
  const mjd = ms / 86400000 + 40587
  const i = (Math.floor(mjd) - data[0]) * 4
  if (i < 0 || i + 7 >= data.length || data[i] !== Math.floor(mjd)) return
  function at(k: number) {
    const d = data[i + k + 4] - data[i + k]
    return data[i + k] + (mjd - data[i]) * (k === 1 ? d - Math.round(d) : d)
  }
  return { dut1: at(1), xp: at(2), yp: at(3) }
}

const position = (p: StateVector): Vec => [p.x, p.y, p.z]
const velocity = (p: StateVector): Vec => [p.vx, p.vy, p.vz]

export function environment(ms: number, site: Site, eop?: Eop) {
  const time = new AstroTime(new Date(ms))
  // Astronomy Engine caches sidereal time by TT alone. Apply UT1-UTC
  // explicitly, so comparing two EOP solutions at one TT is deterministic.
  const rotation = ((eop?.dut1 ?? 0) * 360 * 1.0027378119113546) / 86400
  // Keep ephemeris time independent of measured Earth rotation.
  if (ms >= Date.UTC(2017, 0, 1)) time.tt = ms / 86400000 - 10957.5 + 69.184 / 86400
  const observer = new Observer(site.lat, site.lon + rotation, 0)
  const gast = SiderealTime(time) * 15 + rotation
  const rot = Rotation_EQJ_EQD(time).rot as Basis
  const xp = ((eop?.xp ?? 0) * DEG) / 3600,
    yp = ((eop?.yp ?? 0) * DEG) / 3600
  const c = Math.cos(gast * DEG),
    s = Math.sin(gast * DEG)
  // Transpose terrestrial polar motion, rotate TIRS into true equator of date,
  // then express the local N,E,U basis in J2000 for a single dot product.
  function axis([x, y, z]: Vec) {
    const u = x - xp * z,
      v = y + yp * z
    return unit(apply(rot, [c * u - s * v, s * u + c * v, z + xp * x - yp * y]))
  }
  const basis: Basis = [
    axis(sphere(site.lon, site.lat + 90)),
    axis(sphere(site.lon + 90, 0)),
    axis(sphere(site.lon, site.lat)),
  ]
  const earth = BaryState(Body.Earth, time),
    local = ObserverState(time, observer, false)
  const origin = add(position(earth), position(local))
  const beta = scale(add(velocity(earth), velocity(local)), 1 / 173.1446326846693)
  const solar = add(origin, position(BaryState(Body.Sun, time)), -1)
  const distance = Math.hypot(...solar)
  return {
    time,
    observer,
    basis,
    origin,
    beta,
    years: time.tt / 365.25,
    sunToEarth: scale(solar, 1 / distance),
    bend: 1.97412574336e-8 / distance,
    gammaInv: Math.sqrt(1 - dot(beta, beta)),
  }
}

export type Frame = ReturnType<typeof environment>
export function apparent(p: Vec, f: Frame) {
  const d = dot(p, f.sunToEarth)
  const natural = add(p, add(f.sunToEarth, p, -d), f.bend / Math.max(1e-6, 1 + d))
  const w = 1 + dot(natural, f.beta) / (1 + f.gammaInv)
  return unit(add(scale(natural, f.gammaInv), f.beta, w))
}
export function horizontal(star: Star, f: Frame) {
  const p = add(add(star.direction, star.motion, f.years), f.origin, -star.parallax)
  return apply(f.basis, apparent(unit(p), f))
}
export function icrs(h: Vec, f: Frame) {
  const ray = inverse(f.basis, h)
  let p = ray
  for (let i = 0; i < 2; i++) p = unit(add(p, add(ray, apparent(p, f), -1)))
  return p
}
export function temperature(bv: number) {
  const t = 0.92 * Math.max(-0.4, Math.min(2, bv))
  return Math.round(4600 * (1 / (t + 1.7) + 1 / (t + 0.62)))
}

// Radius in km. Earth itself has no sky direction from an Earth-bound observer.
const planets: [Body, string, number, string][] = [
  [Body.Sun, '太阳', 695700, '#ffe3a2'],
  [Body.Moon, '月球', 1737.4, '#e6e9f2'],
  [Body.Mercury, '水星', 2440, '#d7c9b3'],
  [Body.Venus, '金星', 6052, '#ffe7bd'],
  [Body.Mars, '火星', 3390, '#ffa27c'],
  [Body.Jupiter, '木星', 69911, '#ffdcaf'],
  [Body.Saturn, '土星', 58232, '#ffe2a8'],
  [Body.Uranus, '天王星', 25362, '#b7eaf7'],
  [Body.Neptune, '海王星', 24622, '#8dafff'],
]
export function solarSystem(f: Frame) {
  return planets.map(([id, name, radius, color]) => {
    const eq = Equator(id, f.time, f.observer, false, true)
    const h = apply(f.basis, sphere(15 * eq.ra, eq.dec))
    const light = Illumination(id, f.time)
    const distance = eq.dist * 149597870.7
    return {
      id,
      name,
      h,
      mag: light.mag,
      distance,
      color,
      phase: light.phase_fraction,
      radius: Math.asin(radius / distance),
    }
  })
}
export type Planet = ReturnType<typeof solarSystem>[number]
export function earthState(f: Frame) {
  const p = add(position(BaryState(Body.Earth, f.time)), position(BaryState(Body.Sun, f.time)), -1)
  return { distance: Math.hypot(...p), direction: unit(p) }
}
