// 生成运行时天文系数表 → data/build/web/tables/{tables.json, tables.bin}
//
//   pnpm data:tables
//
// 输入（data/raw，由 fetch-data.ts 下载）：
//   ERFA 源码、VSOP87 序列、ELP2000-82B 数据、IERS finals2000A
// 输出（生成的数据文件：不进 git，也不放进前端源码目录，见 .gitignore）：
//   tables.json  清单 —— 岁差 / 章动基本辐角多项式、常数、IERS 闰秒表与 UT1−UTC 精简表、ERFA 官方测试向量，
//                以及每个大数组在 tables.bin 里的位置
//   tables.bin   大数组（小端 Float64）—— IAU 2000A 章动表、CIO 定位参数级数、VSOP87 行星序列、ELP 月球序列
//
// 页面在 Planetarium.init() 里加载这两个文件并注入同步注册表（src/astro/tables.ts），
// 单元测试由 tests/setup.ts 注入。清单里不含生成时刻：同一份原始数据重复生成的文件逐字节相同，
// 脚本末尾打印 SHA-256 供核对。
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { RAW_DIR, TABLES_DIR, formatBytes, formatInt } from './lib/paths.ts';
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
import {
  encodeTables,
  setTables,
  VSOP_BODIES,
  type NutationArgName,
  type TableData,
  type TablesMeta,
  type VsopBody,
} from '../src/astro/tables.ts';
import { evaluateVsop, vsopPosition } from '../src/astro/vsop87.ts';
import { ELP_T0, elpSum } from '../src/astro/moon.ts';
import { readGeneratedTables } from './lib/load-tables.ts';
import { verifyTables } from './lib/verify-tables.ts';

// ---- 截断水平 -------------------------------------------------------------
/** VSOP87：T 的幂为 k 的项需满足 |A| ≥ VSOP_MIN_AMP / 3^k（AU），即 |T| = 3 千年时单项贡献 ≥ 1e-8 AU。 */
const VSOP_MIN_AMP = 1e-8;
/** ELP82B：与官方 Fortran 的 prec 同义。经纬度阈值 = prec·206264.8″，距离阈值 = prec·384747.98 km。 */
const ELP_PREC = 1e-8;

const t0 = Date.now();
const erfaDir = `${RAW_DIR}/erfa`;
const ARCSEC_PER_RAD = (180 / Math.PI) * 3600;
const fail = (message: string): never => {
  throw new Error(message);
};

/** 两个 Float64 缓冲区是否逐位相同（NaN 用数值比较永远不等，所以按 64 位整数比）。 */
function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const x = new BigInt64Array(a);
  const y = new BigInt64Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

console.log('生成天文系数表 …\n');

// ---------------------------------------------------------------------------
// 1. 岁差章动（ERFA）
// ---------------------------------------------------------------------------
const argPolys: Record<NutationArgName, readonly number[]> = parseFundamentalArgs(erfaDir);
const fw = parseFwAngles(erfaDir);
const nut = parseNutation(erfaDir);
const s06 = parseS06(erfaDir);
const vectors = parseTestVectors(erfaDir);
console.log(
  `  IAU 2000A 章动表：日月项保留 ${nut.keptLs}/${nut.totalLs}，行星项保留 ${nut.keptPl}/${nut.totalPl}` +
    `（全部保留）；CIO 定位参数级数 ${s06.terms.reduce((n, a) => n + a.length, 0) / 10} 项；` +
    `测试向量 ${vectors.length} 组`,
);

// ---------------------------------------------------------------------------
// 2. VSOP87
// ---------------------------------------------------------------------------
const minAmp = [0, 1, 2, 3, 4, 5].map((k) => VSOP_MIN_AMP / 3 ** k);
// 每个天体的 [完整表, 截断表]：写出后用运行时求值器核对截断误差
const vsop = {} as Record<VsopBody, Float64Array>;
const vsopFull = {} as Record<VsopBody, Float64Array>;
let totalKept = 0;
let totalAll = 0;
for (const body of [...BODY_NAMES, 'sun'] as const) {
  const file = `${RAW_DIR}/vsop87/${body === 'sun' ? 'VSOP87E.sun' : `VSOP87A.${body}`}`;
  vsopFull[body] = parseVsop87File(file, [0, 0, 0, 0, 0, 0]).terms;
  const cut = parseVsop87File(file, minAmp);
  vsop[body] = cut.terms;
  totalKept += cut.keptTerms;
  totalAll += cut.totalTerms;
}
console.log(
  `  VSOP87：保留 ${formatInt(totalKept)} / ${formatInt(totalAll)} 项（|A| ≥ ${VSOP_MIN_AMP} / 3^k）`,
);

