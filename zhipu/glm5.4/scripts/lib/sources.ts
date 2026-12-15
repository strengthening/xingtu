// 原始数据的下载清单（来源与许可证清单本体在 src/data/sources.ts，浏览器与脚本共用）。
import { RAW_DIR } from './paths.ts';

const VIZIER_MIRRORS = [
  'https://vizier.cfa.harvard.edu/ftp/cats/',
  'https://cdsarc.cds.unistra.fr/ftp/cats/',
  'https://vizier.cds.unistra.fr/ftp/cats/',
  'https://vizier.idia.ac.za/ftp/cats/',
] as const;

// 上游仓库钉死到具体提交，保证可复现；更新时同步改这里的 SHA 即可。
export const STELLARIUM_SHA = '577633ce9dca9fd5eb70a519eb81b0dde0d89558';
export const ERFA_SHA = '1a8044cde5b7763295d472a6443387239127c6c8';

export { DATA_SOURCES, type DataSource } from '../../src/data/sources.ts';

/** 下载清单：相对 data/raw 的路径 + 候选 URL（按顺序回退）。 */
export interface FetchItem {
  rel: string;
  urls: string[];
  expectedBytes?: number;
}

const viz = (cat: string, file: string): string[] =>
  VIZIER_MIRRORS.map((m) => `${m}${cat}/${file}`);
export const raw = (repo: string, sha: string, file: string): string[] => [
  `https://raw.githubusercontent.com/${repo}/${sha}/${file}`,
  `https://cdn.jsdelivr.net/gh/${repo}@${sha}/${file}`,
];

export function buildFetchList(): FetchItem[] {
  const items: FetchItem[] = [];
  // Tycho-2
  for (let i = 0; i < 20; i++) {
    items.push({
      rel: `tycho2/tyc2.dat.${String(i).padStart(2, '0')}.gz`,
      urls: viz('I/259', `tyc2.dat.${String(i).padStart(2, '0')}.gz`),
    });
  }
  for (const f of ['suppl_1.dat.gz', 'suppl_2.dat.gz', 'ReadMe']) {
    items.push({ rel: `tycho2/${f}`, urls: viz('I/259', f) });
  }
  // Hipparcos new reduction
  for (const f of ['hip2.dat.gz', 'ReadMe'])
    items.push({ rel: `hipparcos/${f}`, urls: viz('I/311', f) });
  // Bright Star Catalogue
  for (const f of ['catalog.gz', 'ReadMe']) items.push({ rel: `bsc5/${f}`, urls: viz('V/50', f) });
  // VSOP87
  for (const f of [
    'VSOP87A.mer',
    'VSOP87A.ven',
    'VSOP87A.ear',
    'VSOP87A.mar',
    'VSOP87A.jup',
    'VSOP87A.sat',
    'VSOP87A.ura',
    'VSOP87A.nep',
    'VSOP87E.sun',
    'vsop87.f',
    'ReadMe',
  ]) {
    items.push({ rel: `vsop87/${f}`, urls: viz('VI/81', f) });
  }
  // ELP2000-82B
  for (let i = 1; i <= 36; i++)
    items.push({ rel: `elp82b/ELP${i}`, urls: viz('VI/79', `ELP${i}`) });
  for (const f of ['elp82b.f.gz', 'example.f.gz', 'ReadMe'])
    items.push({ rel: `elp82b/${f}`, urls: viz('VI/79', f) });
  // ERFA（章动、岁差、测试向量）
  for (const f of [
    'nut00a.c',
    'nut06a.c',
    'pfw06.c',
    'obl06.c',
    'fw2m.c',
    'pnm06a.c',
    'fal03.c',
    'faf03.c',
    'faom03.c',
    'fapa03.c',
    'fame03.c',
    'fave03.c',
    'fae03.c',
    'fama03.c',
    'faju03.c',
    'fasa03.c',
    'faur03.c',
    'gmst82.c',
    'gst06a.c',
    'eqeq94.c',
    'era00.c',
    'c2i06a.c',
    's06.c',
    'eo06a.c',
    'bi00.c',
    'bpn2xy.c',
    'c2ixys.c',
    'eors.c',
    'gst06.c',
    'gmst06.c',
    'ab.c',
    'rx.c',
    'rz.c',
    't_erfa_c.c',
  ]) {
    items.push({ rel: `erfa/${f}`, urls: raw('liberfa/erfa', ERFA_SHA, `src/${f}`) });
  }
  items.push({ rel: 'erfa/LICENSE', urls: raw('liberfa/erfa', ERFA_SHA, 'LICENSE') });
  // IERS
  items.push({
    rel: 'iers/finals2000A.all',
    urls: [
      'https://maia.usno.navy.mil/ser7/finals2000A.all',
      'https://datacenter.iers.org/data/9/finals2000A.all',
    ],
  });
  // Stellarium sky cultures
  const st = (f: string): FetchItem => ({
    rel: `stellarium/${f}`,
    urls: raw('Stellarium/stellarium', STELLARIUM_SHA, `skycultures/${f}`),
  });
  items.push(
    st('modern_iau/index.json'),
    st('modern_iau/description.md'),
    st('chinese/index.json'),
    st('chinese/description.md'),
    st('common_star_names.fab'),
  );

  return items;
}

/** 读取本地原始文件用的绝对路径。 */
export function rawPath(rel: string): string {
  return `${RAW_DIR}/${rel}`;
}
