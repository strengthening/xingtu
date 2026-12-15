// 历表系数表的编解码、同步注册表与浏览器加载器（文件格式见 tables.ts 头注释）。
// 真实生成的 data/build/web/tables 由 tests/setup.ts 在每个测试文件之前注入。
import { describe, expect, it } from 'vitest';
import {
  clearTables,
  decodeTables,
  encodeTables,
  getTables,
  loadTables,
  NUTATION_ARGS,
  requireTables,
  setTables,
  TABLES_FORMAT,
  VSOP_BODIES,
  type TableData,
  type Tables,
  type TablesMeta,
  type VsopTables,
} from './tables.ts';

const DEG = Math.PI / 180;
const meta: TablesMeta = { eopRange: { fromMjd: 41684, toMjd: 61755 }, credits: ['test'] };

/** 一份形状完整但很小的表（各数组的长度取合法的最小值）。 */
function sample(): TableData {
  const row = (n: number, f: (i: number) => number): Float64Array =>
    Float64Array.from({ length: n }, (_, i) => f(i));
  return {
    earthOrientation: {
      argPolys: Object.fromEntries(NUTATION_ARGS.map((k, i) => [k, [i, i + 0.5]])) as Record<
        (typeof NUTATION_ARGS)[number],
        number[]
      >,
      fwPolys: { gamb: [1.5], phib: [2.5], psib: [3.5], epsa: [84381.448, -46.8] },
      gmst82: { a: 24110.54841, b: 8640184.812866, c: 0.093104, d: -6.2e-6 },
      nutLs: row(11, (i) => i + 1),
      nutPl: row(17, (i) => i + 1),
      nutInfo: {
        unitUas: 0.1,
        totalLs: 1,
        keptLs: 1,
        totalPl: 1,
        keptPl: 1,
        dpsipi: 0.4697e-6,
        fj2: -2.7774e-6,
      },
      s06: {
        sp: [-94e-6, 3808e-6, -122e-6, -72574e-6, 27e-6, 15e-6],
        terms: [row(10, (i) => i), row(20, (i) => i + 100)],
      },
      testVectors: [
        {
          fn: 'pfw06',
          args: [2400000.5, 53736.0],
          vars: { x: 1 },
          cases: [{ label: 'gamb', expected: -0.22434445363, tol: 1e-11 }],
        },
      ],
    },
    vsop: Object.fromEntries(
      VSOP_BODIES.map((b) => [
        b,
        row(5, (i) => (i === 0 ? 1 : i === 1 ? 0 : i) + (b === 'ear' ? 0 : 1)),
      ]),
    ) as VsopTables,
    elp: {
      constants: {
        w: [
          [0, 1, 2, 3, 4],
          [5, 6, 7, 8, 9],
          [10, 11, 12, 13, 14],
        ],
        eart: [100.46645683 * DEG, 35999.37306329 * DEG, 0],
        peri: [102.93734808 * DEG, 6189.03235878 * DEG, 0],
        preces: 5029.0966 * DEG,
        p: [
          [1, 2],
          [3, 4],
          [5, 6],
          [7, 8],
        ],
        rotP: [2.660974e-7, -4.31944e-7],
        rotQ: [-3.73468e-8, 6.10494e-8],
        a0: 384747.98,
        ath: 1,
      },
      mainLon: row(5, (i) => i + 0.25),
      mainLat: row(10, (i) => i + 0.5),
      mainDist: row(5, (i) => i + 0.75),
      other: row(18, (i) => i + 1),
      planetary: row(16, (i) => i + 2),
    },
    eop: {
      leapSeconds: [
        [41317, 10],
        [41499, 11],
        [57754, 37],
      ],
      ut1Utc: [
        [41684, 0.7267],
        [41700, 0.7],
        [41701, -0.3],
      ],
      polarMotion: [
        [41684, 0.1173, 0.28],
        [41714, 0.12, 0.27],
      ],
    },
  };
}