// ---------------------------------------------------------------------------
// 3. ELP2000-82B
// ---------------------------------------------------------------------------
const elp = parseElp82b(`${RAW_DIR}/elp82b`, ELP_PREC);
const elpFull = parseElp82b(`${RAW_DIR}/elp82b`, 0);
const elpKept =
  elp.main.reduce((n, a) => n + a.length / 5, 0) + elp.other.length / 9 + elp.planetary.length / 16;
const elpTotal = Object.values(elp.stats).reduce((n, s) => n + s.total, 0);
console.log(
  `  ELP2000-82B：保留 ${formatInt(elpKept)} / ${formatInt(elpTotal)} 项（prec = ${ELP_PREC}）`,
);

// ---------------------------------------------------------------------------
// 4. 地球定向参数
// ---------------------------------------------------------------------------
const iers = parseIersFinals(`${RAW_DIR}/iers/finals2000A.all`);
console.log(
  `  EOP：闰秒 ${KNOWN_LEAP_SECONDS.length} 条，UT1−UTC 样本 ${iers.ut1.length} 条，` +
    `极移样本 ${iers.polar.length} 条（MJD ${iers.firstMjd}–${iers.lastMjd}，末尾为 IERS 预报值）`,
);

// ---------------------------------------------------------------------------
// 5. 编码并写出
// ---------------------------------------------------------------------------
const data: TableData = {
  earthOrientation: {
    argPolys,
    fwPolys: fw,
    gmst82: { a: 24110.54841, b: 8640184.812866, c: 0.093104, d: -6.2e-6 },
    nutLs: nut.ls,
    nutPl: nut.pl,
    nutInfo: {
      unitUas: 0.1,
      totalLs: nut.totalLs,
      keptLs: nut.keptLs,
      totalPl: nut.totalPl,
      keptPl: nut.keptPl,
      dpsipi: 0.4697e-6,
      fj2: -2.7774e-6,
    },
    s06: { sp: s06.sp, terms: s06.terms },
    testVectors: vectors,
  },
  vsop,
  elp: {
    constants: ELP_CONSTANTS,
    mainLon: elp.main[0],
    mainLat: elp.main[1],
    mainDist: elp.main[2],
    other: elp.other,
    planetary: elp.planetary,
  },
  eop: {
    leapSeconds: KNOWN_LEAP_SECONDS.map((l) => [l.mjd, l.offset]),
    // UT1−UTC 取 7 位小数（IERS 发布精度 0.1 µs），极移取 4 位小数（0.1 mas）：显示用足够，文件也小
    ut1Utc: iers.ut1.map((u) => [u.mjd, Number(u.delta.toFixed(7))]),
    polarMotion: iers.polar.map((p) => [p.mjd, Number(p.x.toFixed(4)), Number(p.y.toFixed(4))]),
  },
};
// 覆盖范围取 UT1−UTC 表自身的首末样本：运行时晚于末样本按外推处理（见 time.ts ut1MinusUtc）
const ut1 = data.eop.ut1Utc;
const meta: TablesMeta = {
  eopRange: { fromMjd: ut1[0]![0], toMjd: ut1.at(-1)![0] },
  credits: [
    'ERFA (liberfa/erfa, BSD-3-Clause; derived from IAU SOFA): IAU 2006 precession, IAU 2000A nutation, CIO locator, GMST82, reference test values',
    'VSOP87 (Bretagnon & Francou 1988, CDS VI/81): heliocentric planetary series',
    'ELP2000-82B (Chapront-Touze & Chapront 1983, CDS VI/79): lunar series',
    'IERS finals2000A (UT1-UTC, polar motion); leap seconds from IERS / IETF',
  ],
};

rmSync(TABLES_DIR, { recursive: true, force: true }); // 不让上一次生成的旧文件混进来
mkdirSync(TABLES_DIR, { recursive: true });
const { json, bin } = encodeTables(data, meta);
const jsonFile = `${TABLES_DIR}/tables.json`;
const binFile = `${TABLES_DIR}/tables.bin`;
writeFileSync(jsonFile, json);
writeFileSync(binFile, new Uint8Array(bin));

