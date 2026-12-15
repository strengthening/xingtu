// 恒星颜色：B−V 色指数 → 有效温度 → 黑体色（线性 sRGB），做成查色表供着色器与 CPU 路径共用。
//
// B−V → T 用 Ballesteros (2012) 的拟合式（对黑体色与 B−V 的关系拟合，覆盖 −0.4 ≤ B−V ≤ 2.0，外推平滑）：
//   T = 4600 K · (1 / (0.92 (B−V) + 1.7) + 1 / (0.92 (B−V) + 0.62))
// T → 色度：普朗克黑体辐射谱 × CIE 1931 2° 光谱三刺激值（Wyman, Sloan & Shirley 2013 的解析拟合），
// 数值积分 380–780 nm；色度 xy → 线性 sRGB（D65 原色）；超出 sRGB 色域的分量截到 0 后重新归一化。
// 最后按 saturation 与白色混合：真实黑体色在暗适应的眼睛和显示器上显得过于饱和，
// 0.7 时太阳型恒星呈暖白、热星偏蓝白、M 型星呈橙色，接近肉眼所见的星空。

export type LinearRgb = readonly [number, number, number];

/** B−V → 有效温度（K）。 */
export function bvToTemperature(bv: number): number {
  const x = 0.92 * bv;
  return 4600 * (1 / (x + 1.7) + 1 / (x + 0.62));
}

/** 单侧 σ 不同的高斯瓣（Wyman 2013 拟合式的基函数）。 */
function lobe(lambda: number, mu: number, sigmaLeft: number, sigmaRight: number): number {
  const t = (lambda - mu) / (lambda < mu ? sigmaLeft : sigmaRight);
  return Math.exp(-0.5 * t * t);
}

/** CIE 1931 2° 标准观察者光谱三刺激值（解析拟合，380–780 nm，误差 < 1%）。 */
export function cie1931(lambda: number): { x: number; y: number; z: number } {
  const x =
    1.056 * lobe(lambda, 599.8, 37.9, 31.0) +
    0.362 * lobe(lambda, 442.0, 16.0, 26.7) -
    0.065 * lobe(lambda, 501.1, 20.4, 26.2);
  const y = 0.821 * lobe(lambda, 568.8, 46.9, 40.5) + 0.286 * lobe(lambda, 530.9, 16.3, 31.1);
  const z = 1.217 * lobe(lambda, 437.0, 11.8, 36.0) + 0.681 * lobe(lambda, 459.0, 26.0, 13.8);
  return { x, y, z };
}

/** 黑体的 CIE 色度 (x, y)。T 单位 K。 */
export function planckianChromaticity(T: number): { x: number; y: number } {
  const c2 = 1.438776877e7; // 第二辐射常数 hc/k，nm·K
  let X = 0;
  let Y = 0;
  let Z = 0;
  for (let lambda = 380; lambda <= 780; lambda += 5) {
    // 相对光谱辐射亮度，按 λ⁻⁵ 缩放避免溢出
    const m = 1 / (Math.exp(c2 / (lambda * T)) - 1) / (lambda / 380) ** 5;
    const c = cie1931(lambda);
    X += m * c.x;
    Y += m * c.y;
    Z += m * c.z;
  }
  const s = X + Y + Z;
  return { x: X / s, y: Y / s };
}

/** 色度 → 线性 sRGB（D65），未做色域截断，分量可能为负。 */
export function xyToLinearSrgb(x: number, y: number): LinearRgb {
  const X = x / y;
  const Y = 1;
  const Z = (1 - x - y) / y;
  return [
    3.2406255 * X - 1.537208 * Y - 0.4986286 * Z,
    -0.9689307 * X + 1.8757561 * Y + 0.0415175 * Z,
    0.0557101 * X - 0.2040211 * Y + 1.0569959 * Z,
  ];
}

/** 色域截断（负分量归零）并归一化到最大分量为 1。 */
function gamutClip(rgb: LinearRgb): LinearRgb {
  const lo = Math.min(rgb[0], rgb[1], rgb[2]);
  const shifted = [
    rgb[0] - Math.min(0, lo),
    rgb[1] - Math.min(0, lo),
    rgb[2] - Math.min(0, lo),
  ] as const;
  const hi = Math.max(shifted[0], shifted[1], shifted[2]);
  return [shifted[0] / hi, shifted[1] / hi, shifted[2] / hi];
}

/** B−V → 显示用的线性 RGB（最大分量为 1）。 */
export function starColor(bv: number, saturation = 0.7): LinearRgb {
  const T = Math.min(40000, Math.max(1000, bvToTemperature(bv)));
  const { x, y } = planckianChromaticity(T);
  const c = gamutClip(xyToLinearSrgb(x, y));
  const mixed = [
    1 - saturation + saturation * c[0],
    1 - saturation + saturation * c[1],
    1 - saturation + saturation * c[2],
  ] as const;
  const hi = Math.max(mixed[0], mixed[1], mixed[2]);
  return [mixed[0] / hi, mixed[1] / hi, mixed[2] / hi];
}

/** 查色表覆盖的 B−V 范围。 */
export const COLOR_LUT_BV_MIN = -0.5;
export const COLOR_LUT_BV_MAX = 4.0;
export const COLOR_LUT_SIZE = 256;

/** 生成 RGBA 查色表（每项 0–255 的线性 RGB + 255 alpha），可直接作为 1×N RGBA8 纹理上传。 */
export function buildColorLut(size = COLOR_LUT_SIZE, saturation = 0.7): Uint8Array {
  const data = new Uint8Array(size * 4);
  for (let i = 0; i < size; i++) {
    const bv = COLOR_LUT_BV_MIN + ((COLOR_LUT_BV_MAX - COLOR_LUT_BV_MIN) * i) / (size - 1);
    const [r, g, b] = starColor(bv, saturation);
    data[4 * i] = Math.round(r * 255);
    data[4 * i + 1] = Math.round(g * 255);
    data[4 * i + 2] = Math.round(b * 255);
    data[4 * i + 3] = 255;
  }
  return data;
}

/** CPU 路径与着色器共用的查色表横坐标（0–1）。 */
export function colorLutCoord(bv: number): number {
  return Math.max(0, Math.min(1, (bv - COLOR_LUT_BV_MIN) / (COLOR_LUT_BV_MAX - COLOR_LUT_BV_MIN)));
}

/** 在查色表里线性插值取色（与纹理的 LINEAR 采样一致）。 */
export function sampleColorLut(lut: Uint8Array, coord: number): LinearRgb {
  const n = lut.length / 4;
  const t = Math.max(0, Math.min(1, coord)) * (n - 1);
  const i = Math.min(n - 2, Math.floor(t));
  const f = t - i;
  const ch = (k: number): number => (lut[4 * i + k]! * (1 - f) + lut[4 * i + 4 + k]! * f) / 255;
  return [ch(0), ch(1), ch(2)];
}
