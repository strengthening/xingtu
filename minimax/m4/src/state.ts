/**
 * Application state and its URL form.
 *
 * Everything the view depends on lives here: where the observer is, when it
 * is, where the camera points, and what is switched on. The URL is a faithful
 * serialisation of the same object, so a link reproduces the view exactly.
 */

import { DEG } from './astro/constants';
import { jdFromDate, dateFromJd } from './astro/time';

export interface Site {
  readonly id: string;
  readonly name: string;
  /** Degrees, north positive. */
  readonly latitude: number;
  /** Degrees, east positive. */
  readonly longitude: number;
  readonly height: number;
}

/**
 * Preset observing sites. They are spread over both hemispheres and from the
 * equator to high latitudes so the same instant can be compared across the
 * globe.
 */
export const SITES: readonly Site[] = [
  { id: 'shanghai', name: '上海 Shanghai', latitude: 31.23, longitude: 121.47, height: 4 },
  { id: 'beijing', name: '北京 Beijing', latitude: 39.9, longitude: 116.4, height: 44 },
  { id: 'lhasa', name: '拉萨 Lhasa', latitude: 29.65, longitude: 91.13, height: 3650 },
  { id: 'mohe', name: '漠河 Mohe', latitude: 53.48, longitude: 122.37, height: 300 },
  { id: 'tokyo', name: '东京 Tokyo', latitude: 35.68, longitude: 139.69, height: 40 },
  { id: 'singapore', name: '新加坡 Singapore', latitude: 1.35, longitude: 103.82, height: 15 },
  { id: 'maunakea', name: '莫纳克亚 Mauna Kea', latitude: 19.82, longitude: -155.47, height: 4205 },
  { id: 'paranal', name: '帕拉纳尔 Paranal', latitude: -24.63, longitude: -70.4, height: 2635 },
  { id: 'lapalma', name: '拉帕尔马 La Palma', latitude: 28.76, longitude: -17.89, height: 2396 },
  {
    id: 'sidingspring',
    name: '赛丁泉 Siding Spring',
    latitude: -31.27,
    longitude: 149.06,
    height: 1165,
  },
  { id: 'ushuaia', name: '乌斯怀亚 Ushuaia', latitude: -54.8, longitude: -68.3, height: 20 },
  {
    id: 'longyearbyen',
    name: '朗伊尔城 Longyearbyen',
    latitude: 78.22,
    longitude: 15.63,
    height: 30,
  },
  { id: 'nairobi', name: '内罗毕 Nairobi', latitude: -1.29, longitude: 36.82, height: 1795 },
  { id: 'mcmurdo', name: '麦克默多 McMurdo', latitude: -77.85, longitude: 166.67, height: 30 },
];

export const DEFAULT_SITE = SITES[0];

export const MIN_FOV_DEG = 0.02;
export const MAX_FOV_DEG = 180;

export interface AppState {
  readonly siteId: string | null;
  /** Degrees. */
  readonly latitude: number;
  /** Degrees. */
  readonly longitude: number;
  readonly height: number;
  /** Julian date, UTC. */
  readonly jdUtc: number;
  /** Simulated seconds per real second; 0 is paused. */
  readonly timeRate: number;
  /** View azimuth and altitude, degrees. */
  readonly azimuth: number;
  readonly altitude: number;
  /** Vertical field of view, degrees. */
  readonly fov: number;
  readonly stars: boolean;
  readonly milkyWay: boolean;
  /** Sky culture id, or null for no constellation figures. */
  readonly culture: string | null;
  readonly equatorialGrid: boolean;
  readonly horizontalGrid: boolean;
  readonly ground: boolean;
  readonly planets: boolean;
  readonly labels: boolean;
  /** 0 switches the atmosphere off, 1 is a clear natural sky. */
  readonly atmosphere: number;
  /** 0 is a dark site, 1 is an inner city. */
  readonly lightPollution: number;
}

export function defaultState(now: Date = new Date()): AppState {
  return {
    siteId: DEFAULT_SITE.id,
    latitude: DEFAULT_SITE.latitude,
    longitude: DEFAULT_SITE.longitude,
    height: DEFAULT_SITE.height,
    jdUtc: jdFromDate(now),
    timeRate: 1,
    azimuth: 180,
    altitude: 35,
    fov: 90,
    stars: true,
    milkyWay: true,
    culture: 'western',
    equatorialGrid: false,
    horizontalGrid: false,
    ground: true,
    planets: true,
    labels: true,
    atmosphere: 1,
    lightPollution: 0,
  };
}

