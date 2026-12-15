// 生成运行时天文系数表 → src/astro/tables/*.ts
//
//   pnpm data:tables
//
// 输入（data/raw，由 fetch-data.ts 下载）：
//   ERFA 源码、VSOP87 序列、ELP2000-82B 数据、IERS finals2000A
// 输出（随源码提交的“算法常量”）：
//   tables/earthorientation.ts  岁差/章动基本辐角多项式、IAU 2000A 章动表、官方测试向量
//   tables/vsop87.ts            行星日心位置截断序列
//   tables/elp82b.ts            月球理论截断序列与常数
//   tables/eop.ts               闰秒表与 UT1−UTC 精简表
//
// 与星表、巡天图等大型数据不同，这些是算法常数：天文核心必须能在不联网、
// 不跑数据管线的全新克隆里独立做单元测试，所以它们随源码提交；
// 任何人都可以用本脚本从原始来源逐字节重新生成并核对。
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { path, RAW_DIR, TABLES_DIR, formatBytes, formatInt } from './lib/paths.ts';
import {
  parseFwAngles,
  parseFundamentalArgs,
  parseNutation,
  parseS06,
  parseTestVectors,
} from './lib/parse-erfa.ts';
import { BODY_NAMES, parseVsop87File } from './lib/parse-vsop87.ts';
import { ELP_CONSTANTS, parseElp82b } from './lib/parse-elp.ts';
import { KNOWN_LEAP_SECONDS, parseIersFinals } from './lib/parse-iers.ts';

// ---- 截断水平 -------------------------------------------------------------
/** VSOP87：T 的幂为 k 的项需满足 |A| ≥ VSOP_MIN_AMP / 3^k（AU），即 |T| = 3 千年时单项贡献 ≥ 1e-8 AU。 */
const VSOP_MIN_AMP = 1e-8;
/** ELP82B：与官方 Fortran 的 prec 同义。经纬度阈值 = prec·206264.8″，距离阈值 = prec·384747.98 km。 */
const ELP_PREC = 1e-8;

const t0 = Date.now();
const erfaDir = `${RAW_DIR}/erfa`;
const ARCSEC_PER_RAD = (180 / Math.PI) * 3600;

const banner =
  '// 本文件由 scripts/build-tables.ts 自动生成 —— 请勿手动修改。\n/* eslint-disable */\n// prettier-ignore\n';
const fmt = (x: number): string => (Object.is(x, -0) ? '0' : String(x));
const list = (xs: readonly number[]): string => `[${xs.map(fmt).join(', ')}]`;

function writeFile(name: string, body: string): void {
  mkdirSync(TABLES_DIR, { recursive: true });
  const file = path('src', 'astro', 'tables', name);
  writeFileSync(file, body);
  console.log(`  写入 ${name.padEnd(22)} ${formatBytes(statSync(file).size).padStart(10)}`);
}

/**
 * VSOP87 项的文字形式。按幅度保留“够用”的位数：幅度 A 的项，相位误差 δB 引起的位置误差
 * 约为 A·δB，只要 A·δB ≪ 1e-12 AU 即可，所以小幅度的项不必写出全部 17 位有效数字。
 */
function vsopLiteral(terms: Float64Array): string {
  const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
  const round = (x: number, decimals: number): number => {
    const f = 10 ** decimals;
    return Math.round(x * f) / f;
  };
  const parts: string[] = [];
  for (let i = 0; i < terms.length; i += 5) {
    const a = terms[i + 2]!;
    // e = ⌊log10 A⌋（A < 1 时为负）：要求 A·δB ≤ 1e-12 AU，即 B 保留 12 + e 位小数
    const e = Math.floor(Math.log10(Math.abs(a)));
    parts.push(
      String(terms[i]),
      String(terms[i + 1]),
      fmt(a),
      fmt(round(terms[i + 3]!, clamp(12 + e, 4, 15))),
      fmt(round(terms[i + 4]!, clamp(11 + e, 4, 14))),
    );
  }
  return `new Float64Array([${parts.join(',')}])`;
}