/** 逐元素比较（NaN 也算相等），并确认 s06.terms 仍按原来的分段切开。 */
function expectSameTables(a: TableData, b: TableData): void {
  const same = (x: ArrayLike<number>, y: ArrayLike<number>): void => {
    expect(x.length).toBe(y.length);
    for (let i = 0; i < x.length; i++) expect(x[i]).toBe(y[i]);
  };
  const e = a.earthOrientation;
  const f = b.earthOrientation;
  for (const k of NUTATION_ARGS) expect(f.argPolys[k]).toEqual(e.argPolys[k]);
  expect(f.fwPolys).toEqual(e.fwPolys);
  expect(f.gmst82).toEqual(e.gmst82);
  expect(f.nutInfo).toEqual(e.nutInfo);
  expect(f.s06.sp).toEqual(e.s06.sp);
  expect(f.s06.terms.length).toBe(e.s06.terms.length);
  e.s06.terms.forEach((t, i) => same(f.s06.terms[i]!, t));
  expect(f.testVectors).toEqual(e.testVectors);
  same(f.nutLs, e.nutLs);
  same(f.nutPl, e.nutPl);
  for (const body of VSOP_BODIES) same(b.vsop[body], a.vsop[body]);
  expect(b.elp.constants).toEqual(a.elp.constants);
  same(b.elp.mainLon, a.elp.mainLon);
  same(b.elp.mainLat, a.elp.mainLat);
  same(b.elp.mainDist, a.elp.mainDist);
  same(b.elp.other, a.elp.other);
  same(b.elp.planetary, a.elp.planetary);
  expect(b.eop).toEqual(a.eop);
}

type Json = Record<string, unknown>;

const part = (o: unknown): Json => o as Json;

/** 在合法清单上做一处破坏，解码必须报错；返回 ArrayBuffer 表示改的是 bin。 */
function expectRejected(
  sabotage: (manifest: Json, bin: ArrayBuffer) => Json | ArrayBuffer,
  pattern: RegExp,
): void {
  const { json, bin } = encodeTables(sample(), meta);
  const manifest: Json = JSON.parse(json);
  const out = sabotage(manifest, bin);
  if (out instanceof ArrayBuffer) expect(() => decodeTables(manifest, out)).toThrow(pattern);
  else expect(() => decodeTables(out, bin)).toThrow(pattern);
}

describe('历表系数表：编解码', () => {
  it('编码 → 解码往返一致，数组是 bin 上的零拷贝视图', () => {
    const data = sample();
    const { json, bin } = encodeTables(data, meta);
    const manifest = JSON.parse(json);
    expect(manifest.format).toBe(TABLES_FORMAT);
    expect(manifest.bytes).toBe(bin.byteLength);
    const t = decodeTables(manifest, bin);
    expectSameTables(data, t);
    expect(t.eopRange).toEqual(meta.eopRange);
    expect(t.credits).toEqual(meta.credits);

    // 大数组按清单首尾相接地铺满 bin；解码结果直接引用 bin（没有拷贝）
    const ranges = Object.values(manifest.arrays) as [number, number][];
    let at = 0;
    for (const [start, length] of ranges) {
      expect(start).toBe(at);
      at += length;
    }
    expect(at * 8).toBe(bin.byteLength);
    expect(t.vsop.mer.buffer).toBe(bin);
    expect(t.vsop.mer.byteOffset).toBe(0);
    expect(t.elp.planetary.byteOffset).toBe((at - t.elp.planetary.length) * 8);

    // 再编码一次与原文件逐字节相同（清单里没有时间戳等不确定内容）
    const again = encodeTables(t, t);
    expect(again.json).toBe(json);
    expect(new Uint8Array(again.bin)).toEqual(new Uint8Array(bin));
  });

  it('拒绝格式版本不符、长度不符与越界的文件', () => {
    expectRejected((m) => ({ ...m, format: 'xingtu-tables/2' }), /不受支持/);
    expectRejected((_, bin) => bin.slice(0, bin.byteLength - 8), /字节/);
    expectRejected((m) => {
      part(m.arrays)['vsop.ear'] = [0, 1e9];
      return m;
    }, /越界/);
    expectRejected((m) => {
      part(m.arrays)['vsop.ear'] = [0, 3];
      return m;
    }, /倍数/);
    expectRejected((m) => {
      delete part(m.arrays)['elp.other'];
      return m;
    }, /缺少数组/);
    expect(() => decodeTables([], new ArrayBuffer(8))).toThrow(/不是对象/);
    expect(() => decodeTables(null, new ArrayBuffer(0))).toThrow(/不是对象/);
  });

  it('拒绝内容自相矛盾的清单', () => {
    expectRejected((m) => {
      part(part(m.data).nutInfo).keptLs = 2;
      return m;
    }, /行数/);
    expectRejected((m) => {
      m.s06Counts = [10, 10];
      return m;
    }, /s06Counts/);
    expectRejected((m) => {
      part(m.data).ut1Utc = [
        [41684, 0.7],
        [41700, 0.1],
        [41690, 0.2],
      ];
      return m;
    }, /升序/);
    expectRejected((m) => {
      part(part(m.data).gmst82).a = 'x';
      return m;
    }, /gmst82.a/);
    expectRejected((m) => {
      const vectors = part(m.data).testVectors as { cases: { expected: unknown }[] }[];
      vectors[0]!.cases[0]!.expected = null;
      return m;
    }, /testVectors/);
  });
});

