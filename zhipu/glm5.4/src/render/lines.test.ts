import { describe, expect, it } from 'vitest';
import { LineBatch } from './lines.ts';

describe('LineBatch', () => {
  it('每段 6 个顶点，方向为单位向量，端点标记为 −1/+1', () => {
    const b = new LineBatch(800, 600);
    b.segment(0, 0, 0.5, 0);
    expect(b.count).toBe(6);
    const d = b.data;
    const v = (i: number) => Array.from(d.subarray(7 * i, 7 * i + 7));
    expect(v(0)).toEqual([0, 0, 1, 0, -1, 1, -1]);
    expect(v(1)).toEqual([0, 0, 1, 0, 1, 1, -1]);
    expect(v(2)).toEqual([0.5, 0, 1, 0, -1, 1, 1]);
    expect(v(3)).toEqual([0.5, 0, 1, 0, -1, 1, 1]);
    expect(v(4)).toEqual([0, 0, 1, 0, 1, 1, -1]);
    expect(v(5)).toEqual([0.5, 0, 1, 0, 1, 1, 1]);
    const c = new LineBatch(800, 600);
    c.segment(0, 0, 0, 0.5, 0.25);
    expect(c.data[3]).toBe(1);
    expect(c.data[5]).toBe(0.25);
  });
  it('完全在屏幕外的线段被跳过，跨越屏幕的保留', () => {
    const b = new LineBatch(800, 600);
    b.segment(1.5, 0, 2, 0.5);
    expect(b.count).toBe(0);
    b.segment(-1.5, 0, 1.5, 0.1);
    expect(b.count).toBe(6);
    b.segment(0, -2, 0, -1.2);
    expect(b.count).toBe(6);
  });
  it('折线按起点下标断开；端点为 NaN 的线段跳过', () => {
    const b = new LineBatch(800, 600);
    // 两条折线：[0,1,2] 与 [3,4]
    const pts = [0, 0, 0.2, 0, 0.4, 0, 0.5, 0.5, 0.6, 0.5];
    b.polyline(pts, pts.length, [0, 3]);
    expect(b.count).toBe(18);
    const c = new LineBatch(800, 600);
    c.polyline([0, 0, NaN, NaN, 0.5, 0.5, 0.6, 0.5], 8, [0]);
    expect(c.count).toBe(6);
  });
  it('容量自动增长', () => {
    const b = new LineBatch(100, 100, 2);
    for (let i = 0; i < 50; i++) b.segment(-1, -1, 1, 1);
    expect(b.count).toBe(300);
    expect(b.bytes.byteLength).toBe(300 * 28);
  });
  it('零长度线段被跳过', () => {
    const b = new LineBatch(800, 600);
    b.segment(0.3, 0.3, 0.3, 0.3);
    expect(b.count).toBe(0);
  });
});
