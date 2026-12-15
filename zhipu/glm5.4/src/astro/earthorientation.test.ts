// 用 ERFA 官方测试向量（t_erfa_c.c，随系数表一起生成）核对岁差章动与恒星时的实现。
import { describe, expect, it } from 'vitest';
import {
  anpm,
  centuries,
  cioLocator,
  earthRotationAngle,
  equationOfOrigins,
  fwAngles,
  gast06a,
  gmst82,
  npbMatrix,
  nutation,
  nutationArgs,
  obliquity,
} from './earthorientation.ts';
import { type ErfaTestVector, requireTables } from './tables.ts';
import type { Mat3 } from './vector.ts';

function vector(fn: string): ErfaTestVector {
  const v = requireTables().earthOrientation.testVectors.find((x) => x.fn === fn);
  if (!v) throw new Error(`缺少测试向量 ${fn}`);
  return v;
}

const ARGS: Record<string, keyof ReturnType<typeof nutationArgs>> = {
  fapa03: 'apa',
  fal03: 'l',
  faf03: 'f',
  faom03: 'om',
  fame03: 'me',
  fave03: 've',
  fae03: 'ea',
  fama03: 'ma',
  faju03: 'ju',
  fasa03: 'sa',
  faur03: 'ur',
};

describe('地球定向：IAU 2006 岁差 + IAU 2000A 章动（对照 ERFA 官方测试向量）', () => {
  it('pfw06：Fukushima-Williams 四个岁差角', () => {
    const v = vector('pfw06');
    const a = fwAngles(centuries(v.args[0]!, v.args[1]!));
    for (const c of v.cases) expect(a[c.label as keyof typeof a]).toBeCloseTo(c.expected, 16);
  });

  it('obl06：IAU 2006 平交角', () => {
    const v = vector('obl06');
    expect(obliquity(centuries(v.args[0]!, v.args[1]!))).toBeCloseTo(v.cases[0]!.expected, 16);
  });

  it('nut06a：章动（与官方容差 1e-13 rad 相当）', () => {
    const v = vector('nut06a');
    const n = nutation(centuries(v.args[0]!, v.args[1]!));
    expect(Math.abs(n.dpsi - v.cases[0]!.expected)).toBeLessThan(1e-13);
    expect(Math.abs(n.deps - v.cases[1]!.expected)).toBeLessThan(1e-13);
  });

  it('pnm06a：偏差-岁差-章动矩阵', () => {
    const v = vector('pnm06a');
    const m = npbMatrix(centuries(v.args[0]!, v.args[1]!));
    for (const c of v.cases) {
      const row = Number(c.label[0]) - 1;
      const col = Number(c.label[1]) - 1;
      expect(Math.abs(m[row * 3 + col]! - c.expected)).toBeLessThan(c.tol);
    }
  });

  it.each(Object.entries(ARGS))('%s：基本辐角（按模 2π）', (fn, name) => {
    const v = vector(fn);
    const got = nutationArgs(v.args[0]!)[name];
    expect(Math.abs(anpm(got - v.cases[0]!.expected))).toBeLessThan(v.cases[0]!.tol);
  });

  it('s06：CIO 定位参数', () => {
    const v = vector('s06');
    const got = cioLocator(centuries(v.args[0]!, v.args[1]!), v.vars.x!, v.vars.y!);
    expect(Math.abs(got - v.cases[0]!.expected)).toBeLessThan(v.cases[0]!.tol);
  });

  it('eors：原点方程', () => {
    const v = vector('eors');
    const r = v.vars;
    const g = (i: number, j: number): number => r[`rnpb.${i}.${j}`]!;
    const rnpb: Mat3 = [
      g(0, 0),
      g(0, 1),
      g(0, 2),
      g(1, 0),
      g(1, 1),
      g(1, 2),
      g(2, 0),
      g(2, 1),
      g(2, 2),
    ];
    expect(Math.abs(equationOfOrigins(rnpb, r.s!) - v.cases[0]!.expected)).toBeLessThan(
      v.cases[0]!.tol,
    );
  });

  it('era00：地球自转角', () => {
    const v = vector('era00');
    expect(
      Math.abs(earthRotationAngle(v.args[0]!, v.args[1]!) - v.cases[0]!.expected),
    ).toBeLessThan(1e-12);
  });

  it('gmst82 与 gst06a：格林尼治恒星时', () => {
    const g = vector('gmst82');
    expect(Math.abs(gmst82(g.args[0]!, g.args[1]!) - g.cases[0]!.expected)).toBeLessThan(1e-12);
    const v = vector('gst06a');
    const got = gast06a(v.args[0]!, v.args[1]!, v.args[2]!, v.args[3]!);
    expect(Math.abs(got - v.cases[0]!.expected)).toBeLessThan(1e-12);
  });
});