rmSync(TABLES_DIR, { recursive: true, force: true }); // 不让上一次生成的旧表混进来
console.log('生成天文系数表 …\n');

// ---------------------------------------------------------------------------
// 1. 岁差章动（ERFA）
// ---------------------------------------------------------------------------
{
  const args = parseFundamentalArgs(erfaDir);
  const fw = parseFwAngles(erfaDir);
  const nut = parseNutation(erfaDir);
  const s06 = parseS06(erfaDir);
  const vectors = parseTestVectors(erfaDir);
  const lines: string[] = [banner];
  lines.push('// 来源：ERFA（BSD-3-Clause）源码，由 scripts/lib/parse-erfa.ts 机械抽取。');
  lines.push('//   https://github.com/liberfa/erfa —— IAU 2006 岁差、IAU 2000A 章动。');
  lines.push('// 多项式系数按 t（TT 自 J2000 的儒略世纪数）升幂排列。', '');
  lines.push('// prettier-ignore');
  lines.push('export const ARG_POLYS = {');
  for (const [k, v] of Object.entries(args)) lines.push(`  ${k}: ${list(v)},`);
  lines.push('} satisfies Record<string, readonly number[]>;', '');
  lines.push('export const FW_POLYS = {');
  for (const [k, v] of Object.entries(fw)) lines.push(`  ${k}: ${list(v)},`);
  lines.push('} satisfies Record<string, readonly number[]>;', '');
  lines.push(
    'export const GMST82 = { a: 24110.54841, b: 8640184.812866, c: 0.093104, d: -6.2e-6 };',
  );
  lines.push(`export const NUT_LS = new Float64Array([${Array.from(nut.ls, fmt).join(',')}]);`);
  lines.push(`export const NUT_PL = new Float64Array([${Array.from(nut.pl, fmt).join(',')}]);`);
  lines.push(
    `export const NUT_INFO = ${JSON.stringify({
      unitUas: 0.1,
      totalLs: nut.totalLs,
      keptLs: nut.keptLs,
      totalPl: nut.totalPl,
      keptPl: nut.keptPl,
      dpsipi: 0.4697e-6,
      fj2: -2.7774e-6,
    })};`,
    '',
    '/** CIO 定位参数 s 的级数（IAU 2006）：sp 为 s+XY/2 的 6 个多项式系数（″），s0..s4 为各阶 t 的周期项，',
    '    每行 10 个数 [8 个辐角系数 l l′ F D Ω L_V L_E p_A, sin 系数, cos 系数]，单位 ″。 */',
    `export const S06 = { sp: ${list(s06.sp)}, terms: [${s06.terms.map((t) => `new Float64Array([${Array.from(t, fmt).join(',')}])`).join(', ')}] };`,
    '',
    'export interface ErfaTestVector {',
    '  fn: string;',
    '  args: number[];',
    '  vars: Record<string, number>;',
    '  cases: { label: string; expected: number; tol: number }[];',
    '}',
    '',
  );
  // 让测试向量保持可读：每条 case 一行
  lines.push('export const ERFA_TEST_VECTORS: readonly ErfaTestVector[] = [');
  for (const v of vectors) {
    lines.push(
      `  { fn: ${JSON.stringify(v.fn)}, args: ${list(v.args)}, vars: ${JSON.stringify(v.vars)}, cases: [`,
    );
    for (const c of v.cases) {
      lines.push(
        `    { label: ${JSON.stringify(c.label)}, expected: ${fmt(c.expected)}, tol: ${fmt(c.tol)} },`,
      );
    }
    lines.push('  ] },');
  }
  lines.push('];', '');
  writeFile('earthorientation.ts', lines.join('\n'));
  console.log(
    `  IAU 2000A 章动表：日月项保留 ${nut.keptLs}/${nut.totalLs}，行星项保留 ${nut.keptPl}/${nut.totalPl}` +
      `（全部保留）；CIO 定位参数级数 66 项；测试向量 ${vectors.length} 组`,
  );
}

