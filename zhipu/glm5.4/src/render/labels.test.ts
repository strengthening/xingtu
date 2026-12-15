import { describe, expect, it } from 'vitest';
import { dirFromProjected, viewBasis } from './projection.ts';
import { estimateTextWidth, layoutLabels, type LabelCandidate } from './labels.ts';

const basis = viewBasis([1, 0, 0], [0, 1, 0]);
const opts = { widthPx: 1000, heightPx: 800, maxLabels: 100, horizonRad: -Math.PI / 2 };

function cand(id: string, x: number, y: number, priority = 0): LabelCandidate {
  // 用平面坐标反推方向：z = 2 tan(θ/2)
  const rho = Math.hypot(x, y);
  const theta = 2 * Math.atan(rho / 2);
  const dir: [number, number, number] =
    rho > 0
      ? [Math.cos(theta), (y / rho) * Math.sin(theta), (x / rho) * Math.sin(theta)]
      : [1, 0, 0];
  void dir;
  return { id, text: id, dir: dirFromProjected(basis, x, y), priority, size: 12, cls: 'star' };
}

describe('estimateTextWidth', () => {
  it('CJK 全角、拉丁半角', () => {
    expect(estimateTextWidth('天狼', 12)).toBe(24);
    expect(estimateTextWidth('AB', 10)).toBeCloseTo(12.4);
    expect(estimateTextWidth('a b', 10)).toBeCloseTo(13);
  });
});

describe('layoutLabels', () => {
  it('不重叠的候选全部放置，屏幕坐标正确', () => {
    const out = layoutLabels([cand('a', -0.5, 0), cand('b', 0.5, 0)], basis, 1, opts);
    expect(out).toHaveLength(2);
    // x = z·scale → NDC，像素 = (NDC + 1)/2·宽
    const a = out.find((l) => l.id === 'a')!;
    expect(a.x).toBeCloseTo(250, 6);
    expect(a.y).toBeCloseTo(400, 6);
    expect(out.find((l) => l.id === 'b')!.x).toBeCloseTo(750, 6);
  });
  it('重叠的候选只保留优先级高的', () => {
    const out = layoutLabels([cand('low', 0, 0, 3), cand('high', 0.002, 0, 1)], basis, 1, opts);
    expect(out.map((l) => l.id)).toEqual(['high']);
  });
  it('低于地平线的标签被丢弃', () => {
    const below = { ...cand('below', 0, -0.1), alt: -0.2 };
    const above = { ...cand('above', 0.5, 0), alt: 0.1 };
    const out = layoutLabels([below, above], basis, 1, { ...opts, horizonRad: 0 });
    expect(out.map((l) => l.id)).toEqual(['above']);
  });
  it('maxLabels 限制数量，按优先级顺序', () => {
    const cands = [cand('c', 0, 0.5, 2), cand('a', 0, 0, 0), cand('b', 0, 0.25, 1)];
    const out = layoutLabels(cands, basis, 1, { ...opts, maxLabels: 2 });
    expect(out.map((l) => l.id)).toEqual(['a', 'b']);
  });
});
