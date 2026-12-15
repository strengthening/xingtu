// 星空“静态”内容：恒星名称、西方 88 星座连线、中国传统星官（三垣二十八宿）连线 → data/build/web/sky/
//
//   pnpm data:sky
//
// 输入（data/raw）：
//   stellarium/common_star_names.fab   IAU 恒星专名（HIP → 名），Stellarium 整理，CC BY-SA 4.0
//   stellarium/modern_iau/index.json   Stellarium 星空文化 “Modern (IAU)”：88 星座连线（HIP 链），CC BY-SA 4.0
//   stellarium/chinese/index.json      Stellarium 星空文化 “Chinese”：312 星官连线、中文星名、二十八宿距星，CC BY-SA 4.0
//   bsc5/catalog.gz                    Yale BSC-5：拜耳/弗拉姆斯蒂德编号、HR/HD/SAO、光谱型（按位置匹配到 HIP）
//   hipparcos/hip2.dat.gz              连线与命名恒星的备用位置（个别恒星不在 Tycho-2/Hipparcos-2 主表中）
//
// 输出：
//   names.json                  { stars: { [hip]: { iau?, zh?, pinyin?, bayer?, flamsteed?, hr?, hd?, spectral?, constellation } } }
//   constellations-western.json { constellations: [{ id, abbrev, name, nameZh, lines: [[hip…]] }] }
//   constellations-chinese.json { constellations: [{ id, name, pinyin, english, lines: [[hip…]] }], lunarMansions: [{ name, pinyin, english, hip }] }
//   line-stars.json             { [hip]: [raDeg, decDeg, mag] }，被连线或名称引用的全部恒星的历元位置（J1991.25）
//
// 这些素材是 CC BY-SA 4.0 的演绎数据，不受本项目代码的 MIT 许可覆盖；网页与 README 都会注明出处。

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { RAW_DIR, WEB_DATA_DIR, formatBytes, formatDuration, formatInt } from './lib/paths.ts';
import { field, readCatalog, readTextLines } from './lib/catalog-io.ts';
import { loadBsc5, matchBscToHip } from './lib/bright-stars.ts';

const OUT_DIR = `${WEB_DATA_DIR}/sky`;
const RAD = 180 / Math.PI;

interface HipStar {
  ra: number;
  dec: number;
  pmRa: number;
  pmDec: number;
  mag: number | null;
}

interface StarName {
  iau?: string;
  zh?: string;
  pinyin?: string;
  /** 拜耳编号，如 “α CMa”、“π1 Cyg” */
  bayer?: string;
  flamsteed?: number;
  hr?: number;
  hd?: number;
  spectral?: string;
  /** 日心视向速度（km/s，BSC-5） */
  rv?: number;
  /** IAU 星座缩写（来自 BSC-5 的拜耳/弗拉姆斯蒂德编号） */
  constellation?: string;
}

interface WesternConstellation {
  id: string;
  lines: number[][];
  common_name: { native?: string; english?: string; byname?: string; context?: string } | string;
}

interface ChineseConstellation {
  id: string;
  lines: Array<Array<number | string>>;
  common_name: { native?: string; english?: string; pronounce?: string; context?: string };
}

interface ChineseCulture {
  constellations: ChineseConstellation[];
  common_names: Record<string, Array<{ native: string; english: string; pronounce?: string }>>;
  lunar_system: {
    names: Array<{ native: string; english: string; pronounce: string }>;
    defining_stars: number[];
  };
}