// ---------------------------------------------------------------------------
// 6. 读回磁盘上的文件：解码结果再编码必须与写出前逐位相同，然后注入运行时
// ---------------------------------------------------------------------------
const tables = readGeneratedTables();
const again = encodeTables(tables, tables);
if (again.json !== json || !sameBytes(again.bin, bin)) {
  fail('写出的系数表读回后与生成时不一致（编解码有损）');
}
setTables(tables);
const eo = tables.earthOrientation;
const moon = tables.elp;
console.log(
  `  读回校验：逐位一致 —— VSOP87 ${VSOP_BODIES.length} 个天体，章动表 ${eo.nutLs.length / 11} + ${eo.nutPl.length / 17} 行，` +
    `ELP ${moon.mainLon.length / 5} + ${moon.mainLat.length / 5} + ${moon.mainDist.length / 5} + ${moon.other.length / 9} + ${moon.planetary.length / 16} 行，` +
    `UT1−UTC ${tables.eop.ut1Utc.length} 条，极移 ${tables.eop.polarMotion.length} 条`,
);

// ---------------------------------------------------------------------------
// 7. 用运行时求值器实测截断带来的误差
// ---------------------------------------------------------------------------
const sampleTs = [-1, -0.75, -0.5, -0.25, -0.1, 0, 0.1, 0.25, 0.5, 0.75, 1]; // 儒略千年：1000–3000 年
let worstCut = 0;
for (const body of VSOP_BODIES) {
  for (const t of sampleTs) {
    const ref = evaluateVsop(vsopFull[body], t, false).p;
    const a = evaluateVsop(vsop[body], t, false).p;
    for (let j = 0; j < 3; j++) worstCut = Math.max(worstCut, Math.abs(a[j]! - ref[j]!));
  }
}
// 绝对值检查：地球日心距离应在 0.98–1.02 AU（防止变量编号、单位之类的系统性错误）；经注入的表求值
for (const t of sampleTs) {
  const r = vsopPosition('ear', t);
  const d = Math.hypot(r[0], r[1], r[2]);
  if (Math.abs(d - 1) > 0.02) fail(`地球日心距离异常：T=${t} 时为 ${d} AU`);
}
console.log(
  `  VSOP87 截断误差实测（T ∈ [−1, 1] 千年，${VSOP_BODIES.length} 个天体）：≤ ${worstCut.toExponential(2)} AU` +
    `（${(worstCut * ARCSEC_PER_RAD).toFixed(4)}″ @1 AU）；地球日心距离 0.98–1.02 AU ✓`,
);

let worstLon = 0;
let worstLat = 0;
let worstDist = 0;
for (let t = -3; t <= 3; t += 0.05) {
  const jd = ELP_T0 + t * 36525;
  const a = elpSum(elp, jd);
  const b = elpSum(elpFull, jd);
  worstLon = Math.max(worstLon, Math.abs(a[0] - b[0]));
  worstLat = Math.max(worstLat, Math.abs(a[1] - b[1]));
  worstDist = Math.max(worstDist, Math.abs((a[2] - b[2]) * (ELP_CONSTANTS.a0 / ELP_CONSTANTS.ath)));
}
console.log(
  `  ELP 截断误差实测（t ∈ [−3, 3]）：黄经 ≤ ${worstLon.toFixed(5)}″，黄纬 ≤ ${worstLat.toFixed(5)}″，` +
    `距离 ≤ ${worstDist.toFixed(1)} m`,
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

// ---------------------------------------------------------------------------
// 8. 用官方测试向量自检运行时实现
// ---------------------------------------------------------------------------
console.log('\n用 ERFA 官方测试向量自检运行时实现 …');
const ok = verifyTables();
console.log(`\n输出目录 ${TABLES_DIR}（已被 .gitignore 覆盖）：`);
for (const file of [jsonFile, binFile]) {
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
  console.log(
    `  ${file.slice(TABLES_DIR.length + 1).padEnd(12)} ${formatBytes(statSync(file).size).padStart(10)}   sha256 ${digest}`,
  );
}
console.log(
  `\n${ok ? '✓ 系数表生成完毕并通过自检' : '✗ 自检失败'}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)} s`,
);
if (!ok) process.exit(1);
