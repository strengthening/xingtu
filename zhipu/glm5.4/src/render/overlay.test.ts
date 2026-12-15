import { describe, expect, it } from 'vitest';
import { projectDir, viewBasis } from './projection.ts';
import { PolylineSet } from './overlay.ts';

describe('PolylineSet', () => {
  it('折线点与 projectDir 一致，起点下标记录在 starts', () => {
    const set = new PolylineSet(4);
    set.push([
      [1, 0, 0],
      [0.9, 0.1, 0.2],
    ]);
    set.push([
      [0.8, -0.2, 0.3],
      [0.5, 0.5, 0.5],
      [0, 1, 0],
    ]);
    expect(set.count).toBe(5);
    expect(set.lines).toBe(2);
    const basis = viewBasis([0.7, 0.3, 0.2], [0, 1, 0]);
    const scale = 1.7;
    const out = new Float64Array(10);
    const n = set.project(basis, scale, out);
    expect(n).toBe(10);
    expect([...set.starts]).toEqual([0, 2]);
    const dirs = [
      [1, 0, 0],
      [0.9, 0.1, 0.2],
      [0.8, -0.2, 0.3],
      [0.5, 0.5, 0.5],
      [0, 1, 0],
    ];
    for (let i = 0; i < 5; i++) {
      const p = projectDir(basis, dirs[i] as [number, number, number]);
      expect(Number.isNaN(out[2 * i])).toBe(false);
      expect(out[2 * i]).toBeCloseTo(p.x * scale, 12);
      expect(out[2 * i + 1]).toBeCloseTo(p.y * scale, 12);
    }
  });
  it('begin/end 手动建线；单点折线被丢弃', () => {
    const set = new PolylineSet();
    set.begin();
    set.point([1, 0, 0]);
    set.end();
    expect(set.count).toBe(0);
    set.begin();
    set.point([1, 0, 0]);
    set.point([0, 1, 0]);
    set.end();
    expect(set.lines).toBe(1);
  });
  it('视线反方向附近的点写 NaN', () => {
    const set = new PolylineSet();
    set.push([
      [1, 0, 0],
      [-1, 0, 0],
    ]);
    const out = new Float64Array(4);
    set.project(viewBasis([1, 0, 0], [0, 1, 0]), 1, out);
    expect(Number.isNaN(out[2])).toBe(true);
    expect(Number.isNaN(out[0])).toBe(false);
  });
});