// ---------------------------------------------------------------------------
// 2. VSOP87
// ---------------------------------------------------------------------------
{
  const minAmp = [0, 1, 2, 3, 4, 5].map((k) => VSOP_MIN_AMP / 3 ** k);
  const lines: string[] = [banner];
  lines.push(
    '// 来源：VSOP87（Bretagnon & Francou 1988，CDS VI/81），由 scripts/lib/parse-vsop87.ts 截断。',
  );
  lines.push(
    '// 每行 5 个数：[变量 1..3 = x/y/z, T 的幂, A, B, C]，变量 = Σ T^k Σ A·cos(B + C·T)。',
  );
  lines.push('// 日心日动黄道 J2000（VSOP87A，单位 AU）；sun 为质心系（VSOP87E）。', '');
  lines.push('// prettier-ignore');
  let totalKept = 0;
  let totalAll = 0;
  const sampleTs = [-1, -0.75, -0.5, -0.25, -0.1, 0, 0.1, 0.25, 0.5, 0.75, 1]; // 儒略千年：1000–3000 年
  // 每个天体的 [完整表, 截断表, 写出的文字]：写出后再用运行时求值器核对
  const prepared: { full: Float64Array; cut: Float64Array; literal: string }[] = [];
  for (const body of [...BODY_NAMES, 'sun'] as const) {
    const file = `${RAW_DIR}/vsop87/${body === 'sun' ? 'VSOP87E.sun' : `VSOP87A.${body}`}`;
    const full = parseVsop87File(file, [0, 0, 0, 0, 0, 0]);
    const cut = parseVsop87File(file, minAmp);
    totalKept += cut.keptTerms;
    totalAll += cut.totalTerms;
    const literal = vsopLiteral(cut.terms);
    prepared.push({ full: full.terms, cut: cut.terms, literal });
    lines.push(`export const VSOP_${body.toUpperCase()} = ${literal};`);
  }

  writeFile('vsop87.ts', lines.join('\n'));
  console.log(
    `  VSOP87：保留 ${formatInt(totalKept)} / ${formatInt(totalAll)} 项（|A| ≥ ${VSOP_MIN_AMP} / 3^k）`,
  );

  // 用运行时求值器实测截断与文字舍入带来的最大位置误差（读回刚写出的文字）
  const { evaluateVsop } = await import('../src/astro/vsop87.ts');
  let worstCut = 0;
  let worstRounded = 0;
  for (const { full, cut, literal } of prepared) {
    const rounded = new Float64Array(
      JSON.parse(literal.slice('new Float64Array('.length, -1)) as number[],
    );
    for (const t of sampleTs) {
      const ref = evaluateVsop(full, t, false).p;
      const a = evaluateVsop(cut, t, false).p;
      const b = evaluateVsop(rounded, t, false).p;
      for (let j = 0; j < 3; j++) {
        worstCut = Math.max(worstCut, Math.abs(a[j]! - ref[j]!));
        worstRounded = Math.max(worstRounded, Math.abs(b[j]! - ref[j]!));
      }
    }
  }
  // 绝对值检查：地球日心距离应在 0.98–1.02 AU（防止变量编号、单位之类的系统性错误）
  const { vsopPosition } = await import('../src/astro/vsop87.ts');
  for (const t of sampleTs) {
    const r = vsopPosition('ear', t);
    const d = Math.hypot(r[0], r[1], r[2]);
    if (Math.abs(d - 1) > 0.02) throw new Error(`地球日心距离异常：T=${t} 时为 ${d} AU`);
  }
  console.log(
    `  截断误差实测（T ∈ [−1, 1] 千年，9 个天体）：仅截断 ≤ ${worstCut.toExponential(2)} AU（${(worstCut * ARCSEC_PER_RAD).toFixed(4)}″ @1 AU），` +
      `含文字舍入 ≤ ${worstRounded.toExponential(2)} AU（${(worstRounded * ARCSEC_PER_RAD).toFixed(4)}″）`,
  );
}

