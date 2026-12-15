// 时间尺度：UTC → TAI → TT → TDB，以及 UT1。
//
// 这是纯计算模块，不依赖 DOM / WebGL。闰秒与 UT1−UTC 表由
// scripts/build-tables.ts 从 IERS 数据生成到 data/build/web/tables/（见 tables.ts），
// 运行时经 requireTables() 取用；也可以通过 createTimeScales() 注入别的表以便测试。

import { type Tables, requireTables } from './tables.ts';

/** 常数（IAU 2009 / SOFA 采用值）。 */
export const SECONDS_PER_DAY = 86400;
export const JD_UNIX_EPOCH = 2440587.5; // 1970-01-01T00:00:00 UTC
export const JD_J2000 = 2451545.0; // 2000-01-01T12:00:00 TT
export const MJD_JD_OFFSET = 2400000.5;
export const JULIAN_YEAR_DAYS = 365.25;
export const JULIAN_CENTURY_DAYS = 36525;
/** TT − TAI（秒）。 */
export const TT_MINUS_TAI = 32.184;
/** 一儒略年（日）。 */
export const YEAR_DAYS = 365.25;

const msPerDay = SECONDS_PER_DAY * 1000;

/** JS 时间戳（毫秒）→ 儒略日。 */
export function dateToJd(ms: number): number {
  return ms / msPerDay + JD_UNIX_EPOCH;
}

/** 儒略日 → JS 时间戳（毫秒）。 */
export function jdToDate(jd: number): number {
  return (jd - JD_UNIX_EPOCH) * msPerDay;
}

/** 儒略日自 J2000.0 起的儒略世纪数。 */
export function julianCenturies(jd: number): number {
  return (jd - JD_J2000) / JULIAN_CENTURY_DAYS;
}

/** 儒略年（自 J2000.0）。 */
export function julianYears(jd: number): number {
  return (jd - JD_J2000) / JULIAN_YEAR_DAYS;
}

export interface LeapSecond {
  /** 生效时刻（UTC 的约化儒略日，整数）。 */
  mjd: number;
  /** 生效后的 TAI − UTC（秒）。 */
  offset: number;
}

export interface Ut1Entry {
  mjd: number;
  /** UT1 − UTC（秒）。 */
  delta: number;
}

export interface TimeScales {
  leapSeconds: readonly LeapSecond[];
  ut1: readonly Ut1Entry[];
}

export function createTimeScales(
  leapSeconds: readonly LeapSecond[],
  ut1: readonly Ut1Entry[],
): TimeScales {
  return { leapSeconds, ut1 };
}