describe('历表系数表：注册表与加载器', () => {
  it('requireTables：未加载时抛错，加载后返回注入的对象；不支持的格式版本不能注入', () => {
    const t = getTables();
    expect(t).not.toBeNull();
    try {
      clearTables();
      expect(getTables()).toBeNull();
      expect(() => requireTables()).toThrow(/尚未加载/);
      const bogus = { ...t!, format: 'xingtu-tables/0' } as unknown as Tables;
      expect(() => setTables(bogus)).toThrow(/不受支持/);
      setTables(t!);
      expect(requireTables()).toBe(t);
    } finally {
      setTables(t!);
    }
  });

  it('loadTables：并发调用只取一次，失败后可以重试', async () => {
    const saved = getTables();
    const { json, bin } = encodeTables(sample(), meta);
    const urls: string[] = [];
    let fail = true;
    const fetchImpl = async (url: string): Promise<Response> => {
      urls.push(url);
      if (fail) return new Response('not found', { status: 404 });
      return url.endsWith('.json') ? new Response(json) : new Response(bin);
    };
    try {
      clearTables();
      const a = loadTables('https://example.test/tables/', fetchImpl);
      const b = loadTables('https://example.test/tables/', fetchImpl);
      expect(a).toBe(b);
      await expect(a).rejects.toThrow(/404.*pnpm data:tables/);
      expect(urls).toEqual([
        'https://example.test/tables/tables.json',
        'https://example.test/tables/tables.bin',
      ]);
      // 失败后注册表仍是空的，再次调用会重新请求
      expect(getTables()).toBeNull();
      fail = false;
      const t = await loadTables('https://example.test/tables/', fetchImpl);
      expect(urls.length).toBe(4);
      expect(t.eop.leapSeconds.length).toBe(3);
      expect(await loadTables('https://example.test/tables/', fetchImpl)).toBe(t);
      expect(urls.length).toBe(4);
    } finally {
      clearTables();
      setTables(saved!);
    }
  });
});

