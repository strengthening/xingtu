// 从 ERFA 源码（BSD-3）里机械地抽取：
//   • 基本辐角与岁差角的多项式系数
//   • IAU 2000A 章动序列表（截断到给定阈值）
//   • 官方测试向量（t_erfa_c.c 里的 vvd(...) 调用）
// 这样运行时用的系数不经过人手抄写。
import { readFileSync } from 'node:fs';
import { findAssignment, parsePolynomial, type Poly, stripComments } from './cpoly.ts';

/** 取出函数体（第一个顶格 “{” 到配对的顶格 “}”）。 */
export function functionBody(file: string, fn: string): string {
  const src = stripComments(readFileSync(file, 'utf8'));
  const sig = new RegExp(`\\b${fn}\\s*\\(`).exec(src);
  if (!sig) throw new Error(`${file} 中找不到函数 ${fn}`);
  const open = src.indexOf('{', sig.index);
  const close = src.indexOf('\n}', open);
  return src.slice(open + 1, close);
}

function assignmentPoly(file: string, fn: string, lhs: string): Poly {
  return parsePolynomial(findAssignment(functionBody(file, fn), lhs));
}

export interface FundamentalArgs {
  /** 月球平近点角（IERS 2003），弧度 */
  l: Poly;
  /** 太阳平近点角（MHB2000），弧度 */
  lp: Poly;
  /** 月球平黄经减升交点平黄经（IERS 2003），弧度 */
  f: Poly;
  /** 月日平距角（MHB2000），弧度 */
  d: Poly;
  /** 月球升交点平黄经（IERS 2003），弧度 */
  om: Poly;
  /** 黄经总岁差（IERS 2003），弧度 */
  apa: Poly;
  /** 行星平黄经：水星…天王星（IERS 2003）与海王星（MHB2000），弧度 */
  me: Poly;
  ve: Poly;
  ea: Poly;
  ma: Poly;
  ju: Poly;
  sa: Poly;
  ur: Poly;
  ne: Poly;
}

export function parseFundamentalArgs(erfaDir: string): FundamentalArgs {
  const nut = `${erfaDir}/nut00a.c`;
  return {
    l: assignmentPoly(`${erfaDir}/fal03.c`, 'eraFal03', 'a'),
    lp: assignmentPoly(nut, 'eraNut00a', 'elp'),
    f: assignmentPoly(`${erfaDir}/faf03.c`, 'eraFaf03', 'a'),
    d: assignmentPoly(nut, 'eraNut00a', 'd'),
    om: assignmentPoly(`${erfaDir}/faom03.c`, 'eraFaom03', 'a'),
    apa: assignmentPoly(`${erfaDir}/fapa03.c`, 'eraFapa03', 'a'),
    me: assignmentPoly(`${erfaDir}/fame03.c`, 'eraFame03', 'a'),
    ve: assignmentPoly(`${erfaDir}/fave03.c`, 'eraFave03', 'a'),
    ea: assignmentPoly(`${erfaDir}/fae03.c`, 'eraFae03', 'a'),
    ma: assignmentPoly(`${erfaDir}/fama03.c`, 'eraFama03', 'a'),
    ju: assignmentPoly(`${erfaDir}/faju03.c`, 'eraFaju03', 'a'),
    sa: assignmentPoly(`${erfaDir}/fasa03.c`, 'eraFasa03', 'a'),
    ur: assignmentPoly(`${erfaDir}/faur03.c`, 'eraFaur03', 'a'),
    ne: assignmentPoly(nut, 'eraNut00a', 'alne'),
  };
}

export interface FwAngles {
  gamb: Poly;
  phib: Poly;
  psib: Poly;
  epsa: Poly;
}

/** Fukushima-Williams 四个岁差角（IAU 2006），单位：角秒。 */
export function parseFwAngles(erfaDir: string): FwAngles {
  return {
    gamb: assignmentPoly(`${erfaDir}/pfw06.c`, 'eraPfw06', 'gamb'),
    phib: assignmentPoly(`${erfaDir}/pfw06.c`, 'eraPfw06', 'phib'),
    psib: assignmentPoly(`${erfaDir}/pfw06.c`, 'eraPfw06', 'psib'),
    epsa: assignmentPoly(`${erfaDir}/obl06.c`, 'eraObl06', 'eps0'),
  };
}