/** 在按 mjd 升序的表中二分查找最后一个 mjd ≤ x 的下标；没有则返回 −1。 */
function searchIndex(table: ReadonlyArray<{ mjd: number }>, x: number): number {
  let lo = 0;
  let hi = table.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (table[mid]!.mjd <= x) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * ΔT = TT − UT1（秒）的近似值，仅用于没有 IERS 数据的日期。
 * 1800–2150 用 Espenak & Meeus (2006) 的分段多项式；
 * 更早用长期趋势抛物线 −20 + 32u²（u = (年 − 1820)/100）并以 9 s 为下限，
 * 1700 年以前误差可达分钟量级，仅供展示。
 */
export function deltaTApproxSeconds(year: number): number {
  let dT: number;
  if (year < 1800) {
    const u = (year - 1820) / 100;
    dT = -20 + 32 * u * u;
    return Math.max(9, dT);
  }
  if (year < 1860) {
    const t = year - 1800;
    dT =
      13.72 -
      0.332447 * t +
      0.0068612 * t * t +
      0.0041116 * t ** 3 -
      0.00037436 * t ** 4 +
      0.0000121272 * t ** 5 -
      0.0000001699 * t ** 6 +
      0.000000000875 * t ** 7;
  } else if (year < 1900) {
    const t = year - 1860;
    dT =
      7.62 +
      0.5737 * t -
      0.251754 * t * t +
      0.01680868 * t ** 3 -
      0.0004473624 * t ** 4 +
      t ** 5 / 233174;
  } else if (year < 1920) {
    const t = year - 1900;
    dT = -2.79 + 1.494119 * t - 0.0598939 * t * t + 0.0061966 * t ** 3 - 0.000197 * t ** 4;
  } else if (year < 1941) {
    const t = year - 1920;
    dT = 21.2 + 0.84493 * t - 0.0761 * t * t + 0.0020936 * t ** 3;
  } else if (year < 1961) {
    const t = year - 1950;
    dT = 29.07 + 0.407 * t - (t * t) / 233 + t ** 3 / 2547;
  } else if (year < 1986) {
    const t = year - 1975;
    dT = 45.45 + 1.067 * t - (t * t) / 260 - t ** 3 / 718;
  } else if (year < 2005) {
    const t = year - 2000;
    dT =
      63.86 +
      0.3345 * t -
      0.060374 * t * t +
      0.0017275 * t ** 3 +
      0.000651814 * t ** 4 +
      0.00002373599 * t ** 5;
  } else if (year < 2050) {
    const t = year - 2000;
    dT = 62.92 + 0.32217 * t + 0.005589 * t * t;
  } else if (year < 2150) {
    dT = -20 + 32 * ((year - 1820) / 100) ** 2 - 0.5628 * (2150 - year);
  } else {
    dT = -20 + 32 * ((year - 1820) / 100) ** 2;
  }
  return dT;
}

/** 第一个闰秒的生效日（MJD 41317 = 1972-01-01）：此前的“UTC”按 UT1 解释。 */
const FIRST_LEAP_MJD = 41317;

/** TAI − UTC（秒）。 */
export function taiMinusUtc(mjdUtc: number, scales: TimeScales = defaultScales()): number {
  const i = searchIndex(scales.leapSeconds, mjdUtc);
  return (i >= 0 ? scales.leapSeconds[i] : scales.leapSeconds[0])?.offset ?? 0;
}

/**
 * UT1 − UTC（秒）。表内线性插值；闰秒当天用两条同日样本表示阶跃。
 * 晚于末项（未来）按最后 400 天的平均斜率线性外推，并限制在 ±0.9 s 内
 * （IERS 规定 |UT1−UTC| < 0.9 s，外推值仅供参考）。
 * 早于首项返回 undefined，由调用方改用 ΔT 近似。
 */
export function ut1MinusUtc(
  mjdUtc: number,
  scales: TimeScales = defaultScales(),
): number | undefined {
  const t = scales.ut1;
  if (t.length === 0) return undefined;
  const first = t[0]!;
  const last = t[t.length - 1]!;
  if (mjdUtc < first.mjd) return undefined;
  if (mjdUtc >= last.mjd) {
    // 线性外推：取最后 400 天的平均斜率
    let i = t.length - 1;
    while (i > 0 && last.mjd - t[i - 1]!.mjd < 400) i--;
    const ref = t[i]!;
    const span = last.mjd - ref.mjd;
    const slope = span > 0 ? (last.delta - ref.delta) / span : 0;
    const d = last.delta + slope * (mjdUtc - last.mjd);
    return Math.max(-0.9, Math.min(0.9, d));
  }
  const i = searchIndex(t, mjdUtc);
  const hit = t[i]!;
  const next = t[i + 1];
  const span = next ? next.mjd - hit.mjd : 0;
  const f = span > 0 ? (mjdUtc - hit.mjd) / span : 0;
  return hit.delta + (next ? (next.delta - hit.delta) * f : 0);
}

export interface AstroTime {
  /** UTC 儒略日。 */
  jdUtc: number;
  jdTai: number;
  jdTt: number;
  jdTdb: number;
  jdUt1: number;
  /** TT 自 J2000 的儒略世纪数。 */
  tt: number;
  /** TDB 自 J2000 的儒略世纪数。 */
  tdb: number;
  /** UT1 自 J2000 的儒略世纪数。 */
  ut1: number;
  /** TT 自 J2000 的儒略年数（用于星表自行）。 */
  yearsJ2000: number;
}

let cachedScales: { tables: Tables; scales: TimeScales } | null = null;

/** 由系数表里的闰秒表与 UT1−UTC 表构成的默认时间标度（按注入的表缓存）。 */
function defaultScales(): TimeScales {
  const tables = requireTables();
  if (!cachedScales || cachedScales.tables !== tables) {
    cachedScales = {
      tables,
      scales: createTimeScales(
        tables.eop.leapSeconds.map(([mjd, offset]) => ({ mjd, offset })),
        tables.eop.ut1Utc.map(([mjd, delta]) => ({ mjd, delta })),
      ),
    };
  }
  return cachedScales.scales;
}

/**
 * 把 UTC 儒略日换算到各时间尺度。
 * - 1972-01-01 起：闰秒表给出 TAI−UTC（闰秒当天 0 时生效），IERS 表给出 UT1−UTC；
 * - 1973-01-02 之前没有 IERS 数据时，UT1−UTC 由 ΔT = TT − UT1 的近似多项式给出；
 * - 1972 年之前 UTC 并非由闰秒定义，输入的时刻按 UT1（平太阳时）解释，
 *   再用 ΔT 得到 TT —— 这也是历史观测记录所用的时间，Stellarium 同样如此处理。
 */
export function timeFromUtc(jdUtc: number, scales: TimeScales = defaultScales()): AstroTime {
  const mjd = jdUtc - MJD_JD_OFFSET;
  const year = jdToDate(jdUtc) / (365.25 * msPerDay) + 1970;
  let tai: number;
  let dut1: number | undefined;
  if (mjd >= FIRST_LEAP_MJD) {
    tai = taiMinusUtc(mjd, scales);
    dut1 = ut1MinusUtc(mjd, scales);
  } else {
    tai = 0; // 无定义，下面按 UT1 解释
  }
  let jdTai: number;
  let jdTt: number;
  let jdUt1: number;
  if (dut1 === undefined) {
    // 没有 UT1−UTC 数据：输入时刻按 UT1 解释，TT = UT1 + ΔT
    const deltaT = deltaTApproxSeconds(year);
    jdUt1 =
      mjd >= FIRST_LEAP_MJD
        ? jdUtc + tai / SECONDS_PER_DAY + TT_MINUS_TAI / SECONDS_PER_DAY - deltaT / SECONDS_PER_DAY
        : jdUtc;
    jdTt = jdUt1 + deltaT / SECONDS_PER_DAY;
    jdTai = jdTt - TT_MINUS_TAI / SECONDS_PER_DAY;
  } else {
    jdTai = jdUtc + tai / SECONDS_PER_DAY;
    jdTt = jdTai + TT_MINUS_TAI / SECONDS_PER_DAY;
    jdUt1 = jdUtc + dut1 / SECONDS_PER_DAY;
  }
  // TDB − TT：Fairhead 等（1988）/ McCarthy & Luzum 给出的近似式，误差 < 30 µs。
  const g = 357.529 + 0.98560028 * (jdTt - JD_J2000);
  const tdbMinusTt = 0.001657 * sinDeg(g) + 0.000014 * sinDeg(2 * g);
  const jdTdb = jdTt + tdbMinusTt / SECONDS_PER_DAY;
  return {
    jdUtc,
    jdTai,
    jdTt,
    jdTdb,
    jdUt1,
    tt: julianCenturies(jdTt),
    tdb: julianCenturies(jdTdb),
    ut1: julianCenturies(jdUt1),
    yearsJ2000: julianYears(jdTt),
  };
}

export function timeFromDate(ms: number, scales: TimeScales = defaultScales()): AstroTime {
  return timeFromUtc(dateToJd(ms), scales);
}

function sinDeg(deg: number): number {
  return Math.sin(deg * (Math.PI / 180));
}

// ---------------------------------------------------------------------------
// 人类可读格式 ↔ 儒略日（UTC）
// ---------------------------------------------------------------------------

const DAY_MS = SECONDS_PER_DAY * 1000;

/** [Y, M, D, h, m, s]（UTC）→ 儒略日。不处理闰秒。 */
export function calendarToJd(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number {
  return Date.UTC(y, mo - 1, d, h, mi, s) / DAY_MS + JD_UNIX_EPOCH;
}

/** 儒略日（UTC）→ [Y, M, D, h, m, s]。 */
export function jdToCalendar(jd: number): [number, number, number, number, number, number] {
  const dt = new Date(jdToDate(jd));
  return [
    dt.getUTCFullYear(),
    dt.getUTCMonth() + 1,
    dt.getUTCDate(),
    dt.getUTCHours(),
    dt.getUTCMinutes(),
    dt.getUTCSeconds() + dt.getUTCMilliseconds() / 1000,
  ];
}

const pad = (n: number, w: number): string => String(Math.trunc(Math.abs(n))).padStart(w, '0');

/** 儒略日 → ISO 8601（UTC），秒保留 0 位小数。 */
export function jdToIsoUtc(jd: number): string {
  const [y, mo, d, h, mi, s] = jdToCalendar(jd);
  const sec = Math.floor(s);
  return `${pad(y, 4)}-${pad(mo, 2)}-${pad(d, 2)}T${pad(h, 2)}:${pad(mi, 2)}:${pad(sec, 2)}Z`;
}

/** ISO 8601 → 儒略日（UTC）。解析失败返回 NaN。 */
export function isoToJdUtc(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? NaN : dateToJd(ms);
}
