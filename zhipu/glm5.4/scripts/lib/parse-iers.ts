// 解析 IERS finals2000A.all（USNO），得到 UT1−UTC 精简表并与闰秒表交叉核对。
import { readFileSync } from 'node:fs';

/**
 * 闰秒表：生效日（约化儒略日，UTC 00:00）→ 生效后的 TAI−UTC（秒）。
 * 与 IERS / IETF 时间尺度数据库一致；1972 年之前 UTC 的实现方式不同，不在此列。
 */
export const KNOWN_LEAP_SECONDS: ReadonlyArray<{ mjd: number; offset: number }> = [
  { mjd: 41317, offset: 10 }, // 1972-01-01
  { mjd: 41499, offset: 11 }, // 1972-07-01
  { mjd: 41683, offset: 12 }, // 1973-01-01
  { mjd: 42048, offset: 13 }, // 1974-01-01
  { mjd: 42413, offset: 14 }, // 1975-01-01
  { mjd: 42778, offset: 15 }, // 1976-01-01
  { mjd: 43144, offset: 16 }, // 1977-01-01
  { mjd: 43509, offset: 17 }, // 1978-01-01
  { mjd: 43874, offset: 18 }, // 1979-01-01
  { mjd: 44239, offset: 19 }, // 1980-01-01
  { mjd: 44786, offset: 20 }, // 1981-07-01
  { mjd: 45151, offset: 21 }, // 1982-07-01
  { mjd: 45516, offset: 22 }, // 1983-07-01
  { mjd: 46247, offset: 23 }, // 1985-07-01
  { mjd: 47161, offset: 24 }, // 1988-01-01
  { mjd: 47892, offset: 25 }, // 1990-01-01
  { mjd: 48257, offset: 26 }, // 1991-01-01
  { mjd: 48804, offset: 27 }, // 1992-07-01
  { mjd: 49169, offset: 28 }, // 1993-07-01
  { mjd: 49534, offset: 29 }, // 1994-07-01
  { mjd: 50083, offset: 30 }, // 1996-01-01
  { mjd: 50630, offset: 31 }, // 1997-07-01
  { mjd: 51179, offset: 32 }, // 1999-01-01
  { mjd: 53736, offset: 33 }, // 2006-01-01
  { mjd: 54832, offset: 34 }, // 2009-01-01
  { mjd: 56109, offset: 35 }, // 2012-07-01
  { mjd: 57204, offset: 36 }, // 2015-07-01
  { mjd: 57754, offset: 37 }, // 2017-01-01
];

export interface Ut1Sample {
  mjd: number;
  delta: number;
  /** true = IERS 最终值；false = 预报值 */
  final: boolean;
}

export interface PolarSample {
  mjd: number;
  /** 极移 x（角秒） */
  x: number;
  /** 极移 y（角秒） */
  y: number;
}

export interface IersParseResult {
  ut1: Ut1Sample[];
  /** 极移抽样（每 polarStep 天一条） */
  polar: PolarSample[];
  firstMjd: number;
  lastMjd: number;
  /** 每个 1973 年后的闰秒时刻 UT1−UTC 的跳变量（应 ≈ +1 s） */
  leapJumps: { mjd: number; jump: number }[];
}

/**
 * 解析 finals2000A.all 的数据行。
 *
 * 列布局（0 基，左闭右开）：
 *   0–6    年 月 日        6–16 MJD            16   标志
 *   18–27  x″              27–36 σx            37–46 y″             46–55 σy
 *   58–68  UT1−UTC（秒）   68–78 σ             79–86 LOD（毫秒）    86–93 σLOD   95 标志（I=最终，P=预报）
 *
 * UT1−UTC 以当天生效的 TAI−UTC 为准，所以每个闰秒时刻跳 +1 s
 * （这是本表与闰秒表交叉核对的依据）。
 *
 * @param stepBefore 2005 年前每隔多少天取一个样本
 * @param stepAfter  2005 年后每隔多少天取一个样本
 */
