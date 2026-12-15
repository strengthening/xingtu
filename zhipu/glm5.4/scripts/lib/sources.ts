// 全项目唯一的“数据来源与许可证”清单。
//
// README 与网页里的「数据来源」面板都从这里生成（scripts/build-sky.ts 会把它
// 写成 data/build/web/sources.json），避免两处说法不一致。
// 每个条目的许可条款都逐条核对过原始发布页面，见 licenseUrl。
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

export interface DataSource {
  id: string;
  /** 用途（中文，给界面看） */
  purpose: string;
  title: string;
  provider: string;
  url: string;
  license: string;
  licenseUrl?: string;
  copyright: string;
  citation: string;
  note?: string;
}

export const DATA_SOURCES: DataSource[] = [
  {
    id: 'tycho2',
    purpose: '主星表（约 254 万颗恒星：位置、自行、BT/VT 测光）',
    title: 'Tycho-2 Catalogue (CDS I/259)',
    provider: 'ESA Hipparcos mission / CDS VizieR',
    url: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/I/259',
    license: '公开数据（CDS 发布；无独立开源许可，使用须注明出处）',
    licenseUrl: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/I/259',
    copyright: 'Høg et al. / ESA / CDS',
    citation:
      'Høg E., Fabricius C., Makarov V.V., Urban S., Corbin T., Wycoff G., Bastian U., Schwekendiek P., Wicenec A., 2000, A&A 355, L27 (Tycho-2)',
  },
  {
    id: 'hip2',
    purpose: '亮星补充与全部命名恒星的精密天测（视差、自行、B−V）',
    title: 'Hipparcos, the New Reduction (van Leeuwen 2007, CDS I/311)',
    provider: 'F. van Leeuwen / CDS VizieR',
    url: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/I/311',
    license: '公开数据（CDS 发布；无独立开源许可，使用须注明出处）',
    licenseUrl: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/I/311',
    copyright: 'F. van Leeuwen / ESA / CDS',
    citation: 'van Leeuwen F., 2007, A&A 474, 653 (Hipparcos new reduction)',
  },
  {
    id: 'bsc5',
    purpose: '亮星的拜耳/弗拉姆斯蒂德编号、光谱型、HR/HD 编号',
    title: 'Catalogue of Bright Stars, 5th ed. (CDS V/50)',
    provider: 'D. Hoffleit & C. Jaschek / CDS VizieR',
    url: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/V/50',
    license: '公开数据（CDS 发布；无独立开源许可，使用须注明出处）',
    licenseUrl: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/V/50',
    copyright: 'Hoffleit & Jaschek / CDS',
    citation: 'Hoffleit D., Jaschek C., 1991, “The Bright Star Catalogue”, 5th rev. ed.',
  },
  {
    id: 'skyculture-west',
    purpose: '西方 88 星座连线与星座名',
    title: 'Stellarium Sky Culture “Modern (IAU)”',
    provider: 'Stellarium team',
    url: 'https://github.com/Stellarium/stellarium/tree/master/skycultures/modern_iau',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    copyright:
      "Stellarium's team（星座图形与 Sky & Telescope 合作：R. Sinnott、R. Fienberg、A. MacRobert）",
    citation: 'Stellarium sky cultures, “Modern (IAU)”, CC BY-SA 4.0',
    note: '星座连线数据为 CC BY-SA 4.0 的演绎素材，不受本项目代码的 MIT 许可覆盖。',
  },
  {
    id: 'skyculture-cn',
    purpose: '中国传统星官（300 星官，含三垣二十八宿）与中文星名',
    title: 'Stellarium Sky Culture “Chinese”（中国传统星官）',
    provider: 'Stellarium（Karrie Berglund / Sun Shuwei 贡献）',
    url: 'https://github.com/Stellarium/stellarium/tree/master/skycultures/chinese',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    copyright: 'Stellarium sky cultures 贡献者（K. Berglund, Digitalis；Sun Shuwei）',
    citation:
      'Stellarium sky cultures, “Chinese”，CC BY-SA 4.0；星官与星名依据《仪象考成》《仪象考成续编》及伊世同《中西对照恒星图表 1950.0》',
    note: '星官数据为 CC BY-SA 4.0 的演绎素材，不受本项目代码的 MIT 许可覆盖。',
  },
  {
    id: 'starnames',
    purpose: 'IAU 恒星专名',
    title: 'IAU Star Names（经 Stellarium common_star_names.fab 整理）',
    provider: 'IAU WGSN / Stellarium',
    url: 'https://www.iau.org/public/themes/naming_stars/',
    license: 'CC BY-SA 4.0（Stellarium 数据文件）',
    licenseUrl: 'https://github.com/Stellarium/stellarium/blob/master/skycultures/README.md',
    copyright: 'Stellarium team',
    citation: 'IAU Catalog of Star Names (WG on Star Names); Stellarium sky cultures',
  },
  {
    id: 'vsop87',
    purpose: '行星与地球日心位置（截断系数表，随源码提交）',
    title: 'VSOP87 planetary theory (CDS VI/81)',
    provider: 'P. Bretagnon, G. Francou (Bureau des Longitudes) / CDS',
    url: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/VI/81',
    license: '公开数据（CDS 发布；无独立开源许可，使用须注明出处）',
    licenseUrl: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/VI/81',
    copyright: 'Bretagnon & Francou / IMCCE / CDS',
    citation: 'Bretagnon P., Francou G., 1988, A&A 202, 309 (VSOP87)',
  },
  {
    id: 'elp82b',
    purpose: '月球位置（截断系数表，随源码提交）',
    title: 'ELP2000-82B lunar theory (CDS VI/79)',
    provider: 'M. Chapront-Touzé, J. Chapront (Bureau des Longitudes) / CDS',
    url: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/VI/79',
    license: '公开数据（CDS 发布；无独立开源许可，使用须注明出处）',
    licenseUrl: 'https://cdsarc.cds.unistra.fr/viz-bin/cat/VI/79',
    copyright: 'Chapront-Touzé & Chapront / IMCCE / CDS',
    citation: 'Chapront-Touzé M., Chapront J., 1983, A&A 124, 50；1988, A&A 190, 342 (ELP2000-82)',
  },
  {
    id: 'erfa',
    purpose: 'IAU 2000A/2006 岁差章动系数与官方测试向量（截断系数表，随源码提交）',
    title: 'ERFA (Essential Routines for Fundamental Astronomy)',
    provider: 'NumFOCUS / IAU SOFA',
    url: 'https://github.com/liberfa/erfa',
    license: 'BSD-3-Clause',
    licenseUrl: 'https://github.com/liberfa/erfa/blob/master/LICENSE',
    copyright: 'Copyright (C) 2013-2021 NumFOCUS Foundation; derived from IAU SOFA',
    citation: 'SOFA: Standards of Fundamental Astronomy; ERFA library',
  },
  {
    id: 'healpix',
    purpose: '天球分块方案（HEALPix 嵌套索引）',
    title: 'HEALPix（算法）；几何公式参考 Astrometry.net',
    provider: 'K. M. Górski et al.；Astrometry.net',
    url: 'https://healpix.jpl.nasa.gov/',
    license: '算法为公开文献；参考实现 Astrometry.net 为 BSD-3-Clause',
    licenseUrl: 'https://github.com/astrometry/astrometry.net/blob/master/LICENSE',
    copyright: 'Górski et al.；Astrometry.net (D. Lang et al.)',
    citation:
      'Górski K.M., Hivon E., Banday A.J., Wandelt B.D., Hansen F.K., Reinecke M., Bartelmann M., 2005, ApJ 622, 759',
  },
  {
    id: 'iers',
    purpose: 'UT1−UTC 与闰秒（地球定向参数，随源码提交的精简表）',
    title: 'IERS finals2000A（USNO / IERS Earth Orientation Data）',
    provider: 'International Earth Rotation and Reference Systems Service',
    url: 'https://www.iers.org/IERS/EN/DataProducts/EarthOrientationData/eop.html',
    license: '公开数据（IERS 数据可自由使用，须注明 IERS）',
    licenseUrl: 'https://www.iers.org/IERS/EN/AboutIERS/About.html',
    copyright: 'IERS Central Bureau / USNO',
    citation: 'IERS Conventions (2010), IERS Technical Note No. 36; IERS Earth Orientation Data',
  },
  {
    id: 'hips-dss2',
    purpose: '全天巡天背景图像（HiPS，运行时从 CDS 在线加载）',
    title: 'DSS colored（Digitized Sky Survey 2 彩色合成 HiPS）',
    provider: 'CDS Strasbourg；原图来自 STScI/NASA',
    url: 'https://alasky.cds.unistra.fr/DSS/DSSColor/',
    license:
      'HiPS: ODbL-1.0；原始数字巡天图像 © STScI/AURA 等机构，限非商业研究与教育使用并注明出处',
    licenseUrl: 'http://archive.stsci.edu/dss/copyright.html',
    copyright: 'Digitized Sky Survey – STScI/NASA；彩色合成与 HiPS：CNRS/Unistra (CDS)',
    citation:
      'The Digitized Sky Surveys were produced at the Space Telescope Science Institute under U.S. Government grant NAG W-2166, based on photographic data from the Oschin Schmidt Telescope (Palomar Mountain) and the UK Schmidt Telescope (AAO/ROE). HiPS: Oberto A., Fernique P. (CDS)',
  },
  {
    id: 'hips-ps1',
    purpose: '高分辨率光学巡天背景（HiPS，δ > −30°，运行时从 CDS 在线加载）',
    title: 'Pan-STARRS DR1 color (g + z 合成 HiPS)',
    provider: 'CDS Strasbourg；图像来自 PS1 Science Consortium（MAST/STScI）',
    url: 'https://alasky.cds.unistra.fr/Pan-STARRS/DR1/color-z-zg-g/',
    license: 'HiPS: ODbL-1.0；图像 © PS1 Science Consortium，见版权页',
    licenseUrl: 'http://panstarrs.stsci.edu/',
    copyright: 'Pan-STARRS1 Science Consortium; HiPS: T. Boch (CDS)',
    citation:
      'The Pan-STARRS1 Surveys (PS1) have been made possible through contributions of the Institute for Astronomy, the University of Hawaii, the Pan-STARRS Project Office, the Max-Planck Society and its participating institutes, MPIA, MPE, Johns Hopkins University, Durham University, University of Edinburgh, Queen’s University Belfast, Harvard-Smithsonian Center for Astrophysics, and the Telescope Data Center, the National Supercomputing Center of Taiwan, and the Space Telescope Science Institute under NASA Grant NNX08AR22G. Chambers K.C. et al., 2016, arXiv:1612.05560',
  },
];

/** 下载清单：相对 data/raw 的路径 + 候选 URL（按顺序回退）。 */
export interface FetchItem {
  rel: string;
  urls: string[];
  expectedBytes?: number;
}

const viz = (cat: string, file: string): string[] =>
  VIZIER_MIRRORS.map((m) => `${m}${cat}/${file}`);
const raw = (repo: string, sha: string, file: string): string[] => [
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
