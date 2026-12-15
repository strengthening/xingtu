// 解析 ELP2000-82B 月球理论的数据文件（CDS VI/79，36 个文件），
// 并按官方 Fortran 子程序 ELP82B 的规则把常数修正并入各项幅度。
//
// 三种文件格式（Fortran 读格式）：
//   ELP1–3   主问题       1001: 4i3, 2x, f13.5, 6(2x, f10.2)     → ilu(4), coef(7)
//   其余小表 地球形状/潮汐/相对论/太阳偏心率
//                        1002: 5i3, 1x, f9.5, 1x, f9.5, 1x, f9.3 → iz, ilu(4), pha, x, per
//   ELP10–21 行星摄动     1003: 11i3, 1x, f9.5, 1x, f9.5, 1x, f9.3 → ipla(11), pha, x, per
import { readFileSync } from 'node:fs';

const RAD = 648000 / Math.PI; // 每弧度的角秒数
const ATH = 384747.9806743165;
const AM = 0.074801329518;
const ALFA = 0.002571881335;
const DTASM = (2 * ALFA) / (3 * AM);
const W12 = 1732559343.73604 / RAD;

// 常数修正（拟合到 DE200/LE200）
const DELNU = 0.55604 / RAD / W12;
const DELE = 0.01789 / RAD;
const DELG = -0.08066 / RAD;
const DELNP = -0.06424 / RAD / W12;
const DELEP = -0.12879 / RAD;

const DEG = Math.PI / 180;

/** ELP82B 的常数（与官方 Fortran 的初值一致；辐角多项式按 t 的幂升幂排列，单位弧度）。 */
export const ELP_CONSTANTS = {
  /** w[i][k]：i = 0 月球平黄经 W1、1 W1 − 近地点黄经（W2）、2 升交点平黄经（W3）；k = 0..4 对应 t^k */
  w: [
    [
      (218 + 18 / 60 + 59.95571 / 3600) * DEG,
      1732559343.73604 / RAD,
      -5.8883 / RAD,
      0.6604e-2 / RAD,
      -0.3169e-4 / RAD,
    ],
    [
      (83 + 21 / 60 + 11.67475 / 3600) * DEG,
      14643420.2632 / RAD,
      -38.2776 / RAD,
      -0.45047e-1 / RAD,
      0.21301e-3 / RAD,
    ],
    [
      (125 + 2 / 60 + 40.39816 / 3600) * DEG,
      -6967919.3622 / RAD,
      6.3622 / RAD,
      0.7625e-2 / RAD,
      -0.3586e-4 / RAD,
    ],
  ],
  /** 地球平黄经（k = 0..4） */
  eart: [
    (100 + 27 / 60 + 59.22059 / 3600) * DEG,
    129597742.2758 / RAD,
    -0.0202 / RAD,
    0.9e-5 / RAD,
    0.15e-6 / RAD,
  ],
  /** 太阳近地点平黄经（k = 0..4） */
  peri: [
    (102 + 56 / 60 + 14.42753 / 3600) * DEG,
    1161.2283 / RAD,
    0.5327 / RAD,
    -0.138e-3 / RAD,
    0,
  ],
  /** 黄经总岁差（弧度 / 儒略世纪） */
  preces: 5029.0966 / RAD,
  /** 行星平黄经 p[i][k]：水星 金星 地球 火星 木星 土星 天王星 海王星；k = 0,1 */
  p: [
    [(252 + 15 / 60 + 3.25986 / 3600) * DEG, 538101628.68898 / RAD],
    [(181 + 58 / 60 + 47.28305 / 3600) * DEG, 210664136.43355 / RAD],
    [(100 + 27 / 60 + 59.22059 / 3600) * DEG, 129597742.2758 / RAD],
    [(355 + 25 / 60 + 59.78866 / 3600) * DEG, 68905077.59284 / RAD],
    [(34 + 21 / 60 + 5.34212 / 3600) * DEG, 10925660.42861 / RAD],
    [(50 + 4 / 60 + 38.89694 / 3600) * DEG, 4399609.65932 / RAD],
    [(314 + 3 / 60 + 18.01841 / 3600) * DEG, 1542481.19393 / RAD],
    [(304 + 20 / 60 + 55.19575 / 3600) * DEG, 786550.32074 / RAD],
  ],
  /** 把瞬时黄道转到 J2000 黄道的旋转参数（官方记号 p、q 的多项式，k = 0..4） */
  rotP: [0.10180391e-4, 0.47020439e-6, -0.5417367e-9, -0.2507948e-11, 0.463486e-14],
  rotQ: [-0.113469002e-3, 0.12372674e-6, 0.1265417e-8, -0.1371808e-11, -0.320334e-14],
  a0: 384747.9806448954,
  ath: ATH,
};

type Row = { iv: number; ints: number[]; phase: number; amp: number; timePower: number };

