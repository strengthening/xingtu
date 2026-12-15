// 标签层：一个覆盖在画布上的 DOM 容器，按布局结果增删/移动标签节点。
// 不经过 UI 框架的渲染循环（每帧更新，节点按键复用）。

import type { PlacedLabel } from '@/render/labels.ts';

export class LabelLayer {
  private readonly el: HTMLDivElement;
  private readonly nodes = new Map<string, HTMLDivElement>();

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'labels';
    this.el.setAttribute('aria-hidden', 'true');
    parent.appendChild(this.el);
  }

  update(labels: readonly PlacedLabel[]): void {
    const seen = new Set<string>();
    for (const l of labels) {
      seen.add(l.id);
      let node = this.nodes.get(l.id);
      if (!node) {
        node = document.createElement('div');
        this.el.appendChild(node);
        this.nodes.set(l.id, node);
      }
      const cls = `label ${l.cls}`;
      if (node.className !== cls) node.className = cls;
      if (node.textContent !== l.text) node.textContent = l.text;
      node.style.fontSize = `${l.size}px`;
      node.style.transform = `translate(${(l.x + l.dx).toFixed(1)}px, ${(l.y + l.dy - l.size).toFixed(1)}px)`;
    }
    for (const [id, node] of this.nodes) {
      if (seen.has(id)) continue;
      node.remove();
      this.nodes.delete(id);
    }
  }

  dispose(): void {
    this.el.remove();
    this.nodes.clear();
  }
}