/** 88 星座的中文名（IAU 88 constellations）。 */
const WESTERN_ZH: Record<string, string> = {
  And: '仙女座',
  Ant: '唧筒座',
  Aps: '天燕座',
  Aqr: '宝瓶座',
  Aql: '天鹰座',
  Ara: '天坛座',
  Ari: '白羊座',
  Aur: '御夫座',
  Boo: '牧夫座',
  Cae: '雕具座',
  Cam: '鹿豹座',
  Cnc: '巨蟹座',
  CVn: '猎犬座',
  CMa: '大犬座',
  CMi: '小犬座',
  Cap: '摩羯座',
  Car: '船底座',
  Cas: '仙后座',
  Cen: '半人马座',
  Cep: '仙王座',
  Cet: '鲸鱼座',
  Cha: '蝘蜓座',
  Cir: '圆规座',
  Col: '天鸽座',
  Com: '后发座',
  CrA: '南冕座',
  CrB: '北冕座',
  Crv: '乌鸦座',
  Crt: '巨爵座',
  Cru: '南十字座',
  Cyg: '天鹅座',
  Del: '海豚座',
  Dor: '剑鱼座',
  Dra: '天龙座',
  Equ: '小马座',
  Eri: '波江座',
  For: '天炉座',
  Gem: '双子座',
  Gru: '天鹤座',
  Her: '武仙座',
  Hor: '时钟座',
  Hya: '长蛇座',
  Hyi: '水蛇座',
  Ind: '印第安座',
  Lac: '蝎虎座',
  Leo: '狮子座',
  LMi: '小狮座',
  Lep: '天兔座',
  Lib: '天秤座',
  Lup: '豺狼座',
  Lyn: '天猫座',
  Lyr: '天琴座',
  Men: '山案座',
  Mic: '显微镜座',
  Mon: '麒麟座',
  Mus: '苍蝇座',
  Nor: '矩尺座',
  Oct: '南极座',
  Oph: '蛇夫座',
  Ori: '猎户座',
  Pav: '孔雀座',
  Peg: '飞马座',
  Per: '英仙座',
  Phe: '凤凰座',
  Pic: '绘架座',
  Psc: '双鱼座',
  PsA: '南鱼座',
  Pup: '船尾座',
  Pyx: '罗盘座',
  Ret: '网罟座',
  Sge: '天箭座',
  Sgr: '人马座',
  Sco: '天蝎座',
  Scl: '玉夫座',
  Sct: '盾牌座',
  Ser: '巨蛇座',
  Sex: '六分仪座',
  Tau: '金牛座',
  Tel: '望远镜座',
  Tri: '三角座',
  TrA: '南三角座',
  Tuc: '杜鹃座',
  UMa: '大熊座',
  UMi: '小熊座',
  Vel: '船帆座',
  Vir: '室女座',
  Vol: '飞鱼座',
  Vul: '狐狸座',
};

/** BSC-5 的希腊字母缩写 → 希腊字母。 */
const GREEK: Record<string, string> = {
  Alp: 'α',
  Bet: 'β',
  Gam: 'γ',
  Del: 'δ',
  Eps: 'ε',
  Zet: 'ζ',
  Eta: 'η',
  The: 'θ',
  Iot: 'ι',
  Kap: 'κ',
  Lam: 'λ',
  Mu: 'μ',
  Nu: 'ν',
  Xi: 'ξ',
  Omi: 'ο',
  Pi: 'π',
  Rho: 'ρ',
  Sig: 'σ',
  Tau: 'τ',
  Ups: 'υ',
  Phi: 'φ',
  Chi: 'χ',
  Psi: 'ψ',
  Ome: 'ω',
};
const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/** 解析 BSC-5 的 Name 字段（如 “9Alp CMa”、“74Psi1Psc”、“33 Psc”）。返回 null 表示不是拜耳/弗拉姆斯蒂德编号。 */
function parseBscName(
  name: string,
): { bayer: string | null; flamsteed: number | null; constellation: string } | null {
  const s = name.replace(/\s+/g, '');
  if (s.length === 0) return null;
  // 希腊缩写固定为三字母（可带一个上标数字），其后是星座缩写；只按弗拉姆斯蒂德编号命名的星没有希腊字母
  const greekMatch = /^(\d*)((?:[A-Z][a-z]{2})\d?)([A-Z][a-zA-Z]{1,3})$/.exec(s);
  if (greekMatch) {
    const greek = greekMatch[2]!.slice(0, 3);
    if (GREEK[greek]) {
      const sup = greekMatch[2]!.slice(3);
      return {
        bayer: GREEK[greek]! + (sup ? (SUPERSCRIPT[Number(sup)] ?? sup) : '') + ' ' + greekMatch[3],
        flamsteed: greekMatch[1] ? Number(greekMatch[1]) : null,
        constellation: greekMatch[3]!,
      };
    }
  }
  const flam = /^(\d+)([A-Z][a-zA-Z]{1,3})$/.exec(s);
  if (flam) return { bayer: null, flamsteed: Number(flam[1]), constellation: flam[2]! };
  return null;
}