export function parseIersFinals(
  file: string,
  stepBefore = 10,
  stepAfter = 4,
  polarStep = 30,
): IersParseResult {
  const rows: (Ut1Sample & { x: number | null; y: number | null })[] = [];
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  for (const raw of lines) {
    if (raw.length < 96) continue; // 预报期末尾只有日期的空行
    const mjdText = raw.slice(6, 16).trim();
    const ut1Text = raw.slice(58, 68).trim();
    if (mjdText.length === 0 || ut1Text.length === 0) continue;
    const mjd = Number(mjdText);
    const delta = Number(ut1Text);
    if (!Number.isInteger(mjd) || !Number.isFinite(delta) || Math.abs(delta) > 1.2) {
      throw new Error(`IERS 数据行无法解析：${JSON.stringify(raw)}`);
    }
    const xText = raw.slice(18, 27).trim();
    const yText = raw.slice(37, 46).trim();
    rows.push({
      mjd,
      delta,
      final: raw[95] !== 'P',
      x: xText.length === 0 ? null : Number(xText),
      y: yText.length === 0 ? null : Number(yText),
    });
  }
  if (rows.length < 1000) throw new Error(`IERS 文件行数异常：${rows.length}`);
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]!.mjd !== rows[i - 1]!.mjd + 1) {
      throw new Error(`IERS 文件日期不连续：MJD ${rows[i - 1]!.mjd} → ${rows[i]!.mjd}`);
    }
  }

  // 与闰秒表交叉核对：闰秒当天 0 时 UT1−UTC 应跳变约 +1 s。
  const leapJumps: { mjd: number; jump: number }[] = [];
  for (const leap of KNOWN_LEAP_SECONDS) {
    const i = rows.findIndex((r) => r.mjd === leap.mjd);
    if (i <= 0) continue;
    leapJumps.push({ mjd: leap.mjd, jump: rows[i]!.delta - rows[i - 1]!.delta });
  }

  // 抽样：常规间隔，再加上每个闰秒时刻前后。
  // 闰秒当天放两个样本（先旧值、后新值），使插值在这里表现为阶跃而不是斜坡。
  // 常规抽样跳过闰秒当天与前一天，保证这两天的样本只来自闰秒补充，
  // 这样稳定排序后同一天的“旧值”一定排在“新值”之前。
  const leapMjds = new Set(KNOWN_LEAP_SECONDS.flatMap((l) => [l.mjd - 1, l.mjd]));
  const SPLIT_MJD = 53371; // 2005-01-01
  const ut1: Ut1Sample[] = [];
  let lastKept = -Infinity;
  for (const r of rows) {
    if (leapMjds.has(r.mjd)) continue;
    const step = r.mjd < SPLIT_MJD ? stepBefore : stepAfter;
    if (r.mjd - lastKept >= step) {
      ut1.push(r);
      lastKept = r.mjd;
    }
  }
  for (const leap of KNOWN_LEAP_SECONDS) {
    const i = rows.findIndex((r) => r.mjd === leap.mjd);
    if (i <= 0) continue;
    const before = rows[i - 1]!;
    ut1.push(before, { mjd: leap.mjd, delta: before.delta, final: before.final }, rows[i]!);
  }
  ut1.sort((x, y) => x.mjd - y.mjd); // 稳定排序：同一天的“旧值”仍在“新值”之前

  // 极移变化缓慢（周年 + 钱德勒摆动，幅度 ~0.1″），每 30 天取样一条做线性插值即可（误差 < 0.005″）
  const polar: PolarSample[] = [];
  let lastPolar = -Infinity;
  for (const r of rows) {
    if (r.x === null || r.y === null) continue;
    if (r.mjd - lastPolar >= polarStep || r === rows[rows.length - 1]) {
      polar.push({ mjd: r.mjd, x: r.x, y: r.y });
      lastPolar = r.mjd;
    }
  }
  return {
    ut1,
    polar,
    firstMjd: rows[0]!.mjd,
    lastMjd: rows[rows.length - 1]!.mjd,
    leapJumps,
  };
}