function readRows(file: string, kind: 'main' | 'other' | 'planetary', iv: number): Row[] {
  const rows: Row[] = [];
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    if (raw.trim().length === 0 || /^[A-Za-z*]/.test(raw)) continue;
    let ints: number[];
    let phase: number;
    let amp: number;
    if (kind === 'main') {
      ints = chop(raw, 0, 3, 4);
      const coef = [Number(raw.slice(14, 27))];
      for (let j = 0; j < 6; j++) coef.push(Number(raw.slice(29 + 12 * j, 39 + 12 * j)));
      if (coef.some((x) => !Number.isFinite(x))) {
        throw new Error(`${file}: 无法解析的数据行 “${raw}”`);
      }
      // 按 Fortran：tgv = coef(2) + dtasm·coef(6)；距离项的幅度先乘 (1 − 2Δν/3)；
      // 再加上由 Δν、Δe、Δg、Δe′、Δp 引起的修正。
      let x = coef[0]!;
      const tgv = coef[1]! + DTASM * coef[5]!;
      if (iv === 3) x -= (2 * x * DELNU) / 3;
      x += tgv * (DELNP - AM * DELNU) + coef[2]! * DELG + coef[3]! * DELE + coef[4]! * DELEP;
      rows.push({ iv, ints, phase: 0, amp: x, timePower: 0 });
      continue;
    }
    let period: number;
    if (kind === 'other') {
      ints = chop(raw, 0, 3, 5);
      phase = Number(raw.slice(16, 25));
      amp = Number(raw.slice(26, 35));
      period = Number(raw.slice(36, 45));
    } else {
      ints = chop(raw, 0, 3, 11);
      phase = Number(raw.slice(34, 43));
      amp = Number(raw.slice(44, 53));
      period = Number(raw.slice(54, 63));
    }
    void period;
    if ([...ints, phase, amp].some((x) => !Number.isFinite(x))) {
      throw new Error(`${file}: 无法解析的数据行 “${raw}”`);
    }
    // 末列是该项的周期（年），Fortran 读入后并不使用，忽略。
    rows.push({ iv, ints, phase: phase * DEG, amp, timePower: 0 });
  }
  return rows;
}

/** 从 start 起，按宽 width 连续读 n 个整数（Fortran Iw 格式，空格视为 0）。 */
function chop(line: string, start: number, width: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = line.slice(start + i * width, start + (i + 1) * width).trim();
    out.push(s.length === 0 ? 0 : Number(s));
  }
  return out;
}

export interface ElpTables {
  /** 主问题三张表（经度 / 纬度 / 距离），每行 [i1,i2,i3,i4,幅度] */
  main: [Float64Array, Float64Array, Float64Array];
  /** 地球形状、潮汐、相对论、太阳偏心率项，每行 9 个数 [iv,iz,i1,i2,i3,i4,相位,幅度,时间幂] */
  other: Float64Array;
  /** 行星摄动项，每行 16 个数 [iv,a1..a11,相位,幅度,表号,时间幂] */
  planetary: Float64Array;
  stats: Record<string, { total: number; kept: number }>;
}

/** 文件号 → 贡献的坐标：1 经度、2 纬度、3 距离。 */
const coordOf = (file: number): number => ((file - 1) % 3) + 1;

/**
 * @param prec 截断水平（相对，与 Fortran 的 prec 同义）：经纬度阈值 = prec·206264.8″，距离阈值 = prec·384747.98 km
 */
export function parseElp82b(elpDir: string, prec: number): ElpTables {
  const preLon = prec * RAD;
  const preDist = prec * ATH;
  const stats: Record<string, { total: number; kept: number }> = {};
  const bump = (name: string, total: number, kept: number): void => {
    stats[name] = { total, kept };
  };

  // —— 主问题 ELP1–3 ——
  const main: [Float64Array, Float64Array, Float64Array] = [
    new Float64Array(0),
    new Float64Array(0),
    new Float64Array(0),
  ];
  for (let f = 1; f <= 3; f++) {
    const rows = readRows(`${elpDir}/ELP${f}`, 'main', coordOf(f));
    const kept = rows.filter((r) => Math.abs(r.amp) >= (f === 3 ? preDist : preLon));
    main[f - 1] = Float64Array.from(kept.flatMap((r) => [...r.ints, r.amp]));
    bump(`ELP${f}`, rows.length, kept.length);
  }

  // —— 地球形状 / 潮汐 / 相对论 / 太阳偏心率：ELP4–9、22–36 ——
  const other: number[] = [];
  for (let f = 4; f <= 36; f++) {
    if (f >= 10 && f <= 21) continue;
    const iv = coordOf(f);
    // Fortran：ELP7–9 与 ELP25–27 的幅度乘 t，ELP34–36 乘 t²
    const timePower = (f >= 7 && f <= 9) || (f >= 25 && f <= 27) ? 1 : f >= 34 ? 2 : 0;
    const rows = readRows(`${elpDir}/ELP${f}`, 'other', iv);
    const kept = rows.filter((r) => Math.abs(r.amp) >= (iv === 3 ? preDist : preLon));
    for (const r of kept) other.push(iv, ...r.ints, r.phase, r.amp, timePower);
    bump(`ELP${f}`, rows.length, kept.length);
  }

  // —— 行星摄动 ELP10–21 ——
  const planetary: number[] = [];
  for (let f = 10; f <= 21; f++) {
    const iv = coordOf(f);
    const table = f <= 15 ? 1 : 2;
    // Fortran：ELP13–15 与 ELP19–21 的幅度乘 t
    const timePower = (f >= 13 && f <= 15) || (f >= 19 && f <= 21) ? 1 : 0;
    const rows = readRows(`${elpDir}/ELP${f}`, 'planetary', iv);
    const kept = rows.filter((r) => Math.abs(r.amp) >= (iv === 3 ? preDist : preLon));
    for (const r of kept) planetary.push(iv, ...r.ints, r.phase, r.amp, table, timePower);
    bump(`ELP${f}`, rows.length, kept.length);
  }

  return {
    main,
    other: Float64Array.from(other),
    planetary: Float64Array.from(planetary),
    stats,
  };
}
