// 太阳、月亮与行星的绘制数据：把 computeBodies() 的结果变成屏幕对齐的四边形实例
// （中心、半宽、圆面半径、照亮方向、亮度、光晕、颜色），供 bodyVertex/bodyFragment 绘制。
// 纯数学，不依赖 WebGL。

import { type Vec3 } from '@/astro/vector.ts';
import { ARCSEC_PER_RAD, LUMINANCE_PER_MAG0 } from '@/astro/constants.ts';
import { BODIES, type BodyId, type BodyState } from '@/astro/solarsystem.ts';
import { type ViewBasis } from './projection.ts';
import { spriteHalfPx, starAppearance } from './star-appearance.ts';

/** 点选到的太阳/月亮/行星。 */
export interface PickedBody {
  kind: 'body';
  id: BodyId;
  nameZh: string;
  nameEn: string;
  magnitude: number;
  /** 角半径（度） */
  angularRadiusDeg: number;
  /** 被照亮的比例 0–1 */
  illuminatedFraction: number;
  phaseAngleDeg: number;
  /** 观测者到天体的距离（AU） */
  distAu: number;
  raDeg: number;
  decDeg: number;
  /** 真高度角、方位角（度） */
  altDeg: number;
  azDeg: number;
}

/** 每个天体的实例浮点数（与着色器的属性布局一致）：中心 2、半宽 2、圆面半径与光晕范围 3、照亮方向 3、亮度 1、光晕 1、颜色 3、类别 1。 */
export const BODY_INSTANCE_FLOATS = 16;

const BODY_INDEX = new Map<BodyId, number>(BODIES.map((b, i) => [b.id, i]));

/** sRGB 十六进制颜色 → 线性 RGB。 */
export function hexToLinear(hex: string): Vec3 {
  const n = parseInt(hex.replace('#', ''), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return [c[0]!, c[1]!, c[2]!];
}

/** 圆面亮度（cd/m²）：总星等与角半径 → 每平方角秒的表面亮度 → 亮度。 */
export function surfaceLuminance(magnitude: number, angularRadius: number): number {
  const area = Math.PI * (angularRadius * ARCSEC_PER_RAD) ** 2; // 平方角秒
  return LUMINANCE_PER_MAG0 * 10 ** (-0.4 * (magnitude + 2.5 * Math.log10(area)));
}

export interface BodyInstanceInput {
  bodies: readonly BodyState[];
  basis: ViewBasis;
  scale: number;
  widthPx: number;
  heightPx: number;
  dpr: number;
  /** 自然夜天亮度单位 → HDR 缓冲亮度（cd/m²）的系数（无 HDR 时已含曝光） */
  intensityScale: number;
  /** 消光系数（星等/大气质量），0 = 关闭 */
  extinction: number;
  /** 地平系真位置 → 视位置（大气关闭时为恒等） */
  refract: (dir: Vec3) => Vec3;
  /** 太阳光晕振幅（cd/m²），随天光亮度变化 */
  sunHalo: number;
}

/** 组装实例数据；返回写入的天体数（屏幕外的跳过）。data 至少 16 × 天体数 个元素。 */
export function buildBodyInstances(input: BodyInstanceInput, data: Float32Array): number {
  const { basis, bodies } = input;
  const { center, right, up } = basis;
  const sun = bodies.find((b) => b.id === 'sun');
  if (!sun) return 0;
  let n = 0;
  for (const b of bodies) {
    const info = BODIES[BODY_INDEX.get(b.id) ?? 0]!;
    const trueDir: Vec3 = b.dirHor;
    const dir = input.refract(trueDir);
    const w = 1 + (dir[0] * center[0] + dir[1] * center[1] + dir[2] * center[2]);
    if (w < 0.05) continue;
    const k = (2 * input.scale) / w;
    const x = (dir[0] * right[0] + dir[1] * right[1] + dir[2] * right[2]) * k;
    const y = (dir[0] * up[0] + dir[1] * up[1] + dir[2] * up[2]) * k;
    // 圆面半径（设备像素）：立体投影 ρ = 2 tan(θ/2) → NDC = ρ·scale → 像素 = NDC·视口/2
    const discPx = input.scale * input.heightPx * Math.tan(b.angularRadius / 2);
    const isSun = b.id === 'sun';
    const isMoon = b.id === 'moon';
    // 光晕：月亮与行星沿用恒星精灵的外观；太阳用随天光变化的大光晕
    const app = starAppearance(b.magnitude, 0);
    const haloPx = isSun ? Math.max(discPx * 6, 80 * input.dpr) : spriteHalfPx(app, input.dpr);
    const halo = isSun ? input.sunHalo : app.halo * input.intensityScale;
    const halfPx = Math.max(discPx + 2, haloPx);
    const reachX = (2 * halfPx) / input.widthPx;
    const reachY = (2 * halfPx) / input.heightPx;
    if (Math.abs(x) > 1 + reachX || Math.abs(y) > 1 + reachY) continue;
    // 自天体指向太阳的方向（地平系）→ 视图标架（右、上、朝向观测者）
    let sx = sun.dirHor[0] * sun.distAu - trueDir[0] * b.distAu;
    let sy = sun.dirHor[1] * sun.distAu - trueDir[1] * b.distAu;
    let sz = sun.dirHor[2] * sun.distAu - trueDir[2] * b.distAu;
    const sl = Math.hypot(sx, sy, sz) || 1;
    sx /= sl;
    sy /= sl;
    sz /= sl;
    // 消光：圆面亮度按大气质量衰减
    const sinAlt = Math.max(-1, Math.min(1, trueDir[1]));
    const lum =
      surfaceLuminance(b.magnitude, b.angularRadius) *
      10 ** (-0.4 * extinctionFor(input.extinction, sinAlt));
    const color = hexToLinear(isSun ? '#fff6e5' : isMoon ? '#f0f0ea' : info.color);
    const o = n * BODY_INSTANCE_FLOATS;
    data[o] = x;
    data[o + 1] = y;
    data[o + 2] = halfPx * (2 / input.widthPx);
    data[o + 3] = halfPx * (2 / input.heightPx);
    data[o + 4] = discPx;
    data[o + 5] = discPx;
    data[o + 6] = haloPx;
    data[o + 7] = sx * right[0] + sy * right[1] + sz * right[2];
    data[o + 8] = sx * up[0] + sy * up[1] + sz * up[2];
    data[o + 9] = -(sx * center[0] + sy * center[1] + sz * center[2]);
    data[o + 10] = lum;
    data[o + 11] = halo;
    data[o + 12] = color[0];
    data[o + 13] = color[1];
    data[o + 14] = color[2];
    data[o + 15] = isSun ? 0 : isMoon ? 1 : 2;
    n++;
  }
  return n;
}

/** 大气消光对亮度的衰减因子。 */
function extinctionFor(k: number, sinAlt: number): number {
  if (k <= 0) return 0;
  const h = (Math.asin(sinAlt) * 180) / Math.PI;
  const hh = Math.max(0, h);
  const airmass = Math.max(
    1,
    1 / (Math.sin((hh * Math.PI) / 180) + 0.50572 * (hh + 6.07995) ** -1.6364),
  );
  return k * airmass;
}

export { BODY_INDEX };
