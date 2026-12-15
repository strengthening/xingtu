// 线段批次：把投影后的线段（NDC）展开成四边形顶点，供显示空间的线段着色器绘制。
// 纯数学，不依赖 WebGL。每个顶点 7 个 float：x, y（NDC）、dirX, dirY（像素空间单位方向）、
// side（−1/+1）、alpha、end（线段起点 −1 / 终点 +1）。着色器按像素宽度向两侧加粗，并在两端
// 各延长同样的距离，使折线的拐角处没有缺口。

export const LINE_VERTEX_FLOATS = 7;
export const LINE_VERTEX_BYTES = LINE_VERTEX_FLOATS * 4;

export class LineBatch {
  data: Float32Array;
  /** 顶点数（6 的倍数） */
  count = 0;
  private readonly widthPx: number;
  private readonly heightPx: number;
  private marginX: number;
  private marginY: number;

  constructor(widthPx = 1, heightPx = 1, capacitySegments = 4096) {
    this.widthPx = Math.max(1, widthPx);
    this.heightPx = Math.max(1, heightPx);
    this.data = new Float32Array(capacitySegments * 6 * LINE_VERTEX_FLOATS);
    this.marginX = 8 / this.widthPx;
    this.marginY = 8 / this.heightPx;
  }

  clear(): void {
    this.count = 0;
  }

  private ensure(vertices: number): void {
    const need = (this.count + vertices) * LINE_VERTEX_FLOATS;
    if (need > this.data.length) {
      const grown = new Float32Array(Math.max(need, this.data.length * 2));
      grown.set(this.data);
      this.data = grown;
    }
  }

  /**
   * 加一条线段。坐标为 NDC。整段落在屏幕外（含 4 像素余量）时跳过——直线不会超出其包围盒，
   * 所以这个判断是精确的。
   */
  segment(x0: number, y0: number, x1: number, y1: number, alpha = 1): void {
    if (
      Math.max(x0, x1) < -1 - this.marginX ||
      Math.min(x0, x1) > 1 + this.marginX ||
      Math.max(y0, y1) < -1 - this.marginY ||
      Math.min(y0, y1) > 1 + this.marginY
    )
      return;
    const dx = (x1 - x0) * this.widthPx * 0.5;
    const dy = (y1 - y0) * this.heightPx * 0.5;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return;
    const ux = dx / len;
    const uy = dy / len;
    this.ensure(6);
    const d = this.data;
    let o = this.count * LINE_VERTEX_FLOATS;
    const put = (x: number, y: number, side: number, end: number): void => {
      d[o] = x;
      d[o + 1] = y;
      d[o + 2] = ux;
      d[o + 3] = uy;
      d[o + 4] = side;
      d[o + 5] = alpha;
      d[o + 6] = end;
      o += LINE_VERTEX_FLOATS;
    };
    // 两个三角形：(a−, a+, b−) (b−, a+, b+)，vSide 在四边形上仿射插值
    put(x0, y0, -1, -1);
    put(x0, y0, 1, -1);
    put(x1, y1, -1, 1);
    put(x1, y1, -1, 1);
    put(x0, y0, 1, -1);
    put(x1, y1, 1, 1);
    this.count += 6;
  }

  /**
   * 折线（NDC 坐标，每点 x、y 相间，共 n 个元素）。starts 为每条折线起点的点下标（升序），
   * 起点处不断开、其余相邻点连成线段；端点为 NaN 的线段跳过。
   */
  polyline(points: ArrayLike<number>, n: number, starts: ArrayLike<number> = [], alpha = 1): void {
    let sp = 0;
    for (let i = 1; i < n / 2; i++) {
      while (sp < starts.length && starts[sp]! < i) sp++;
      if (starts[sp] === i) continue;
      const ax = points[2 * (i - 1)]!;
      const ay = points[2 * (i - 1) + 1]!;
      const bx = points[2 * i]!;
      const by = points[2 * i + 1]!;
      if (ax !== ax || bx !== bx) continue;
      this.segment(ax, ay, bx, by, alpha);
    }
  }

  /** 可绘制的顶点数据（未填满的部分不计）。 */
  get bytes(): Uint8Array<ArrayBuffer> {
    return new Uint8Array(
      this.data.buffer,
      0,
      this.count * LINE_VERTEX_BYTES,
    ) as Uint8Array<ArrayBuffer>;
  }
}
