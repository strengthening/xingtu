// 用 ERFA 官方测试向量（随系数表一起生成，存在清单里）核对运行时的地球定向实现。
// 由 scripts/build-tables.ts 在写出系数表并注入注册表之后调用；向量从注册表里取，
// 所以这里核对的是磁盘上那一份文件，而不是内存里的中间结果。
import {
  cioLocator,
  earthRotationAngle,
  equationOfOrigins,
  fwAngles,
  gast06a,
  gmst82,
  nutation,
  nutationArgs,
  npbMatrix,
  obliquity,
  centuries,
  anpm,
} from '../../src/astro/earthorientation.ts';
import type { Mat3 } from '../../src/astro/vector.ts';
import { type ErfaTestVector, requireTables } from '../../src/astro/tables.ts';

interface Check {
  name: string;
  got: number;
  expected: number;
  tol: number;
}

function vector(fn: string): ErfaTestVector {
  const v = requireTables().earthOrientation.testVectors.find((x) => x.fn === fn);
  if (!v) throw new Error(`缺少测试向量 ${fn}`);
  return v;
}

/**
 * @param verbose 逐项打印误差（否则只打印汇总行）
 * @returns 全部通过返回 true（共 32 项）
 */
export function verifyTables(verbose = true): boolean {
  const checks: Check[] = [];
  const add = (name: string, got: number, expected: number, tol: number): void => {
    checks.push({ name, got, expected, tol });
  };
  const [d1, d2] = vector('pfw06').args as [number, number];

  {
    const v = vector('pfw06');
    const a = fwAngles(centuries(d1, d2));
    for (const c of v.cases)
      add(`pfw06.${c.label}`, a[c.label as keyof typeof a], c.expected, c.tol);
  }
  {
    const v = vector('obl06');
    add(
      'obl06',
      obliquity(centuries(v.args[0]!, v.args[1]!)),
      v.cases[0]!.expected,
      v.cases[0]!.tol,
    );
  }
  {
    const v = vector('nut06a');
    const n = nutation(centuries(v.args[0]!, v.args[1]!));
    add('nut06a.dpsi', n.dpsi, v.cases[0]!.expected, v.cases[0]!.tol);
    add('nut06a.deps', n.deps, v.cases[1]!.expected, v.cases[1]!.tol);
  }
  {
    const v = vector('pnm06a');
    const m = npbMatrix(centuries(d1, d2));
    for (const c of v.cases) {
      const row = Number(c.label[0]) - 1;
      const col = Number(c.label[1]) - 1;
      add(`pnm06a.${c.label}`, m[row * 3 + col]!, c.expected, c.tol);
    }
  }
  {
    const v = vector('gmst82');
    add('gmst82', gmst82(v.args[0]!, v.args[1]!), v.cases[0]!.expected, v.cases[0]!.tol);
  }
  {
    const v = vector('era00');
    add('era00', earthRotationAngle(v.args[0]!, v.args[1]!), v.cases[0]!.expected, v.cases[0]!.tol);
  }
  {
    // 基本辐角（ERFA 测试在 t = 0.80 处）：测试函数名 → 本实现的辐角名
    const names: Record<string, keyof ReturnType<typeof nutationArgs>> = {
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
    const args = nutationArgs(vector('fal03').args[0]!);
    for (const [fn, name] of Object.entries(names)) {
      const v = vector(fn);
      // 辐角只出现在三角函数里，按模 2π 比较
      add(fn, anpm(args[name] - v.cases[0]!.expected), 0, v.cases[0]!.tol);
    }
  }
  {
    const v = vector('s06');
    const { x, y } = v.vars;
    if (x === undefined || y === undefined) throw new Error('s06 测试缺少 x、y');
    add(
      's06',
      cioLocator(centuries(v.args[0]!, v.args[1]!), x, y),
      v.cases[0]!.expected,
      v.cases[0]!.tol,
    );
  }
  {
    const v = vector('eors');
    const r = v.vars;
    const g = (i: number, j: number): number => {
      const x = r[`rnpb.${i}.${j}`];
      if (x === undefined) throw new Error('eors 测试缺少 rnpb');
      return x;
    };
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
    if (r.s === undefined) throw new Error('eors 测试缺少 s');
    add('eors', equationOfOrigins(rnpb, r.s), v.cases[0]!.expected, v.cases[0]!.tol);
  }
  {
    const v = vector('gst06a');
    const [u1, u2, t1, t2] = v.args as [number, number, number, number];
    add('gst06a', gast06a(u1, u2, t1, t2), v.cases[0]!.expected, v.cases[0]!.tol);
  }

  let ok = true;
  let worst = 0;
  for (const c of checks) {
    const err = Math.abs(c.got - c.expected);
    const pass = err <= c.tol;
    worst = Math.max(worst, err / c.tol);
    if (!pass) ok = false;
    if (verbose || !pass) {
      console.log(
        `  ${pass ? '✓' : '✗'} ${c.name.padEnd(14)} 误差 ${err.toExponential(2)}（容差 ${c.tol.toExponential(1)}）`,
      );
    }
  }
  console.log(`  共 ${checks.length} 项；最差项达到官方容差的 ${(worst * 100).toFixed(2)}%`);
  return ok;
}
