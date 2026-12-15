// 把 ERFA/SOFA 风格的 C 数值表达式机械地解析成 t 的多项式系数。
//
// 这些函数体都是形如
//     a = fmod( 485868.249036 + t*(1717915923.2178 + t*(31.8792 + ...)), TURNAS ) * DAS2R;
// 的嵌套 Horner 形式。与其手抄系数（容易出错），不如在这里做一个小型
// 递归下降求值器，直接得到 [c0, c1, c2, …]，再在运行时用 Horner 法求值。

export type Poly = number[];

/** 多项式加。 */
export function padd(a: Poly, b: Poly): Poly {
  const n = Math.max(a.length, b.length);
  const r: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) r[i] = (a[i] ?? 0) + (b[i] ?? 0);
  return trim(r);
}

export function pneg(a: Poly): Poly {
  return trim(a.map((x) => -x));
}

export function psub(a: Poly, b: Poly): Poly {
  return padd(a, pneg(b));
}

export function pmul(a: Poly, b: Poly): Poly {
  const r: number[] = new Array(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) r[i + j]! += a[i]! * b[j]!;
  }
  return trim(r);
}

function isConst(p: Poly): boolean {
  return p.length <= 1;
}

/** 除法：只支持除以常数多项式。 */
export function pdiv(a: Poly, b: Poly): Poly {
  if (!isConst(b)) throw new Error('多项式除法的除数必须是常数');
  const d = b[0]!;
  return trim(a.map((x) => x / d));
}

/** 去掉高次近似为零的系数。 */
function trim(p: number[]): Poly {
  while (p.length > 1 && Math.abs(p[p.length - 1]!) < 1e-300) p.pop();
  return p;
}

export function peval(p: Poly, t: number): number {
  let r = 0;
  for (let i = p.length - 1; i >= 0; i--) r = r * t + p[i]!;
  return r;
}

type Tok = { k: 'num'; v: number } | { k: 'id'; v: string } | { k: 'op'; v: string };

const ERFA_CONSTANTS: Record<string, number> = {
  ERFA_DAS2R: Math.PI / (180 * 3600),
  ERFA_D2PI: 2 * Math.PI,
  ERFA_DPI: Math.PI,
  ERFA_TURNAS: 1296000,
  ERFA_DJ00: 2451545.0,
  ERFA_DJC: 36525,
  ERFA_DAYSEC: 86400,
  ERFA_DS2R: Math.PI / 43200,
  ERFA_DD2R: Math.PI / 180,
};

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:((?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?)|([A-Za-z_]\w*)|(.))/y;
  let i = 0;
  while (i < src.length) {
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m || m[0].length === 0) break;
    i += m[0].length;
    if (m[1] !== undefined) out.push({ k: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ k: 'id', v: m[2] });
    else if (m[3] !== undefined && m[3] !== ' ') out.push({ k: 'op', v: m[3] });
  }
  return out;
}

/** 支持的 C 子集：数字、标识符、+ - * /、括号、一元正负、fmod(a,b)（取 a）。 */
export function parsePolynomial(expr: string): Poly {
  // 去掉注释
  const src = expr.replace(/\/\*.*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ');
  const toks = tokenize(src);
  let pos = 0;

  const peek = (): Tok | undefined => toks[pos];
  const next = (): Tok => {
    const t = toks[pos];
    if (!t) throw new Error(`表达式意外结束：${expr}`);
    pos++;
    return t;
  };
  const expectOp = (v: string): void => {
    const t = next();
    if (t.k !== 'op' || t.v !== v)
      throw new Error(`期望 “${v}”，实际为 ${JSON.stringify(t)}：${expr}`);
  };

  function primary(): Poly {
    const t = next();
    if (t.k === 'num') return [t.v];
    if (t.k === 'op' && t.v === '(') {
      const p = exprP();
      expectOp(')');
      return p;
    }
    if (t.k === 'op' && (t.v === '-' || t.v === '+')) {
      const p = primary();
      return t.v === '-' ? pneg(p) : p;
    }
    if (t.k === 'id') {
      if (t.v === 't') return [0, 1];
      if (t.v === 'fmod') {
        expectOp('(');
        const a = exprP();
        expectOp(',');
        // 模数本身：求值后丢弃
        const b = exprP();
        expectOp(')');
        if (!isConst(b)) throw new Error(`fmod 的模数必须是常数：${expr}`);
        return a;
      }
      if (t.v in ERFA_CONSTANTS) return [ERFA_CONSTANTS[t.v]!];
      if (t.v === 'fabs' || t.v === 'abs') {
        expectOp('(');
        const a = exprP();
        expectOp(')');
        return a;
      }
      throw new Error(`未知标识符 “${t.v}”：${expr}`);
    }
    throw new Error(`意外的记号 ${JSON.stringify(t)}：${expr}`);
  }

  function term(): Poly {
    let a = primary();
    for (;;) {
      const t = peek();
      if (t && t.k === 'op' && (t.v === '*' || t.v === '/')) {
        next();
        const b = primary();
        a = t.v === '*' ? pmul(a, b) : pdiv(a, b);
      } else return a;
    }
  }

  function exprP(): Poly {
    let a = term();
    for (;;) {
      const t = peek();
      if (t && t.k === 'op' && (t.v === '+' || t.v === '-')) {
        next();
        const b = term();
        a = t.v === '+' ? padd(a, b) : psub(a, b);
      } else return a;
    }
  }

  const result = exprP();
  if (pos !== toks.length) throw new Error(`表达式尾部有多余内容：${expr}`);
  return result;
}

/** 去掉块注释与行注释。 */
export function stripComments(src: string): string {
  return src.replace(/\/\*.*?\*\//gs, ' ').replace(/\/\/[^\n]*$/gm, ' ');
}

/**
 * 从函数体里取出 “lhs = rhs;” 的 rhs（第一个以分号结束的表达式）。
 * lhs 可以是变量名或 “*指针” 形式。
 */
export function findAssignment(body: string, lhs: string): string {
  const re = new RegExp(`(?:^|[^\\w.])(\\*?${lhs})\\s*=\\s*([^;]+);`, 'm');
  const m = re.exec(body);
  if (!m) throw new Error(`找不到赋值 ${lhs} = …;`);
  return m[2]!;
}
