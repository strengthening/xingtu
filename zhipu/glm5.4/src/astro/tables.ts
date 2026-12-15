// 历表系数表的运行时接口：类型、编码 / 解码、同步注册表与浏览器加载器。
//
// 系数表本身（IAU 2006 岁差与 IAU 2000A 章动、VSOP87 行星、ELP2000-82B 月球、IERS 地球定向参数）
// 由 scripts/build-tables.ts 从原始数据生成到 data/build/web/tables/（tables.json + tables.bin），
// 属于生成的数据文件：不放进前端源码目录，也不提交进 git。
// 天文核心（src/astro）保持同步纯函数：调用时经 requireTables() 取表；
// 页面在 Planetarium.init() 里 await loadTables() 之后再开始计算，单元测试由 vitest 的 setupFiles 注入。
//
// 文件格式 xingtu-tables/1：
//   tables.json  清单：全部小对象（多项式、常数、IERS 序列、测试向量）+ 每个大数组在 bin 里的位置
//   tables.bin   大数组，小端 Float64，按 manifest.arrays 的 [起始元素下标, 元素个数] 切片（零拷贝视图）
// 清单里不含生成时刻：同一份原始数据重复生成的两个文件逐字节相同（可重复）。

export type FetchLike = (url: string) => Promise<Response>;

export const TABLES_FORMAT = 'xingtu-tables/1';

/** 岁差章动基本辐角：Delaunay 参数 l l′ F D Ω 与行星辐角。 */
export type NutationArgName =
  'l' | 'lp' | 'f' | 'd' | 'om' | 'apa' | 'me' | 've' | 'ea' | 'ma' | 'ju' | 'sa' | 'ur' | 'ne';

export const NUTATION_ARGS: readonly NutationArgName[] = [
  'l',
  'lp',
  'f',
  'd',
  'om',
  'apa',
  'me',
  've',
  'ea',
  'ma',
  'ju',
  'sa',
  'ur',
  'ne',
];

/** ERFA 官方测试向量（与系数表一起从 ERFA 源码抽取），用于核对运行时实现。 */
export interface ErfaTestVector {
  fn: string;
  args: number[];
  vars: Record<string, number>;
  cases: { label: string; expected: number; tol: number }[];
}

export interface EarthOrientationTables {
  /** 基本辐角多项式（按 t = TT 自 J2000 的儒略世纪数升幂）。 */
  argPolys: Record<NutationArgName, readonly number[]>;
  /** IAU 2006 岁差： Fukushima–Williams 角的多项式（弧度）。 */
  fwPolys: {
    gamb: readonly number[];
    phib: readonly number[];
    psib: readonly number[];
    epsa: readonly number[];
  };
  /** GMST82 公式系数。 */
  gmst82: { a: number; b: number; c: number; d: number };
  /** IAU 2000A 章动：日月项，每行 11 个数。 */
  nutLs: Float64Array;
  /** IAU 2000A 章动：行星项，每行 17 个数。 */
  nutPl: Float64Array;
  nutInfo: {
    unitUas: number;
    totalLs: number;
    keptLs: number;
    totalPl: number;
    keptPl: number;
    dpsipi: number;
    fj2: number;
  };
  /** CIO 定位参数 s 的级数（IAU 2006）：sp 为 s+XY/2 的多项式系数（″），terms 为各阶 t 的周期项，
   * 每行 10 个数 [8 个辐角系数, sin 系数, cos 系数]，单位 ″。 */
  s06: { sp: readonly number[]; terms: readonly Float64Array[] };
  testVectors: readonly ErfaTestVector[];
}

export const VSOP_BODIES = ['mer', 'ven', 'ear', 'mar', 'jup', 'sat', 'ura', 'nep', 'sun'] as const;
export type VsopBody = (typeof VSOP_BODIES)[number];

/**
 * VSOP87 截断序列，每行 5 个数 [变量 1..3 = x/y/z, T 的幂, A, B, C]，
 * 变量 = Σ T^k Σ A·cos(B + C·T)。日心日动黄道 J2000（VSOP87A，单位 AU）；sun 为质心系（VSOP87E）。
 */
export type VsopTables = Record<VsopBody, Float64Array>;

export interface ElpConstants {
  w: readonly (readonly number[])[];
  eart: readonly number[];
  peri: readonly number[];
  preces: number;
  p: readonly (readonly number[])[];
  rotP: readonly number[];
  rotQ: readonly number[];
  a0: number;
  ath: number;
}

