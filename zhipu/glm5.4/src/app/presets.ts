// 观测地预设：南北半球都有，便于对照看星。
// 坐标为城市中心或天文台址（WGS84 度），海拔为米。

export interface LocationPreset {
  id: string;
  name: string;
  /** 地区 / 国家 */
  region: string;
  latDeg: number;
  lonDeg: number;
  elevationM: number;
}

export const LOCATION_PRESETS: LocationPreset[] = [
  { id: 'shanghai', name: '上海', region: '中国', latDeg: 31.23, lonDeg: 121.47, elevationM: 10 },
  { id: 'beijing', name: '北京', region: '中国', latDeg: 39.9, lonDeg: 116.41, elevationM: 44 },
  { id: 'urumqi', name: '乌鲁木齐', region: '中国', latDeg: 43.83, lonDeg: 87.62, elevationM: 800 },
  { id: 'lhasa', name: '拉萨', region: '中国', latDeg: 29.65, lonDeg: 91.1, elevationM: 3650 },
  { id: 'tokyo', name: '东京', region: '日本', latDeg: 35.68, lonDeg: 139.69, elevationM: 40 },
  {
    id: 'singapore',
    name: '新加坡',
    region: '近赤道',
    latDeg: 1.35,
    lonDeg: 103.82,
    elevationM: 15,
  },
  { id: 'london', name: '伦敦', region: '英国', latDeg: 51.51, lonDeg: -0.13, elevationM: 11 },
  { id: 'newyork', name: '纽约', region: '美国', latDeg: 40.71, lonDeg: -74.01, elevationM: 10 },
  {
    id: 'maunakea',
    name: '莫纳克亚天文台',
    region: '美国夏威夷',
    latDeg: 19.82,
    lonDeg: -155.47,
    elevationM: 4207,
  },
  {
    id: 'sydney',
    name: '悉尼',
    region: '澳大利亚',
    latDeg: -33.87,
    lonDeg: 151.21,
    elevationM: 58,
  },
  { id: 'capetown', name: '开普敦', region: '南非', latDeg: -33.92, lonDeg: 18.42, elevationM: 25 },
  {
    id: 'buenosaires',
    name: '布宜诺斯艾利斯',
    region: '阿根廷',
    latDeg: -34.6,
    lonDeg: -58.38,
    elevationM: 25,
  },
  {
    id: 'paranal',
    name: '帕瑞纳天文台',
    region: '智利',
    latDeg: -24.63,
    lonDeg: -70.4,
    elevationM: 2635,
  },
];

export const DEFAULT_PRESET_ID = 'shanghai';

/** 经纬度 → 带半球后缀的字符串（31.23°N 121.47°E）。 */
export function formatLat(lat: number): string {
  return `${Math.abs(lat).toFixed(2)}°${lat < 0 ? 'S' : 'N'}`;
}

export function formatLon(lon: number): string {
  const l = ((((lon + 180) % 360) + 360) % 360) - 180;
  return `${Math.abs(l).toFixed(2)}°${l < 0 ? 'W' : 'E'}`;
}
