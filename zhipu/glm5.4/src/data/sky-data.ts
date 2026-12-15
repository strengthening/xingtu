// 星名、星座连线（西方 + 中国星官）、二十八宿与连线辅助星的加载（data/build/web/sky/*.json，
// 由 scripts/build-sky-culture.ts 生成）。浏览器端只在初始化时取一次。

export type FetchLike = (url: string) => Promise<Response>;

export interface StarName {
  /** IAU 恒星专名 */
  iau?: string;
  /** 中文名 */
  zh?: string;
  pinyin?: string;
  /** 拜耳 designation，如 “α CMa” */
  bayer?: string;
  flamsteed?: number;
  hr?: number;
  hd?: number;
  spectral?: string;
  /** 视向速度（km/s） */
  rv?: number;
  /** 所在星座缩写 */
  constellation?: string;
}

export interface WesternConstellation {
  abbrev: string;
  name: string;
  nameZh: string;
  /** 连线：每条折线是一串 HIP 编号 */
  lines: number[][];
}

export interface ChineseConstellation {
  id: string;
  name: string;
  pinyin: string;
  english: string;
  lines: number[][];
}

export interface LunarMansion {
  name: string;
  pinyin: string;
  english: string;
  hip: number;
}

export interface SkyData {
  names: Map<number, StarName>;
  western: WesternConstellation[];
  chinese: ChineseConstellation[];
  lunarMansions: LunarMansion[];
  /** 连线端点里不在亮星文件中的星：HIP → [赤经, 赤纬（J1991.25，度）, 星等] */
  lineStars: Map<number, [number, number, number]>;
}

async function getJson(url: string, fetchImpl: FetchLike | undefined): Promise<unknown> {
  const res = await (fetchImpl ?? fetch)(url);
  if (!res.ok) throw new Error(`加载 ${url} 失败：HTTP ${res.status}`);
  return res.json();
}

/** 并行取四个文件并整理成映射。 */
export async function loadSkyData(baseUrl: string, fetchImpl?: FetchLike): Promise<SkyData> {
  const base = baseUrl.replace(/\/$/, '');
  const [names, west, cn, lineStars] = await Promise.all([
    getJson(`${base}/names.json`, fetchImpl) as Promise<{ stars: Record<string, StarName> }>,
    getJson(`${base}/constellations-western.json`, fetchImpl) as Promise<{
      constellations: WesternConstellation[];
    }>,
    getJson(`${base}/constellations-chinese.json`, fetchImpl) as Promise<{
      constellations: ChineseConstellation[];
      lunarMansions: LunarMansion[];
    }>,
    getJson(`${base}/line-stars.json`, fetchImpl) as Promise<{ stars: Record<string, number[]> }>,
  ]);
  const nameMap = new Map<number, StarName>();
  for (const [k, v] of Object.entries(names.stars)) nameMap.set(Number(k), v);
  const ls = new Map<number, [number, number, number]>();
  for (const [k, v] of Object.entries(lineStars.stars)) {
    if (v.length >= 2) ls.set(Number(k), [v[0]!, v[1]!, v[2] ?? 99]);
  }
  return {
    names: nameMap,
    western: west.constellations,
    chinese: cn.constellations,
    lunarMansions: cn.lunarMansions,
    lineStars: ls,
  };
}