export interface ElpTables {
  constants: ElpConstants;
  /** 主问题：经度 / 纬度 / 距离，每行 5 个数 [i1,i2,i3,i4,幅度]；经纬度 ″，距离 km。 */
  mainLon: Float64Array;
  mainLat: Float64Array;
  mainDist: Float64Array;
  /** 地球形状 / 潮汐 / 相对论 / 太阳偏心率项，每行 9 个数 [iv,iz,i1..i4,相位,幅度,时间幂]。 */
  other: Float64Array;
  /** 行星摄动项，每行 16 个数 [iv,a1..a11,相位,幅度,表号,时间幂]。 */
  planetary: Float64Array;
}

export interface EopTables {
  /** 闰秒：[生效日 MJD（UTC 0 时）, 生效后的 TAI−UTC（秒）]，1972 年起。 */
  leapSeconds: readonly (readonly [number, number])[];
  /** UT1−UTC：[MJD, 秒]，按 MJD 升序；闰秒当天有两条（先旧值后新值）表示阶跃。 */
  ut1Utc: readonly (readonly [number, number])[];
  /** 极移：[MJD, x″, y″]，按 MJD 升序，每 30 天一条。 */
  polarMotion: readonly (readonly [number, number, number])[];
}

/** 除格式与生成时间之外的全部表。 */
export interface TableData {
  earthOrientation: EarthOrientationTables;
  vsop: VsopTables;
  elp: ElpTables;
  eop: EopTables;
}

/** 清单里除表本身之外的信息。 */
export interface TablesMeta {
  /** IERS 数据覆盖范围（MJD；末端为 IERS 预报值），其后的 UT1−UTC 是外推值。 */
  eopRange: { fromMjd: number; toMjd: number };
  /** 各表的出处与许可（完整清单见 src/data/sources.ts）。 */
  credits: readonly string[];
}

export interface Tables extends TableData, TablesMeta {
  format: typeof TABLES_FORMAT;
}

// ------------------------------------------------------------------ 编码 / 解码

interface Manifest extends TablesMeta {
  format: typeof TABLES_FORMAT;
  bin: string;
  bytes: number;
  /** 大数组在 bin 中的位置：[起始元素下标, 元素个数] */
  arrays: Record<string, [number, number]>;
  /** CIO 定位参数级数各阶的元素个数 */
  s06Counts: number[];
  data: {
    argPolys: Record<NutationArgName, number[]>;
    fwPolys: { gamb: number[]; phib: number[]; psib: number[]; epsa: number[] };
    gmst82: { a: number; b: number; c: number; d: number };
    nutInfo: EarthOrientationTables['nutInfo'];
    s06Sp: number[];
    testVectors: ErfaTestVector[];
    elpConstants: ElpConstants;
    leapSeconds: [number, number][];
    ut1Utc: [number, number][];
    polarMotion: [number, number, number][];
  };
}

/**
 * 编码为清单 JSON 文本与二进制。各数组的元素个数会被记进清单，解码时按原样切出视图。
 * 多项式、常数、IERS 序列与测试向量等小对象直接以 JSON 数字写出（与 JS 的 Number 文本往返无损）。
 */
