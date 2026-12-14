import { clamp, wrap, type View } from './astro/geometry'
import type { Site } from './astro/sky'
import type { Culture } from './data/catalog'

export const places: [string, number, number][] = [
  ['上海', 31.23, 121.47],
  ['北京', 39.9, 116.41],
  ['拉萨', 29.65, 91.12],
  ['东京', 35.68, 139.69],
  ['特罗姆瑟', 69.65, 18.96],
  ['伦敦', 51.51, -0.13],
  ['纽约', 40.71, -74.01],
  ['夏威夷', 19.82, -155.47],
  ['基多', -0.18, -78.47],
  ['新加坡', 1.35, 103.82],
  ['阿塔卡马', -23.02, -67.75],
  ['开普敦', -33.92, 18.42],
  ['悉尼', -33.87, 151.21],
  ['乌斯怀亚', -54.8, -68.3],
  ['南极点', -90, 0],
]
export const toggles = [
  'lines',
  'labels',
  'equator',
  'azimuth',
  'ground',
  'atmosphere',
  'milky',
  'planets',
] as const
export type Toggle = (typeof toggles)[number]
export interface State extends View, Site, Record<Toggle, boolean> {
  ms: number
  speed: number
  culture: Culture
  air: number
  galaxy: number
}
export function readState(search: string): State {
  const params = new URLSearchParams(search)
  function number(key: string, defaultValue: number, lo: number, hi: number) {
    const v = Number(params.get(key))
    return params.has(key) && Number.isFinite(v) ? clamp(v, lo, hi) : defaultValue
  }
  const on = (k: Toggle, initial = true) => (params.has(k) ? params.get(k) === '1' : initial)
  return {
    az: wrap(number('az', 180, -360, 360)),
    alt: number('alt', 24, -90, 90),
    fov: number('fov', 74, 0.02, 155),
    lat: number('lat', 31.23, -90, 90),
    lon: number('lon', 121.47, -180, 180),
    ms: number('ms', Date.now(), Date.UTC(1800, 0, 1), Date.UTC(2200, 0, 1)),
    speed: params.has('ms') ? 0 : 1,
    culture: params.get('culture') === 'chinese' ? 'chinese' : 'modern',
    air: number('air', 0.46, 0, 1.5),
    galaxy: number('galaxy', 0.64, 0, 1.8),
    lines: on('lines'),
    labels: on('labels'),
    equator: on('equator', false),
    azimuth: on('azimuth', false),
    ground: on('ground'),
    atmosphere: on('atmosphere'),
    milky: on('milky'),
    planets: on('planets'),
  }
}
export function query(state: State) {
  const params = new URLSearchParams()
  for (const [key, v] of Object.entries(state)) {
    if (key !== 'speed')
      params.set(
        key,
        typeof v === 'boolean'
          ? String(+v)
          : typeof v === 'number'
            ? String(+v.toFixed(key === 'ms' ? 0 : 8))
            : v,
      )
  }
  return '?' + params.toString()
}