describe('历表系数表：生成的文件（data/build/web/tables）', () => {
  const t: Tables = requireTables();

  it('格式与出处', () => {
    expect(t.format).toBe(TABLES_FORMAT);
    expect(t.credits.join(' ')).toMatch(/ERFA/);
    expect(t.credits.join(' ')).toMatch(/VSOP87/);
    expect(t.credits.join(' ')).toMatch(/ELP2000-82B/);
    expect(t.credits.join(' ')).toMatch(/IERS/);
    expect(t.eopRange.fromMjd).toBe(41684); // 1973-01-02
    expect(t.eopRange.toMjd).toBe(t.eop.ut1Utc.at(-1)![0]);
  });

  it('IAU 2000A 章动表完整（678 个日月项 + 687 个行星项），首项与公认值一致', () => {
    const e = t.earthOrientation;
    expect(e.nutLs.length / 11).toBe(678);
    expect(e.nutPl.length / 17).toBe(687);
    expect(e.nutInfo).toMatchObject({
      unitUas: 0.1,
      totalLs: 678,
      keptLs: 678,
      totalPl: 687,
      keptPl: 687,
    });
    // 日月项第一行（Ω 的项；幅度单位 0.1 µas）：−17.2064161″ − 0.0174666″ t ｜ 3.3386″ + 9.2052331″ t
    expect(Array.from(e.nutLs.slice(0, 11))).toEqual([
      0, 0, 0, 0, 1, -172064161, -174666, 33386, 92052331, 9086, 15377,
    ]);
    // 行星项第一行（地球平黄经 8 倍的项）：(0, 0, 0, 0, 0, 0, 8, −16, 4, 5, 0, 0, 0)｜1440
    expect(Array.from(e.nutPl.slice(0, 17))).toEqual([
      0, 0, 0, 0, 0, 0, 8, -16, 4, 5, 0, 0, 0, 1440, 0, 0, 0,
    ]);
    // CIO 定位参数级数：t 的 0..4 次幂各 33 / 3 / 25 / 4 / 1 行，共 66 行；多项式与 ERFA s06.c 的 sp[] 一致
    expect(e.s06.terms.map((a) => a.length / 10)).toEqual([33, 3, 25, 4, 1]);
    expect(e.s06.sp).toEqual([94e-6, 3808.65e-6, -122.68e-6, -72574.11e-6, 27.98e-6, 15.62e-6]);
    // 月球平近点角在 J2000 的值 134.96340251°（弧度）
    expect(e.argPolys.l[0]!).toBeCloseTo(134.96340251 * DEG, 12);
    expect(e.gmst82).toEqual({ a: 24110.54841, b: 8640184.812866, c: 0.093104, d: -6.2e-6 });
    expect(e.fwPolys.epsa[0]!).toBeCloseTo((84381.406 * Math.PI) / 648000, 15);
  });

  it('ERFA 官方测试向量随表携带', () => {
    const fns = t.earthOrientation.testVectors.map((v) => v.fn);
    for (const fn of [
      'pfw06',
      'obl06',
      'nut06a',
      'pnm06a',
      'gmst82',
      'era00',
      's06',
      'eors',
      'gst06a',
    ]) {
      expect(fns).toContain(fn);
    }
    expect(fns.filter((f) => f.startsWith('fa')).length).toBe(11);
  });

  it('VSOP87：9 个天体，每行 5 个数，变量编号只有 1..3', () => {
    for (const body of VSOP_BODIES) {
      const terms = t.vsop[body];
      expect(terms.length % 5).toBe(0);
      expect(terms.length).toBeGreaterThan(100);
      for (let i = 0; i < terms.length; i += 5) {
        expect(terms[i]).toBeOneOf([1, 2, 3]);
        expect(Number.isInteger(terms[i + 1])).toBe(true);
        expect(Number.isFinite(terms[i + 2]! + terms[i + 3]! + terms[i + 4]!)).toBe(true);
      }
    }
    // 地球 x 的首项（VSOP87A.EAR 第 1 行）：A = 0.99982928844 AU，B = 1.75348568475，C = 6283.0758499914 rad / 千年
    const ear = t.vsop.ear;
    expect(ear.length / 5).toBeGreaterThan(1000);
    expect(Array.from(ear.slice(0, 5))).toEqual([
      1, 0, 0.99982928844, 1.75348568475, 6283.0758499914,
    ]);
    // C 对应恒星年 365.256363 天：2π × 365250 / 365.256363
    expect(ear[4]!).toBeCloseTo((2 * Math.PI * 365250) / 365.256363, 4);
  });

  it('ELP2000-82B：常数与序列', () => {
    const c = t.elp.constants;
    // 月球平黄经在 J2000 的值 218°18′59.95571″
    expect(c.w[0]![0]! / DEG).toBeCloseTo(218 + 18 / 60 + 59.95571 / 3600, 12);
    expect(c.a0).toBeCloseTo(384747.98, 2); // km
    expect(c.p.length).toBe(8);
    expect(c.w.length).toBe(3);
    expect(t.elp.mainLon.length % 5).toBe(0);
    expect(t.elp.mainLat.length % 5).toBe(0);
    expect(t.elp.mainDist.length % 5).toBe(0);
    expect(t.elp.other.length % 9).toBe(0);
    expect(t.elp.planetary.length % 16).toBe(0);
    // 主问题最大项（近点月周期，辐角 (0, 0, 1, 0)）：黄经 22639.5858″ 与距离 −20905.355 km，
    // 即原始文件里的 22639.55″ / −20905.322 km 加上 Fortran 的常数修正
    const amps = (a: Float64Array): number[] =>
      Array.from({ length: a.length / 5 }, (_, i) => a[i * 5 + 4]!);
    const lon = t.elp.mainLon;
    const at = amps(lon).findIndex((a) => Math.abs(a) > 22000);
    expect(Array.from(lon.slice(at * 5, at * 5 + 4))).toEqual([0, 0, 1, 0]);
    expect(amps(lon)[at]).toBeCloseTo(22639.5858, 4);
    expect(Math.min(...amps(t.elp.mainDist))).toBeCloseTo(-20905.355, 3);
  });

  it('IERS：闰秒表完整、UT1−UTC 与极移按 MJD 升序且在覆盖范围内', () => {
    const { leapSeconds, ut1Utc, polarMotion } = t.eop;
    expect(leapSeconds.length).toBe(28);
    expect(leapSeconds[0]).toEqual([41317, 10]); // 1972-01-01
    expect(leapSeconds.at(-1)).toEqual([57754, 37]); // 2017-01-01
    leapSeconds.forEach((l, i) => {
      if (i > 0) expect(l[1]).toBe(leapSeconds[i - 1]![1] + 1);
    });
    expect(ut1Utc.length).toBeGreaterThan(3000);
    expect(ut1Utc[0]![0]).toBe(t.eopRange.fromMjd);
    expect(ut1Utc.at(-1)![0]).toBe(t.eopRange.toMjd);
    expect(polarMotion[0]![0]).toBe(t.eopRange.fromMjd);
    // UT1−UTC 不减：闰秒当天两条（先旧值后新值）表示阶跃，跳变 ≈ +1 s；极移严格递增
    const leaps = new Map<number, number[]>();
    for (let i = 0; i < ut1Utc.length; i++) {
      if (i > 0) expect(ut1Utc[i]![0]).toBeGreaterThanOrEqual(ut1Utc[i - 1]![0]);
      if (i > 0 && ut1Utc[i]![0] === ut1Utc[i - 1]![0]) {
        const pair = leaps.get(ut1Utc[i]![0]) ?? [ut1Utc[i - 1]![1]!];
        pair.push(ut1Utc[i]![1]!);
        leaps.set(ut1Utc[i]![0], pair);
      }
    }
    for (const [mjd, pair] of leaps) {
      expect(leapSeconds.some((l) => l[0] === mjd && mjd >= ut1Utc[0]![0])).toBe(true);
      expect(pair).toHaveLength(2);
      expect(pair[1]! - pair[0]!).toBeCloseTo(1, 1);
    }
    expect(leaps.size).toBe(25);
    for (let i = 1; i < polarMotion.length; i++) {
      expect(polarMotion[i]![0]).toBeGreaterThan(polarMotion[i - 1]![0]);
      expect(polarMotion[i]![0] - polarMotion[i - 1]![0]).toBeLessThanOrEqual(31);
    }
    for (const u of ut1Utc) expect(Math.abs(u[1]!)).toBeLessThan(0.9 + 1e-6);
    for (const p of polarMotion) {
      expect(Math.abs(p[1]!)).toBeLessThan(1.5);
      expect(Math.abs(p[2]!)).toBeLessThan(1.5);
    }
  });
});