export function encodeTables(t: TableData, meta: TablesMeta): { json: string; bin: ArrayBuffer } {
  const arrays: Record<string, [number, number]> = {};
  const chunks: Float64Array[] = [];
  let offset = 0;
  const put = (name: string, a: Float64Array): void => {
    arrays[name] = [offset, a.length];
    chunks.push(a);
    offset += a.length;
  };
  /** 多段拼成一个数组（CIO 定位参数级数的各阶周期项连在一起，各阶长度另记在 s06Counts）。 */
  const putAll = (name: string, list: readonly Float64Array[]): void => {
    arrays[name] = [offset, list.reduce((n, a) => n + a.length, 0)];
    chunks.push(...list);
    offset += arrays[name]![1];
  };
  for (const b of VSOP_BODIES) put(`vsop.${b}`, t.vsop[b]);
  put('eo.nutLs', t.earthOrientation.nutLs);
  put('eo.nutPl', t.earthOrientation.nutPl);
  putAll('eo.s06.terms', t.earthOrientation.s06.terms);
  put('elp.mainLon', t.elp.mainLon);
  put('elp.mainLat', t.elp.mainLat);
  put('elp.mainDist', t.elp.mainDist);
  put('elp.other', t.elp.other);
  put('elp.planetary', t.elp.planetary);
  const s06Counts = t.earthOrientation.s06.terms.map((a) => a.length);

  const bin = new ArrayBuffer(offset * 8);
  const view = new Float64Array(bin);
  let at = 0;
  for (const c of chunks) {
    view.set(c, at);
    at += c.length;
  }
  const eo = t.earthOrientation;
  const manifest: Manifest = {
    format: TABLES_FORMAT,
    bin: 'tables.bin',
    eopRange: { fromMjd: meta.eopRange.fromMjd, toMjd: meta.eopRange.toMjd },
    credits: [...meta.credits],
    bytes: bin.byteLength,
    arrays,
    s06Counts,
    data: {
      argPolys: Object.fromEntries(NUTATION_ARGS.map((k) => [k, [...eo.argPolys[k]]])) as Record<
        NutationArgName,
        number[]
      >,
      fwPolys: {
        gamb: [...eo.fwPolys.gamb],
        phib: [...eo.fwPolys.phib],
        psib: [...eo.fwPolys.psib],
        epsa: [...eo.fwPolys.epsa],
      },
      gmst82: { ...eo.gmst82 },
      nutInfo: { ...eo.nutInfo },
      s06Sp: [...eo.s06.sp],
      testVectors: eo.testVectors.map((v) => ({
        fn: v.fn,
        args: [...v.args],
        vars: { ...v.vars },
        cases: v.cases.map((c) => ({ label: c.label, expected: c.expected, tol: c.tol })),
      })),
      elpConstants: {
        w: t.elp.constants.w.map((r) => [...r]),
        eart: [...t.elp.constants.eart],
        peri: [...t.elp.constants.peri],
        preces: t.elp.constants.preces,
        p: t.elp.constants.p.map((r) => [...r]),
        rotP: [...t.elp.constants.rotP],
        rotQ: [...t.elp.constants.rotQ],
        a0: t.elp.constants.a0,
        ath: t.elp.constants.ath,
      },
      leapSeconds: t.eop.leapSeconds.map((r) => [r[0], r[1]]),
      ut1Utc: t.eop.ut1Utc.map((r) => [r[0], r[1]]),
      polarMotion: t.eop.polarMotion.map((r) => [r[0], r[1], r[2]]),
    },
  };
  return { json: JSON.stringify(manifest), bin };
}

