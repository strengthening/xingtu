// 分享链接：把观测地、时间、视图与显示设置编进 URL 查询参数（纯函数，界面层调用）。
//
// 参数（全部可省略，省略即默认值）：
//   lat, lon, el     观测地（度、度、米）
//   t                时刻（ISO 8601 UTC，如 2026-12-15T14:00:00Z）；省略 = 打开时的当前时间
//   speed            时间倍率（1 = 实时，0 = 暂停，86400 = 1 天/秒）
//   az, alt, fov     视线方位角 / 高度角 / 视场角（度）
//   atm              大气总开关（0/1）；k 消光系数；glow 天光倍率；p 气压（毫巴）；T 气温（°C）
//   show             打开的图层，逗号分隔的字母：g 地面 c 星座 x 星官 e 赤道网格 a 地平网格
//                    l 星名 n 方位标 b 日月行星 i 巡天图像
//   hips             巡天图像服务 id（见 data/sources.ts，如 hips-dss2 / hips-ps1；none = 关闭）
//   gain, floor, gam 巡天图像拉伸

import type { Observer } from '@/astro/observer.ts';

export interface LayerFlags {
  ground: boolean;
  constellations: boolean;
  chinese: boolean;
  equatorial: boolean;
  azimuthal: boolean;
  labels: boolean;
  cardinals: boolean;
  bodies: boolean;
  hips: boolean;
}

export const DEFAULT_LAYERS: Readonly<LayerFlags> = {
  ground: true,
  constellations: true,
  chinese: false,
  equatorial: false,
  azimuthal: false,
  labels: true,
  cardinals: true,
  bodies: true,
  hips: true,
};

const LAYER_TOKENS: ReadonlyArray<[keyof LayerFlags, string]> = [
  ['ground', 'g'],
  ['constellations', 'c'],
  ['chinese', 'x'],
  ['equatorial', 'e'],
  ['azimuthal', 'a'],
  ['labels', 'l'],
  ['cardinals', 'n'],
  ['bodies', 'b'],
  ['hips', 'i'],
];

export interface SharedState {
  observer: Observer;
  /** UTC 儒略日；null = 打开时取当前时间 */
  jdUtc: number | null;
  view: { azDeg: number; altDeg: number; fovDeg: number } | null;
  /** 时间倍率：1 = 实时，0 = 暂停，86400 = 1 天/秒 */
  speed: number;
  atmosphere: boolean;
  extinction: number;
  skyGlow: number;
  pressureMbar: number;
  temperatureC: number;
  layers: LayerFlags;
  /** 巡天图像服务 id（data/sources.ts）；null = 关闭 */
  hipsSurvey: string | null;
  hipsGain: number;
  hipsFloor: number;
  hipsGamma: number;
}

/** 各巡天图像的默认显示拉伸（像素值 → 亮度的映射见 Planetarium.hipsGain）。 */
export const SURVEY_STRETCH: Readonly<
  Record<string, Pick<SharedState, 'hipsGain' | 'hipsFloor' | 'hipsGamma'>>
> = {
  // DSS colored：底片天光约 0.03–0.06；银河与亮星云提亮到肉眼观感
  'hips-dss2': { hipsGain: 40, hipsFloor: 0.05, hipsGamma: 0.8 },
  // Pan-STARRS：暗星密度极高，抬高底噪阈值压掉星点噪声，保留星云与亮星
  'hips-ps1': { hipsGain: 20, hipsFloor: 0.12, hipsGamma: 1.0 },
};

export function stretchFor(
  survey: string | null,
): Pick<SharedState, 'hipsGain' | 'hipsFloor' | 'hipsGamma'> {
  return SURVEY_STRETCH[survey ?? ''] ?? SURVEY_STRETCH['hips-dss2']!;
}