/** Angles in radians, the units the astro layer works in. */
export function observerOf(state: AppState): { lat: number; lon: number; height: number } {
  return {
    lat: state.latitude * DEG,
    lon: state.longitude * DEG,
    height: state.height,
  };
}

export function siteById(id: string | null): Site | undefined {
  return id ? SITES.find((site) => site.id === id) : undefined;
}

/** Clamp the camera so it cannot be pushed into a meaningless state. */
export function normalizeState(state: AppState): AppState {
  const wrap360 = (deg: number): number => ((deg % 360) + 360) % 360;
  const wrap180 = (deg: number): number => wrap360(deg + 180) - 180;
  return {
    ...state,
    latitude: Math.max(-90, Math.min(90, state.latitude)),
    longitude: wrap180(state.longitude),
    azimuth: wrap360(state.azimuth),
    altitude: Math.max(-89.9, Math.min(89.9, state.altitude)),
    fov: Math.max(MIN_FOV_DEG, Math.min(MAX_FOV_DEG, state.fov)),
    atmosphere: Math.max(0, Math.min(1, state.atmosphere)),
    lightPollution: Math.max(0, Math.min(1, state.lightPollution)),
  };
}

export function timeAsDate(state: AppState): Date {
  return dateFromJd(state.jdUtc);
}

const PARAM_KEYS: Readonly<Record<string, keyof AppState>> = {
  site: 'siteId',
  lat: 'latitude',
  lon: 'longitude',
  h: 'height',
  t: 'jdUtc',
  rate: 'timeRate',
  az: 'azimuth',
  alt: 'altitude',
  fov: 'fov',
  stars: 'stars',
  mw: 'milkyWay',
  culture: 'culture',
  eq: 'equatorialGrid',
  hz: 'horizontalGrid',
  ground: 'ground',
  planets: 'planets',
  labels: 'labels',
  atm: 'atmosphere',
  lp: 'lightPollution',
};

/**
 * Read a state out of a query string. Unknown or malformed parameters are
 * ignored, so a truncated link still opens on a sensible sky.
 */
export function stateFromUrl(search: string, now: Date = new Date()): AppState {
  const params = new URLSearchParams(search);
  const state: Record<string, unknown> = { ...defaultState(now) };

  for (const [key, field] of Object.entries(PARAM_KEYS)) {
    const raw = params.get(key);
    if (raw === null) continue;
    const current = state[field];
    if (typeof current === 'number') {
      const value = Number(raw);
      if (Number.isFinite(value)) state[field] = value;
    } else if (typeof current === 'boolean') {
      state[field] = raw === '1' || raw === 'true';
    } else if (current === null || typeof current === 'string') {
      state[field] = raw === '' ? null : raw;
    }
  }

  // The instant is shared as an ISO string, which is far easier to read and
  // to hand-edit than a Julian date.
  const iso = params.get('date');
  if (iso) {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) state.jdUtc = jdFromDate(new Date(parsed));
  }

  // A link that carries coordinates but no site name is a custom location.
  if (!params.has('site') && (params.has('lat') || params.has('lon'))) state.siteId = null;

  // A named site brings its own coordinates unless the link overrides them.
  const site = siteById(state.siteId as string | null);
  if (site) {
    if (!params.has('lat')) state.latitude = site.latitude;
    if (!params.has('lon')) state.longitude = site.longitude;
    if (!params.has('h')) state.height = site.height;
  }
  return normalizeState(state as unknown as AppState);
}

/** Serialise a state as a query string, omitting anything left at its default. */
export function stateToUrl(state: AppState): string {
  const defaults = defaultState();
  const params = new URLSearchParams();

  const put = (key: string, field: keyof AppState): void => {
    const value = state[field];
    const fallback = defaults[field];
    // Normalising an angle leaves a rounding crumb behind, which would
    // otherwise write a default value back into the link.
    const same =
      typeof value === 'number' && typeof fallback === 'number'
        ? Math.abs(value - fallback) < 1e-9
        : value === fallback;
    if (same) return;
    if (typeof value === 'boolean') params.set(key, value ? '1' : '0');
    else if (typeof value === 'number') params.set(key, Number(value.toFixed(6)).toString());
    else params.set(key, value === null ? '' : String(value));
  };

  for (const [key, field] of Object.entries(PARAM_KEYS)) {
    if (key === 't') continue;
    put(key, field);
  }
  params.set('date', timeAsDate(state).toISOString());
  return `?${params.toString()}`;
}