/** 抽取 from 之后、下一个 “};” 之前所有 “{ a, b, c … }” 形式的表行。 */
function extractRows(src: string, from: number): number[][] {
  const end = src.indexOf('};', from);
  if (end < 0) throw new Error('找不到表的结尾 “};”');
  const rows: number[][] = [];
  for (const m of src.slice(from, end).matchAll(/\{([^{}]*)\}/g)) {
    const nums = m[1]!
      .split(/[\s,]+/) // 前两行跨行书写，逗号后紧跟换行
      .filter((s) => s.length > 0)
      .map(Number);
    if (nums.some((x) => !Number.isFinite(x))) throw new Error(`表行解析失败：${m[1]}`);
    rows.push(nums);
  }
  return rows;
}

export interface NutationTables {
  /** 日月章动项，步长 11：nl nlp nf nd nom sp spt cp ce cet se（后 6 个单位 0.1 µas） */
  ls: Float64Array;
  /** 行星章动项，步长 17：nl nf nd nom me ve ea ma ju sa ur ne pa sp cp se ce */
  pl: Float64Array;
  keptLs: number;
  keptPl: number;
  totalLs: number;
  totalPl: number;
}

/** 章动序列的最小保留幅度（单位 0.1 µas，即 10 = 1 µas）。 */
export const NUT_MIN_AMPLITUDE = 0;

export function parseNutation(erfaDir: string, minAmp = NUT_MIN_AMPLITUDE): NutationTables {
  const src = readFileSync(`${erfaDir}/nut00a.c`, 'utf8');
  const lsStart = src.indexOf('} xls[] = {');
  const plStart = src.indexOf('} xpl[] = {');
  if (lsStart < 0 || plStart < 0) throw new Error('nut00a.c 中找不到 xls/xpl 表');
  const lsRows = extractRows(src, lsStart).filter((r) => r.length === 11);
  const plRows = extractRows(src, plStart).filter((r) => r.length === 17);
  if (lsRows.length !== 678 || plRows.length !== 687) {
    throw new Error(
      `章动表行数异常：xls=${lsRows.length}（应为 678），xpl=${plRows.length}（应为 687）`,
    );
  }
  const ls = lsRows.filter((r) => Math.max(...r.slice(5).map(Math.abs)) >= minAmp);
  const pl = plRows.filter((r) => Math.max(...r.slice(13).map(Math.abs)) >= minAmp);
  return {
    ls: new Float64Array(ls.flat()),
    pl: new Float64Array(pl.flat()),
    keptLs: ls.length,
    keptPl: pl.length,
    totalLs: lsRows.length,
    totalPl: plRows.length,
  };
}

export interface TestVector {
  /** ERFA 测试函数名（去掉前导 t_），如 pfw06 */
  fn: string;
  /** 测试体里第一个 eraXxx(...) 调用的数值参数（多数是 date1, date2[, ...]） */
  args: number[];
  /** 测试体里形如 x = 1.23; 的数值赋值（供带矩阵或向量参数的测试使用） */
  vars: Record<string, number>;
  cases: { label: string; expected: number; tol: number }[];
}

/** 需要用到的官方测试向量对应的测试函数。 */
export const WANTED_TESTS = [
  't_pfw06',
  't_obl06',
  't_nut06a',
  't_pnm06a',
  't_gmst82',
  't_era00',
  't_s06',
  't_eors',
  't_gst06a',
  't_fapa03',
  't_fal03',
  't_faf03',
  't_faom03',
  't_fame03',
  't_fave03',
  't_fae03',
  't_fama03',
  't_faju03',
  't_fasa03',
  't_faur03',
] as const;