export const DEFAULT_SHARED_STATE: Readonly<SharedState> = {
  observer: { latDeg: 31.23, lonDeg: 121.47, elevationM: 10 },
  jdUtc: null,
  view: null,
  speed: 0,
  atmosphere: true,
  extinction: 0.2,
  skyGlow: 1,
  pressureMbar: 1010,
  temperatureC: 10,
  layers: { ...DEFAULT_LAYERS },
  hipsSurvey: 'hips-dss2',
  hipsGain: 40,
  hipsFloor: 0.05,
  hipsGamma: 0.8,
};

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/** 经度归一到 [−180, 180]；已在范围内的值原样返回（避免取模引入浮点误差）。 */
function wrapLon(lon: number): number {
  if (lon >= -180 && lon <= 180) return lon;
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

function wrapAz(az: number): number {
  if (az >= -180 && az <= 180) return az;
  return ((((az + 180) % 360) + 360) % 360) - 180;
}

function num(params: URLSearchParams, key: string): number | null {
  const s = params.get(key);
  if (s === null || s === '') return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

/** 儒略日（UTC）→ ISO 8601（秒精度）。 */
export function jdToIso(jd: number): string {
  // 毫秒取整后再截成整秒：儒略日的浮点误差会让 15:30:00 变成 15:29:59.999
  return new Date(Math.round((jd - 2440587.5) * 86400000)).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** ISO 8601 → 儒略日（UTC）；无法解析返回 null。 */
export function isoToJd(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms / 86400000 + 2440587.5;
}

export function encodeLayers(layers: LayerFlags): string {
  return LAYER_TOKENS.filter(([k]) => layers[k])
    .map(([, t]) => t)
    .join(',');
}

/** 解析图层字母（分隔符可有可无，未知字母忽略）。 */
export function decodeLayers(s: string | null): LayerFlags {
  const out = { ...DEFAULT_LAYERS };
  if (s === null) return out;
  const on = new Set(s.toLowerCase().split(''));
  for (const [k, t] of LAYER_TOKENS) out[k] = on.has(t);
  return out;
}

/** 状态 → 查询参数（只写非默认项，链接短一些）。 */
export function encodeState(s: SharedState): URLSearchParams {
  const p = new URLSearchParams();
  const d = DEFAULT_SHARED_STATE;
  const put = (key: string, value: number, def: number, digits = 4): void => {
    if (Math.abs(value - def) < 10 ** -digits / 2) return;
    p.set(key, String(Number(value.toFixed(digits))));
  };
  put('lat', s.observer.latDeg, d.observer.latDeg);
  put('lon', s.observer.lonDeg, d.observer.lonDeg);
  put('el', s.observer.elevationM, d.observer.elevationM, 0);
  if (s.jdUtc !== null) p.set('t', jdToIso(s.jdUtc));
  put('speed', s.speed, d.speed, 6);
  if (s.view) {
    put('az', s.view.azDeg, NaN);
    put('alt', s.view.altDeg, NaN);
    put('fov', s.view.fovDeg, NaN);
  }
  if (s.atmosphere !== d.atmosphere) p.set('atm', s.atmosphere ? '1' : '0');
  put('k', s.extinction, d.extinction, 3);
  put('glow', s.skyGlow, d.skyGlow, 3);
  put('p', s.pressureMbar, d.pressureMbar, 0);
  put('T', s.temperatureC, d.temperatureC, 1);
  const layers = encodeLayers(s.layers);
  if (layers !== encodeLayers(d.layers)) p.set('show', layers);
  if (s.hipsSurvey !== d.hipsSurvey) p.set('hips', s.hipsSurvey ?? 'none');
  put('gain', s.hipsGain, d.hipsGain, 1);
  put('floor', s.hipsFloor, d.hipsFloor, 3);
  put('gam', s.hipsGamma, d.hipsGamma, 2);
  return p;
}

export function encodeSearch(s: SharedState): string {
  const p = encodeState(s);
  return p.size > 0 ? `?${p.toString()}` : '';
}

/** 查询参数 → 状态；无效或越界的值按默认处理。 */
export function decodeState(params: URLSearchParams): SharedState {
  const d = DEFAULT_SHARED_STATE;
  const lat = num(params, 'lat');
  const lon = num(params, 'lon');
  const el = num(params, 'el');
  const t = params.get('t');
  const az = num(params, 'az');
  const alt = num(params, 'alt');
  const fov = num(params, 'fov');
  const k = num(params, 'k');
  const glow = num(params, 'glow');
  const p = num(params, 'p');
  const T = num(params, 'T');
  const speed = num(params, 'speed');
  const atm = params.get('atm');
  const hips = params.get('hips');
  return {
    observer: {
      latDeg: lat === null ? d.observer.latDeg : clamp(lat, -90, 90),
      lonDeg: lon === null ? d.observer.lonDeg : wrapLon(lon),
      elevationM: el === null ? d.observer.elevationM : clamp(el, -500, 9000),
    },
    jdUtc: t === null ? null : isoToJd(t),
    view:
      az !== null && alt !== null && fov !== null
        ? {
            azDeg: wrapAz(az),
            altDeg: clamp(alt, -90, 90),
            fovDeg: clamp(fov, 0.01, 180),
          }
        : null,
    speed: speed === null ? d.speed : clamp(speed, 0, 86400 * 10),
    atmosphere: atm === null ? d.atmosphere : atm === '1',
    extinction: k === null ? d.extinction : clamp(k, 0, 1),
    skyGlow: glow === null ? d.skyGlow : clamp(glow, 0, 10),
    pressureMbar: p === null ? d.pressureMbar : clamp(p, 300, 1100),
    temperatureC: T === null ? d.temperatureC : clamp(T, -60, 50),
    layers: decodeLayers(params.get('show')),
    hipsSurvey: hips === null ? d.hipsSurvey : hips === 'none' ? null : hips,
    hipsGain: clamp(num(params, 'gain') ?? d.hipsGain, 0, 1000),
    hipsFloor: clamp(num(params, 'floor') ?? d.hipsFloor, 0, 0.9),
    hipsGamma: clamp(num(params, 'gam') ?? d.hipsGamma, 0.2, 3),
  };
}
