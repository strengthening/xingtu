// 解析 VSOP87 原始序列文件（CDS VI/81）。
//
// 每行 14 个整数之后有 5 个实数，但官方 Fortran 只读最后 3 个
// （格式 1002：79x, f18.11, f14.11, f20.11），即 A、B、C：
//     变量 = Σ_k T^k · Σ_n A_n · cos(B_n + C_n·T)
// 这里按固定列宽读取，并用“每行最后三个空白分隔的数”做交叉校验。
import { readFileSync } from 'node:fs';

export const BODY_NAMES = ['mer', 'ven', 'ear', 'mar', 'jup', 'sat', 'ura', 'nep'] as const;
export type BodyName = (typeof BODY_NAMES)[number];

/** 行星半长轴（AU），取自官方 Fortran，仅用于报告。 */
export const SEMI_MAJOR_AXIS: Record<BodyName | 'sun', number> = {
  sun: 0.01,
  mer: 0.3871,
  ven: 0.7233,
  ear: 1.0,
  mar: 1.5237,
  jup: 5.2026,
  sat: 9.5549,
  ura: 19.2181,
  nep: 30.1096,
};

/** 一个 VSOP87 文件解析后的序列：每行 5 个数 [ic, it, A, B, C]。 */
export interface VsopSeries {
  file: string;
  terms: Float64Array;
  totalTerms: number;
  keptTerms: number;
  seriesCount: number;
}

function field(s: string): number {
  const v = Number(s);
  if (!Number.isFinite(v)) throw new Error(`无法解析数字 “${s}”`);
  return v;
}

/**
 * 解析一个 VSOP87 文件，保留满足 |A| ≥ minAmp[it] 的项（minAmp 以 T 的幂为索引）。
 */
export function parseVsop87File(file: string, minAmp: readonly number[]): VsopSeries {
  const lines = readFileSync(file, 'utf8').split('\n');
  const kept: number[] = [];
  let ic = 0;
  let it = 0;
  let remaining = 0;
  let series = 0;
  let total = 0;

  for (const raw of lines) {
    if (raw.trim().length === 0) continue;
    if (/^\s*VSOP87\b/.test(raw)) {
      const h = /VARIABLE\s+(\d)\s+\(XYZ\)\s+\*T\*\*(\d)\s+(\d+)\s+TERMS/.exec(raw);
      if (!h) throw new Error(`无法识别的 VSOP87 标题行：${raw}`);
      if (remaining !== 0) throw new Error(`上一组序列的项数与标题声明不符：${file}`);
      ic = Number(h[1]);
      it = Number(h[2]);
      remaining = Number(h[3]);
      series++;
      continue;
    }
    if (remaining <= 0) throw new Error(`多余的 VSOP87 数据行：${raw}`);

    // 固定列宽（Fortran 格式 1002）
    const a = field(raw.slice(79, 97));
    const b = field(raw.slice(97, 111));
    const c = field(raw.slice(111, 131));
    // 交叉校验：按空白切分后的最后三个数
    const toks = raw.trim().split(/\s+/);
    if (Math.abs(field(toks[toks.length - 3]!) - a) > 1e-14) {
      throw new Error(`VSOP87 固定列宽读数与空白切分不一致：${raw}`);
    }

    total++;
    remaining--;
    if (Math.abs(a) >= (minAmp[it] ?? 0)) kept.push(ic, it, a, b, c);
  }
  if (remaining !== 0) throw new Error(`文件在序列中途结束：${file}`);

  return {
    file,
    terms: new Float64Array(kept),
    totalTerms: total,
    keptTerms: kept.length / 5,
    seriesCount: series,
  };
}