// ---------------------------------------------------------------------------
// 3. ELP2000-82B
// ---------------------------------------------------------------------------
{
  const elp = parseElp82b(`${RAW_DIR}/elp82b`, ELP_PREC);
  const full = parseElp82b(`${RAW_DIR}/elp82b`, 0);
  const kept =
    elp.main.reduce((n, a) => n + a.length / 5, 0) +
    elp.other.length / 9 +
    elp.planetary.length / 16;
  const total = Object.values(elp.stats).reduce((n, s) => n + s.total, 0);
  const c = ELP_CONSTANTS;
  const lines: string[] = [banner];
  lines.push('// 来源：ELP2000-82B（Chapront-Touzé & Chapront 1983/1988，CDS VI/79），');
  lines.push('// 由 scripts/lib/parse-elp.ts 截断并按官方 Fortran ELP82B 并入常数修正。');
  lines.push(
    `// 截断水平 prec = ${ELP_PREC}（经纬度 ≥ ${(ELP_PREC * 206264.806).toFixed(5)}″，距离 ≥ ${(ELP_PREC * 384747.98).toFixed(3)} m）。`,
    '',
  );
  lines.push('// prettier-ignore');
  lines.push('export const ELP = {');
  lines.push(`  w: [${c.w.map((r) => list(r)).join(', ')}],`);
  lines.push(`  eart: ${list(c.eart)},`);
  lines.push(`  peri: ${list(c.peri)},`);
  lines.push(`  preces: ${fmt(c.preces)},`);
  lines.push(`  p: [${c.p.map((r) => list(r)).join(', ')}],`);
  lines.push(`  rotP: ${list(c.rotP)},`);
  lines.push(`  rotQ: ${list(c.rotQ)},`);
  lines.push(`  a0: ${fmt(c.a0)},`);
  lines.push(`  ath: ${fmt(c.ath)},`);
  lines.push('};', '');
  lines.push('/** 主问题，每行 5 个数 [i1,i2,i3,i4,幅度]；经纬度单位 ″，距离单位 km。 */');
  lines.push(
    `export const ELP_MAIN_LON = new Float64Array([${Array.from(elp.main[0], fmt).join(',')}]);`,
  );
  lines.push(
    `export const ELP_MAIN_LAT = new Float64Array([${Array.from(elp.main[1], fmt).join(',')}]);`,
  );
  lines.push(
    `export const ELP_MAIN_DIST = new Float64Array([${Array.from(elp.main[2], fmt).join(',')}]);`,
    '',
  );
  lines.push(
    '/** 地球形状 / 潮汐 / 相对论 / 太阳偏心率项，每行 9 个数 [iv,iz,i1..i4,相位,幅度,时间幂]。 */',
  );
  lines.push(
    `export const ELP_OTHER = new Float64Array([${Array.from(elp.other, fmt).join(',')}]);`,
    '',
  );
  lines.push('/** 行星摄动项，每行 16 个数 [iv,a1..a11,相位,幅度,表号,时间幂]。 */');
  lines.push(
    `export const ELP_PLANETARY = new Float64Array([${Array.from(elp.planetary, fmt).join(',')}]);`,
    '',
  );
  writeFile('elp82b.ts', lines.join('\n'));
  console.log(`  ELP2000-82B：保留 ${formatInt(kept)} / ${formatInt(total)} 项`);

  // 用运行时求值器实测截断误差
  const { elpSum, ELP_T0 } = await import('../src/astro/moon.ts');
  let worstLon = 0;
  let worstLat = 0;
  let worstDist = 0;
  for (let t = -3; t <= 3; t += 0.05) {
    const jd = ELP_T0 + t * 36525;
    const a = elpSum(elp, jd);
    const b = elpSum(full, jd);
    worstLon = Math.max(worstLon, Math.abs(a[0] - b[0]));
    worstLat = Math.max(worstLat, Math.abs(a[1] - b[1]));
    worstDist = Math.max(worstDist, Math.abs((a[2] - b[2]) * (c.a0 / c.ath)));
  }
  console.log(
    `  截断误差实测（t ∈ [−3, 3]）：黄经 ≤ ${worstLon.toFixed(5)}″，黄纬 ≤ ${worstLat.toFixed(5)}″，距离 ≤ ${worstDist.toFixed(1)} m`,
  );
}

