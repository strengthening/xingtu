// 标签布局：把带优先级的候选（星名、方位点、天体名等）投影到屏幕，按优先级贪心放置，
// 互相重叠的跳过。纯数学，不依赖 DOM；界面层只负责把结果画出来。

import type { Vec3 } from '@/astro/vector.ts';
import type { ViewBasis } from './projection.ts';

export interface LabelCandidate {
  id: string;
  text: string;
  /** 地平系方向（视位置） */
  dir: Vec3;
  /** 越小越先放置（如星等） */
  priority: number;
  /** 字号（CSS 像素） */
  size: number;
  /** 样式类别（界面层据此设 class） */
  cls: string;
  /** 真高度角（弧度）；低于 horizonRad 的候选被丢弃（地面遮挡）。可省略 */
  alt?: number;
  /** 锚点偏移（像素）：标签左下角相对锚点的位置；省略为右上方 */
  dx?: number;
  dy?: number;
}

export interface PlacedLabel {
  id: string;
  text: string;
  /** 锚点的 CSS 像素坐标 */
  x: number;
  y: number;
  dx: number;
  dy: number;
  size: number;
  cls: string;
}

export interface LabelOptions {
  widthPx: number;
  heightPx: number;
  maxLabels: number;
  /** 低于此真高度角（弧度）的标签不显示；地面关闭时传 −π/2 */
  horizonRad: number;
  /** 标签与已放置标签之间的最小间距（像素） */
  padding?: number;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 估算文本宽度（像素）：CJK 全角按 1 em，大写拉丁字母 0.62 em，其余半角 0.5 em，空格 0.3 em。 */
export function estimateTextWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x2e80) em += 1;
    else if (c === 32) em += 0.3;
    else if (c >= 65 && c <= 90) em += 0.62;
    else if (c >= 0x370 && c <= 0x3ff)
      em += 0.6; // 希腊字母
    else em += 0.5;
  }
  return em * fontSize;
}

const CELL = 128;

/** 简单的空间哈希：按格子存放已放置矩形，查询只看候选矩形覆盖的格子。 */
class Occupancy {
  private readonly cells = new Map<number, Rect[]>();
  private readonly cols: number;
  constructor(widthPx: number) {
    this.cols = Math.ceil(widthPx / CELL) + 2;
  }
  private key(cx: number, cy: number): number {
    return cy * this.cols + cx;
  }
  add(r: Rect): void {
    for (let cy = Math.floor(r.y0 / CELL); cy <= Math.floor(r.y1 / CELL); cy++) {
      for (let cx = Math.floor(r.x0 / CELL); cx <= Math.floor(r.x1 / CELL); cx++) {
        const k = this.key(cx, cy);
        let list = this.cells.get(k);
        if (!list) {
          list = [];
          this.cells.set(k, list);
        }
        list.push(r);
      }
    }
  }
  hits(r: Rect): boolean {
    for (let cy = Math.floor(r.y0 / CELL); cy <= Math.floor(r.y1 / CELL); cy++) {
      for (let cx = Math.floor(r.x0 / CELL); cx <= Math.floor(r.x1 / CELL); cx++) {
        const list = this.cells.get(this.key(cx, cy));
        if (!list) continue;
        for (const o of list) {
          if (r.x0 < o.x1 && r.x1 > o.x0 && r.y0 < o.y1 && r.y1 > o.y0) return true;
        }
      }
    }
    return false;
  }
}

/**
 * 贪心布局。候选按优先级升序处理；每个候选占一个矩形（文字框加内边距），
 * 并保留锚点周围的一个小方块（星点本身）。返回按放置顺序的标签。
 */
export function layoutLabels(
  candidates: readonly LabelCandidate[],
  basis: ViewBasis,
  scale: number,
  opts: LabelOptions,
  out: PlacedLabel[] = [],
): PlacedLabel[] {
  out.length = 0;
  if (opts.maxLabels <= 0) return out;
  const occ = new Occupancy(opts.widthPx);
  const pad = opts.padding ?? 3;
  const c = basis.center;
  const r = basis.right;
  const u = basis.up;
  const w = opts.widthPx;
  const h = opts.heightPx;
  // 稳定排序：优先级相同保持调用方顺序
  const sorted =
    candidates.length > 1 ? [...candidates].sort((a, b) => a.priority - b.priority) : candidates;
  for (const cand of sorted) {
    if (cand.alt !== undefined && cand.alt < opts.horizonRad) continue;
    const d = cand.dir;
    const k = 2 / (1 + (d[0] * c[0] + d[1] * c[1] + d[2] * c[2]));
    if (!(k > 0)) continue;
    const x = ((d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) * k * scale * 0.5 + 0.5) * w;
    const y = (0.5 - (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) * k * scale * 0.5) * h;
    const dx = cand.dx ?? 6;
    const dy = cand.dy ?? -6;
    const tw = estimateTextWidth(cand.text, cand.size);
    const box: Rect = {
      x0: x + dx - pad,
      y0: y + dy - cand.size - pad,
      x1: x + dx + tw + pad,
      y1: y + dy + pad,
    };
    if (box.x0 < 0 || box.y0 < 0 || box.x1 > w || box.y1 > h) continue;
    const star: Rect = { x0: x - 7, y0: y - 7, x1: x + 7, y1: y + 7 };
    if (occ.hits(box) || occ.hits(star)) continue;
    occ.add(box);
    occ.add(star);
    out.push({ id: cand.id, text: cand.text, x, y, dx, dy, size: cand.size, cls: cand.cls });
    if (out.length >= opts.maxLabels) break;
  }
  return out;
}