async function main(): Promise<void> {
  const started = Date.now();
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  // Hipparcos-2：连线与命名恒星的备用位置
  const hip = await readCatalog<number, HipStar>(`${RAW_DIR}/hipparcos/hip2.dat.gz`, (line) => {
    const ra = field(line.slice(15, 28));
    const dec = field(line.slice(29, 42));
    const id = field(line.slice(0, 6));
    if (ra === null || dec === null || id === null) return null;
    return {
      key: id,
      value: {
        ra,
        dec,
        pmRa: field(line.slice(51, 59)) ?? 0,
        pmDec: field(line.slice(60, 68)) ?? 0,
        mag: field(line.slice(129, 136)),
      },
    };
  });

  // ---- 名称 ----
  const names = new Map<number, StarName>();
  const nameOf = (id: number): StarName => {
    let n = names.get(id);
    if (!n) {
      n = {};
      names.set(id, n);
    }
    return n;
  };
  for await (const line of readTextLines(`${RAW_DIR}/stellarium/common_star_names.fab`)) {
    const m = /^\s*(\d+)\|_?\("(.*)"\)/.exec(line);
    if (!m) continue;
    nameOf(Number(m[1])).iau = m[2];
  }
  const western = JSON.parse(
    readFileSync(`${RAW_DIR}/stellarium/modern_iau/index.json`, 'utf8'),
  ) as {
    constellations: WesternConstellation[];
  };
  const chinese = JSON.parse(
    readFileSync(`${RAW_DIR}/stellarium/chinese/index.json`, 'utf8'),
  ) as ChineseCulture;
  for (const [key, list] of Object.entries(chinese.common_names)) {
    const m = /^HIP (\d+)$/.exec(key);
    if (!m || list.length === 0) continue;
    const entry = nameOf(Number(m[1]));
    entry.zh = list[0]!.native;
    entry.pinyin = list[0]!.pronounce;
  }
  // BSC-5：拜耳/弗拉姆斯蒂德编号、HR/HD、光谱型（按位置匹配到 HIP 星）
  const bsc = await loadBsc5();
  const positions = new Map<number, { ra: number; dec: number; pmRa: number; pmDec: number }>();
  for (const [id, h] of hip) positions.set(id, h);
  const matched = matchBscToHip(bsc, positions);
  let bayerCount = 0;
  for (const [hipId, { bsc: b }] of matched) {
    const parsed = parseBscName(b.name);
    if (!parsed) continue; // 非恒星条目（M31、NOVA 1572 等）与未编号的星
    const entry = nameOf(hipId);
    if (parsed.bayer) {
      entry.bayer = parsed.bayer;
      bayerCount++;
    }
    if (parsed.flamsteed !== null) entry.flamsteed = parsed.flamsteed;
    entry.hr = b.hr;
    entry.hd = b.hd ?? undefined;
    entry.spectral = b.spectral ?? undefined;
    if (b.radialVelocity !== null && Math.abs(b.radialVelocity) < 1000) entry.rv = b.radialVelocity;
    entry.constellation = parsed.constellation;
  }

  // ---- 星座连线 ----
  const hipsOf = (lines: number[][]): number[] => lines.flat();
  const westernOut = western.constellations.map((c) => {
    const abbrev = c.id.slice(c.id.lastIndexOf(' ') + 1);
    return {
      abbrev,
      name:
        typeof c.common_name === 'string'
          ? c.common_name
          : (c.common_name.english ?? c.common_name.native ?? abbrev),
      nameZh: WESTERN_ZH[abbrev] ?? abbrev,
      lines: c.lines,
    };
  });
  const chineseOut = chinese.constellations.map((c) => ({
    id: c.id.slice(c.id.lastIndexOf(' ') + 1),
    name: c.common_name.native ?? c.id,
    pinyin: c.common_name.pronounce ?? '',
    english: c.common_name.english ?? '',
    lines: c.lines
      // 非恒星的顶点（星团等）处断开连线
      .map((chain) => {
        const runs: number[][] = [];
        let run: number[] = [];
        for (const v of chain) {
          if (typeof v === 'number') run.push(v);
          else if (run.length > 0) {
            runs.push(run);
            run = [];
          }
        }
        if (run.length > 0) runs.push(run);
        return runs;
      })
      .flat()
      .filter((run) => run.length >= 2),
  }));
  const mansions = chinese.lunar_system.names.map((n, i) => ({
    name: n.native,
    pinyin: n.pronounce,
    english: n.english,
    hip: chinese.lunar_system.defining_stars[i] ?? 0,
  }));

  // ---- 被引用恒星的位置 ----
  const referenced = new Set<number>();
  for (const c of westernOut) for (const h of hipsOf(c.lines)) referenced.add(h);
  for (const c of chineseOut) for (const h of hipsOf(c.lines)) referenced.add(h);
  for (const m of mansions) if (m.hip) referenced.add(m.hip);
  for (const id of names.keys()) referenced.add(id);
  let missing = 0;
  const lineStars: Record<string, [number, number, number | null]> = {};
  for (const id of [...referenced].sort((a, b) => a - b)) {
    const h = hip.get(id);
    if (!h) {
      missing++;
      continue;
    }
    lineStars[String(id)] = [h.ra * RAD, h.dec * RAD, h.mag];
  }

  const namesJson: Record<string, StarName> = {};
  for (const [id, n] of [...names].sort((a, b) => a[0] - b[0])) namesJson[String(id)] = n;
  const write = (file: string, data: unknown): number => {
    const text = JSON.stringify(data);
    writeFileSync(`${OUT_DIR}/${file}`, text);
    return text.length;
  };
  const bytesNames = write('names.json', { format: 'xingtu-sky/1', stars: namesJson });
  const bytesWest = write('constellations-western.json', {
    format: 'xingtu-sky/1',
    constellations: westernOut,
  });
  const bytesZh = write('constellations-chinese.json', {
    format: 'xingtu-sky/1',
    constellations: chineseOut,
    lunarMansions: mansions,
  });
  const bytesLines = write('line-stars.json', {
    format: 'xingtu-sky/1',
    epoch: 1991.25,
    stars: lineStars,
  });
  write('manifest.json', {
    format: 'xingtu-sky/1',
    generated: new Date().toISOString(),
    counts: {
      namedStars: names.size,
      iauNames: [...names.values()].filter((n) => n.iau).length,
      chineseNames: [...names.values()].filter((n) => n.zh).length,
      bayerDesignations: bayerCount,
      westernConstellations: westernOut.length,
      westernLines: westernOut.reduce((s, c) => s + c.lines.length, 0),
      chineseConstellations: chineseOut.length,
      chineseLines: chineseOut.reduce((s, c) => s + c.lines.length, 0),
      lunarMansions: mansions.length,
      lineStars: Object.keys(lineStars).length,
      lineStarsMissing: missing,
    },
    bytes: { names: bytesNames, western: bytesWest, chinese: bytesZh, lineStars: bytesLines },
    sources: ['starnames', 'skyculture-west', 'skyculture-cn', 'bsc5', 'hip2'],
  });

  const c = {
    named: names.size,
    iau: [...names.values()].filter((n) => n.iau).length,
    zh: [...names.values()].filter((n) => n.zh).length,
    bayer: bayerCount,
    wLines: westernOut.reduce((s, x) => s + x.lines.length, 0),
    cLines: chineseOut.reduce((s, x) => s + x.lines.length, 0),
  };
  console.log(
    `命名恒星 ${formatInt(c.named)} 颗（IAU 专名 ${c.iau}，中文名 ${c.zh}，拜耳编号 ${c.bayer}）；` +
      `西方星座 ${westernOut.length} 个 / ${c.wLines} 条连线；星官 ${chineseOut.length} 个 / ${c.cLines} 条连线；二十八宿 ${mansions.length}`,
  );
  console.log(
    `连线恒星备用位置 ${formatInt(Object.keys(lineStars).length)} 颗（${missing} 颗无 Hipparcos 位置）`,
  );
  console.log(
    `✓ 星空素材生成完毕：${formatBytes(bytesNames + bytesWest + bytesZh + bytesLines)}，耗时 ${formatDuration(Date.now() - started)}`,
  );
}

await main();