// ---------------------------------------------------------------------------
// 4. 地球定向参数
// ---------------------------------------------------------------------------
{
  const iers = parseIersFinals(`${RAW_DIR}/iers/finals2000A.all`);
  const lines: string[] = [banner];
  lines.push(
    '// 来源：闰秒表为 IERS / IETF 公布值；UT1−UTC 与极移精简自 IERS finals2000A.all（USNO）。',
  );
  lines.push(`// 数据范围 MJD ${iers.firstMjd}–${iers.lastMjd}（末尾为 IERS 预报值）。`, '');
  lines.push('// prettier-ignore');
  lines.push('/** 闰秒：[生效日 MJD（UTC 0 时）, 生效后的 TAI−UTC（秒）]，1972 年起。 */');
  lines.push(
    `export const LEAP_SECONDS: readonly (readonly [number, number])[] = [${KNOWN_LEAP_SECONDS.map((l) => `[${l.mjd}, ${l.offset}]`).join(', ')}];`,
    '',
  );
  lines.push('/** UT1−UTC：[MJD, 秒]，按 MJD 升序；闰秒当天有两条（先旧值后新值）表示阶跃。 */');
  lines.push('export const UT1_UTC: readonly (readonly [number, number])[] = [');
  for (let i = 0; i < iers.ut1.length; i += 10) {
    lines.push(
      `  ${iers.ut1
        .slice(i, i + 10)
        .map((u) => `[${u.mjd}, ${fmt(Number(u.delta.toFixed(7)))}]`)
        .join(', ')},`,
    );
  }
  lines.push('];', '');
  lines.push('/** 极移：[MJD, x″, y″]，按 MJD 升序，每 30 天一条。 */');
  lines.push('export const POLAR_MOTION: readonly (readonly [number, number, number])[] = [');
  for (let i = 0; i < iers.polar.length; i += 8) {
    lines.push(
      `  ${iers.polar
        .slice(i, i + 8)
        .map((p) => `[${p.mjd}, ${p.x.toFixed(4)}, ${p.y.toFixed(4)}]`)
        .join(', ')},`,
    );
  }
  lines.push('];', '');
  writeFile('eop.ts', lines.join('\n'));
  console.log(
    `  EOP：闰秒 ${KNOWN_LEAP_SECONDS.length} 条，UT1−UTC 样本 ${iers.ut1.length} 条，极移样本 ${iers.polar.length} 条`,
  );
  // 与闰秒表交叉核对：UT1−UTC 以当天生效的 TAI−UTC 为准，所以每个闰秒时刻应跳 +1 s
  let bad = 0;
  for (const { mjd, jump } of iers.leapJumps) {
    if (Math.abs(jump - 1) > 0.05) {
      bad++;
      console.warn(`  ! MJD ${mjd}: UT1−UTC 跳变 ${jump.toFixed(3)} s（应 ≈ +1 s）`);
    }
  }
  console.log(
    `  闰秒交叉核对：${iers.leapJumps.length - bad}/${iers.leapJumps.length} 处 UT1−UTC 跳变 ≈ +1 s`,
  );
  if (bad > 0) process.exit(1);
}

// ---------------------------------------------------------------------------
// 5. 用官方测试向量做自检（通过运行时代码）
// ---------------------------------------------------------------------------
console.log('\n用 ERFA 官方测试向量自检运行时实现 …');
// 必须动态导入：运行时模块静态依赖刚生成的系数表，而静态 import 会被提升到模块顶部。
const { verifyTables } = await import('./lib/verify-tables.ts');
const ok = verifyTables();
console.log(
  `\n${ok ? '✓ 系数表生成完毕并通过自检' : '✗ 自检失败'}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)} s`,
);
if (!ok) process.exit(1);