function fail(message: string): never {
  throw new Error(`历表系数表无效：${message}`);
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${what} 不是对象`);
  return value as Record<string, unknown>;
}

function listOf(value: unknown, what: string, check: (x: unknown) => boolean): unknown[] {
  if (!Array.isArray(value) || !value.every(check)) fail(`${what} 格式不对`);
  return value as unknown[];
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** 对象里若干个必须是有限数字的字段。 */
function nums<K extends string>(
  o: Record<string, unknown>,
  keys: readonly K[],
  what: string,
): Record<K, number> {
  const out = {} as Record<K, number>;
  for (const k of keys) {
    if (!isNum(o[k])) fail(`${what}.${k} 不是数字`);
    out[k] = o[k] as number;
  }
  return out;
}

/** 每行恰好 n 个有限数字的表。 */
function rowsOf(value: unknown, what: string, n: number): readonly (readonly number[])[] {
  return listOf(
    value,
    what,
    (r) => Array.isArray(r) && r.length === n && r.every(isNum),
  ) as readonly (readonly number[])[];
}

/** 按 MJD 升序检查（闰秒当天的 UT1−UTC 有两行同 MJD，允许相等）。 */
function assertSorted(rows: readonly (readonly number[])[], what: string): void {
  for (let i = 1; i < rows.length; i++) {
    if (rows[i - 1]![0]! > rows[i]![0]!) fail(`${what} 第 ${i} 行不是按 MJD 升序`);
  }
}

function pairs(value: unknown, what: string): readonly (readonly [number, number])[] {
  const rows = rowsOf(value, what, 2);
  assertSorted(rows, what);
  return rows as readonly (readonly [number, number])[];
}

function triples(value: unknown, what: string): readonly (readonly [number, number, number])[] {
  const rows = rowsOf(value, what, 3);
  assertSorted(rows, what);
  return rows as readonly (readonly [number, number, number])[];
}

/** 解码清单与二进制，校验长度与范围。bin 的内容不会再被修改，解码结果直接引用它。 */
export function decodeTables(manifestJson: unknown, bin: ArrayBuffer): Tables {
  const m = record(manifestJson, '清单');
  if (m.format !== TABLES_FORMAT)
    fail(`格式版本 ${String(m.format)} 不受支持（需要 ${TABLES_FORMAT}）`);
  const eop = record(m.eopRange, 'eopRange');
  const eopRange = nums(eop, ['fromMjd', 'toMjd'], 'eopRange');
  const credits = listOf(m.credits, 'credits', (c): c is string => typeof c === 'string');
  if (m.bytes !== bin.byteLength)
    fail(`tables.bin 应为 ${String(m.bytes)} 字节，实际 ${bin.byteLength}`);
  const arrays = record(m.arrays, 'arrays');
  const total = bin.byteLength / 8;
  const slice = (name: string, multipleOf = 1): Float64Array => {
    const a = arrays[name];
    if (!Array.isArray(a) || a.length !== 2 || !isNum(a[0]) || !isNum(a[1]))
      fail(`缺少数组 ${name}`);
    const [start, length] = a as [number, number];
    if (start < 0 || length < 0 || start + length > total) fail(`数组 ${name} 越界`);
    if (length % multipleOf !== 0) fail(`数组 ${name} 的长度 ${length} 不是 ${multipleOf} 的倍数`);
    return new Float64Array(bin, start * 8, length);
  };
  const d = record(m.data, 'data');
  if (bin.byteLength % 8 !== 0) fail('tables.bin 的字节数不是 8 的倍数');

  // ---- 岁差章动（ERFA）
  const argPolys = record(d.argPolys, 'data.argPolys');
  const polys = {} as Record<NutationArgName, readonly number[]>;
  for (const k of NUTATION_ARGS) polys[k] = listOf(argPolys[k], `argPolys.${k}`, isNum) as number[];
  const fw = record(d.fwPolys, 'data.fwPolys');
  const gmst82 = nums(record(d.gmst82, 'data.gmst82'), ['a', 'b', 'c', 'd'], 'data.gmst82');
  const nutInfo = nums(
    record(d.nutInfo, 'data.nutInfo'),
    ['unitUas', 'totalLs', 'keptLs', 'totalPl', 'keptPl', 'dpsipi', 'fj2'],
    'data.nutInfo',
  );
  const s06Counts = listOf(
    m.s06Counts,
    's06Counts',
    (n) => isNum(n) && Number.isInteger(n) && n >= 0,
  ).map((n) => n as number);
  const s06Terms = slice('eo.s06.terms', 10);
  let s06At = 0;
  const terms = s06Counts.map((n): Float64Array => {
    if (n % 10 !== 0) fail(`s06Counts 含不是 10 的倍数的长度 ${n}`);
    const v = s06Terms.subarray(s06At, s06At + n);
    s06At += n;
    return v;
  });
  if (s06At !== s06Terms.length) fail('CIO 定位参数级数的长度与 s06Counts 不符');
  const testVectors = listOf(d.testVectors, 'data.testVectors', (v) => {
    if (typeof v !== 'object' || v === null) return false;
    const x = v as Record<string, unknown>;
    return (
      typeof x.fn === 'string' &&
      Array.isArray(x.args) &&
      x.args.every(isNum) &&
      typeof x.vars === 'object' &&
      x.vars !== null &&
      Array.isArray(x.cases) &&
      x.cases.every(
        (c) =>
          typeof c === 'object' &&
          c !== null &&
          typeof (c as Record<string, unknown>).label === 'string' &&
          isNum((c as Record<string, unknown>).expected) &&
          isNum((c as Record<string, unknown>).tol),
      )
    );
  }) as ErfaTestVector[];
  const nutLs = slice('eo.nutLs', 11);
  const nutPl = slice('eo.nutPl', 17);
  if (nutLs.length / 11 !== nutInfo.keptLs || nutPl.length / 17 !== nutInfo.keptPl) {
    fail('章动表的行数与 nutInfo 不符');
  }

  // ---- VSOP87
  const vsop = {} as VsopTables;
  for (const b of VSOP_BODIES) vsop[b] = slice(`vsop.${b}`, 5);

  // ---- ELP2000-82B
  const e = record(d.elpConstants, 'data.elpConstants');
  const constants: ElpConstants = {
    ...nums(e, ['preces', 'a0', 'ath'], 'data.elpConstants'),
    w: rowsOf(e.w, 'data.elpConstants.w', 5),
    eart: listOf(e.eart, 'data.elpConstants.eart', isNum) as number[],
    peri: listOf(e.peri, 'data.elpConstants.peri', isNum) as number[],
    p: rowsOf(e.p, 'data.elpConstants.p', 2),
    rotP: listOf(e.rotP, 'data.elpConstants.rotP', isNum) as number[],
    rotQ: listOf(e.rotQ, 'data.elpConstants.rotQ', isNum) as number[],
  };

  // ---- IERS 地球定向参数
  const leapSeconds = pairs(d.leapSeconds, 'data.leapSeconds');
  const ut1Utc = pairs(d.ut1Utc, 'data.ut1Utc');
  const polarMotion = triples(d.polarMotion, 'data.polarMotion');

  return {
    format: TABLES_FORMAT,
    eopRange,
    credits: credits as string[],
    earthOrientation: {
      argPolys: polys,
      fwPolys: {
        gamb: listOf(fw.gamb, 'fwPolys.gamb', isNum) as number[],
        phib: listOf(fw.phib, 'fwPolys.phib', isNum) as number[],
        psib: listOf(fw.psib, 'fwPolys.psib', isNum) as number[],
        epsa: listOf(fw.epsa, 'fwPolys.epsa', isNum) as number[],
      },
      gmst82,
      nutLs,
      nutPl,
      nutInfo,
      s06: { sp: listOf(d.s06Sp, 'data.s06Sp', isNum) as number[], terms },
      testVectors,
    },
    vsop,
    elp: {
      constants,
      mainLon: slice('elp.mainLon', 5),
      mainLat: slice('elp.mainLat', 5),
      mainDist: slice('elp.mainDist', 5),
      other: slice('elp.other', 9),
      planetary: slice('elp.planetary', 16),
    },
    eop: { leapSeconds, ut1Utc, polarMotion },
  };
}

// ------------------------------------------------------------------ 同步注册表

let current: Tables | null = null;
let loading: Promise<Tables> | null = null;

/** 注入系数表（页面加载完成后、vitest setupFiles、数据脚本自检时调用）。 */
export function setTables(t: Tables): void {
  if (t.format !== TABLES_FORMAT) throw new Error(`历表系数表格式版本 ${t.format} 不受支持`);
  current = t;
}

/** 已注入的表；尚未加载时为 null。 */
export function getTables(): Tables | null {
  return current;
}

/** 已注入的表；尚未加载时抛错——所有依赖系数表的天文计算都从这里取表。 */
export function requireTables(): Tables {
  if (!current) {
    throw new Error(
      '历表系数表尚未加载：页面需等 Planetarium.init() 完成，脚本与测试需先运行 pnpm data:tables 再经 setTables() 注入',
    );
  }
  return current;
}

/** 清空注册表（测试隔离用）。 */
export function clearTables(): void {
  current = null;
  loading = null;
}

/**
 * 从站点目录加载系数表并注入注册表（已加载或正在加载时直接复用）。
 * baseUrl 形如 `<站点根>tables`，其下应有 tables.json 与 tables.bin。
 */
export function loadTables(baseUrl: string, fetchImpl: FetchLike = fetch): Promise<Tables> {
  if (current) return Promise.resolve(current);
  if (loading) return loading;
  const base = baseUrl.replace(/\/$/, '');
  loading = (async () => {
    const [resJson, resBin] = await Promise.all([
      fetchImpl(`${base}/tables.json`),
      fetchImpl(`${base}/tables.bin`),
    ]);
    if (!resJson.ok || !resBin.ok) {
      throw new Error(
        `历表系数表加载失败（tables.json ${resJson.status}，tables.bin ${resBin.status}）：请先运行 pnpm data:tables 生成 data/build/web/tables/`,
      );
    }
    const t = decodeTables(await resJson.json(), await resBin.arrayBuffer());
    current = t;
    return t;
  })().catch((e: unknown) => {
    loading = null;
    throw e;
  });
  return loading;
}