export function parseTestVectors(erfaDir: string): TestVector[] {
  const src = stripComments(readFileSync(`${erfaDir}/t_erfa_c.c`, 'utf8'));
  const out: TestVector[] = [];
  for (const name of WANTED_TESTS) {
    const sig = new RegExp(`static void ${name}\\(int \\*status\\)`).exec(src);
    if (!sig) throw new Error(`t_erfa_c.c 中找不到 ${name}`);
    const open = src.indexOf('{', sig.index);
    const close = src.indexOf('\n}', open);
    const body = src.slice(open, close);
    // 被测函数的调用参数（先取第一个 eraXxx(...) 调用）
    const args: number[] = [];
    const call = /era\w+\(\s*([^()]*?)\s*\)/.exec(body);
    if (call) {
      for (const piece of call[1]!.split(',')) {
        const n = Number(piece.trim());
        if (piece.trim().length && Number.isFinite(n)) args.push(n);
      }
    }
    // 数值赋值，包括 rnpb[i][j] = ... 这类下标形式（记作 rnpb.i.j）
    const vars: Record<string, number> = {};
    for (const m of body.matchAll(
      /([A-Za-z_][A-Za-z_0-9]*)((?:\[\d+\])*)\s*=\s*(-?[\d.]+(?:e[+-]?\d+)?|-?[\d.]+e[+-]?\d+)\s*;/g,
    )) {
      const key = m[1] + m[2]!.replace(/\[(\d+)\]/g, '.$1');
      vars[key] = Number(m[3]);
    }
    const cases: TestVector['cases'] = [];
    const vvd = /vvd\(([\s\S]*?),\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*status\s*\)/g;
    for (const m of body.matchAll(vvd)) {
      // 第一个参数本身可能含逗号（如 eraObl06(2400000.5, 54388.0)），
      // 所以从右往左切出 expected、tol 两项。
      const inner = m[1]!;
      const tolStart = inner.lastIndexOf(',');
      const tol = Number(inner.slice(tolStart + 1));
      const expStart = inner.lastIndexOf(',', tolStart - 1);
      const expected = Number(inner.slice(expStart + 1, tolStart));
      if (!Number.isFinite(expected) || !Number.isFinite(tol)) {
        throw new Error(`${name}: vvd 断言解析失败：${inner}`);
      }
      cases.push({ label: m[3]!, expected, tol });
    }
    if (cases.length === 0) throw new Error(`${name} 中没有 vvd 断言`);
    out.push({ fn: name.slice(2), args, vars, cases });
  }
  return out;
}

export interface S06Tables {
  /** sp 多项式（6 个系数，单位 ″）：s+XY/2 的多项式部分 */
  sp: number[];
  /** s0..s4：各阶 t 的周期项，每行 10 个数 [8 个辐角系数, s, c]（″） */
  terms: Float64Array[];
}

/** 解析 s06.c 里 CIO 定位参数 s 的级数（Lambert & Mathis 2009；IAU 2006）。 */
export function parseS06(erfaDir: string): S06Tables {
  const src = stripComments(readFileSync(`${erfaDir}/s06.c`, 'utf8'));
  const spMatch = /static const double sp\[\]\s*=\s*\{([^}]*)\}/.exec(src);
  if (!spMatch) throw new Error('s06.c 中找不到 sp');
  const sp = spMatch[1]!
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((x) => Number.isFinite(x));
  if (sp.length !== 6) throw new Error(`s06.c 的 sp 应有 6 个系数，实际 ${sp.length}`);
  const terms: Float64Array[] = [];
  let total = 0;
  for (let k = 0; k <= 4; k++) {
    const head = new RegExp(`static const TERM s${k}\\[\\]\\s*=\\s*\\{`).exec(src);
    if (!head) throw new Error(`s06.c 中找不到 s${k}`);
    const end = src.indexOf('};', head.index + head[0].length);
    const rows: number[] = [];
    for (const m of src
      .slice(head.index + head[0].length, end)
      .matchAll(
        /\{\s*((?:-?\d+\s*,\s*){7}-?\d+)\s*\}\s*,\s*(-?[\d.e+-]+)\s*,\s*(-?[\d.e+-]+)\s*\}/g,
      )) {
      rows.push(...m[1]!.split(',').map((x) => Number(x.trim())), Number(m[2]), Number(m[3]));
    }
    if (rows.length === 0 || rows.length % 10 !== 0) throw new Error(`s06.c 的 s${k} 解析失败`);
    total += rows.length / 10;
    terms.push(Float64Array.from(rows));
  }
  const counts = [33, 3, 25, 4, 1];
  terms.forEach((t, k) => {
    if (t.length / 10 !== counts[k])
      throw new Error(`s06.c 的 s${k} 应有 ${counts[k]} 项，实际 ${t.length / 10}`);
  });
  if (total !== 66) throw new Error(`s06.c 级数应有 66 项，实际 ${total}`);
  return { sp, terms };
}
