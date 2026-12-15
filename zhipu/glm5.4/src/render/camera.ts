// 相机：视线方向、屏幕向上方向与视场角；拖拽、惯性、平滑缩放。纯逻辑，不依赖 DOM 与 WebGL。
//
// 视线与“向上”方向都用地平系 (N, Up, E) 单位向量表示。拖拽时两者一起被同一个旋转带动
// （抓住的天空点严格跟随指针），松手后“向上”缓慢回到“天顶在上”，地平线保持水平；
// 缩放围绕屏幕上的不动点进行并做指数平滑。视场角指屏幕竖直方向的角直径。

import { type Vec3, angleBetween, cross, normalize, rotateAxis } from '@/astro/vector.ts';
import { dragRotate, ndcScale, viewBasis, zoomAbout, type ViewBasis } from './projection.ts';

export const MIN_FOV_DEG = 0.02;
export const MAX_FOV_DEG = 180;
/** 视场角平滑时间常数（秒） */
const ZOOM_TAU = 0.12;
/** 拖拽惯性衰减时间常数（秒） */
const SPIN_TAU = 0.7;
/** 低于该角速度（弧度/秒）时停止惯性 */
const SPIN_MIN_RATE = 0.01;
/** “向上”回到天顶的时间常数（秒） */
const LEVEL_TAU = 0.6;

const clampFov = (f: number): number => Math.max(MIN_FOV_DEG, Math.min(MAX_FOV_DEG, f));

export class Camera {
  private center: Vec3;
  private up: Vec3;
  private fov: number;
  private targetFov: number;
  private about: Vec3 | null = null;
  private spinAxis: Vec3 | null = null;
  private spinRate = 0;
  private dragStart: { center: Vec3; up: Vec3 } | null = null;

  constructor(center: Vec3, fovDeg: number, upHint: Vec3 = [0, 1, 0]) {
    this.center = normalize(center);
    this.up = viewBasis(this.center, upHint).up;
    this.fov = clampFov(fovDeg);
    this.targetFov = this.fov;
  }

  getCenter(): Vec3 {
    return this.center;
  }

  getUp(): Vec3 {
    return this.up;
  }

  /** 当前视场角（度）。 */
  getFovDeg(): number {
    return this.fov;
  }

  /** 目标视场角（度），平滑缩放结束时与当前视场角相同。 */
  getTargetFovDeg(): number {
    return this.targetFov;
  }

  getBasis(): ViewBasis {
    return viewBasis(this.center, this.up);
  }

  /** NDC 比例：投影平面坐标 × 此值 = NDC。 */
  getNdcScale(): number {
    return ndcScale(this.fov);
  }

  /** 是否正在运动（需要继续渲染下一帧）。 */
  isMoving(): boolean {
    return Math.abs(this.targetFov - this.fov) > 1e-9 * this.fov || this.spinRate > SPIN_MIN_RATE;
  }

  /** 直接设置视图（预设、URL 恢复）。 */
  setView(center: Vec3, fovDeg: number, upHint?: Vec3): void {
    this.center = normalize(center);
    this.up = viewBasis(this.center, upHint ?? this.up).up;
    this.fov = clampFov(fovDeg);
    this.targetFov = this.fov;
    this.about = null;
    this.spinAxis = null;
    this.spinRate = 0;
    this.dragStart = null;
  }

  /** 把视线转向 newCenter（保持向上方向的连续性）。 */
  setCenter(newCenter: Vec3): void {
    const c = normalize(newCenter);
    this.up = viewBasis(c, this.up).up;
    this.center = c;
    this.spinAxis = null;
    this.spinRate = 0;
  }

  /** 开始一次拖拽：之后的 drag() 都相对按下时的视图计算（绝对定位，重复调用结果相同）。 */
  beginDrag(): void {
    this.dragStart = { center: this.center, up: this.up };
    this.stopFling();
  }

  /** 结束拖拽。 */
  endDrag(): void {
    this.dragStart = null;
  }

  /**
   * 拖拽：from 是按下时指针下的天空点，to 是当前指针下的天空点（都用拖拽开始时的相机标架反投影）。
   * 相机标架整体被“把 to 转回 from”的旋转带动：被抓住的点在屏幕上从 from 的位置移到 to 的位置，
   * 其余的点随球面一起转动（立体投影保角，小视场下就是平移）。
   * 若已 beginDrag()，旋转作用于按下时的视线，因此多次调用是绝对定位而非累积。
   */
  drag(from: Vec3, to: Vec3): void {
    const o = this.dragStart ?? { center: this.center, up: this.up };
    this.center = normalize(dragRotate(to, from, o.center));
    this.up = normalize(dragRotate(to, from, o.up));
    this.spinAxis = null;
    this.spinRate = 0;
  }

  /** 松手后的惯性：绕 axis 以 rate（弧度/秒）转动。 */
  fling(axis: Vec3, rate: number): void {
    if (!(rate > SPIN_MIN_RATE)) return;
    this.spinAxis = normalize(axis);
    this.spinRate = rate;
  }

  /** 停止惯性。 */
  stopFling(): void {
    this.spinAxis = null;
    this.spinRate = 0;
  }

  /** 缩放：视场角乘以 factor（< 1 放大），围绕屏幕上的不动点 about 进行并平滑过渡。 */
  zoom(factor: number, about: Vec3 | null = null): void {
    this.targetFov = clampFov(this.targetFov * factor);
    this.about = about;
    if (this.targetFov === this.fov) this.about = null;
  }

  /** 推进 dt 秒：平滑缩放、惯性、“向上”回正。返回视图是否发生变化。 */
  step(dt: number, levelUp = true): boolean {
    let changed = false;
    let zoomed = false;
    if (Math.abs(this.targetFov - this.fov) > 1e-9 * this.fov) {
      zoomed = true;
      const newFov = this.fov + (this.targetFov - this.fov) * (1 - Math.exp(-dt / ZOOM_TAU));
      if (this.about) {
        const z = zoomAbout(this.center, this.up, this.fov, newFov, this.about);
        this.center = z.center;
        this.up = z.up;
      }
      this.fov = Math.abs(this.targetFov - newFov) < 1e-9 * this.fov ? this.targetFov : newFov;
      if (this.fov === this.targetFov) this.about = null;
      changed = true;
    }
    if (this.spinAxis && this.spinRate > SPIN_MIN_RATE) {
      const angle = this.spinRate * dt;
      this.center = rotateAxis(this.spinAxis, angle, this.center);
      this.up = rotateAxis(this.spinAxis, angle, this.up);
      this.spinRate *= Math.exp(-dt / SPIN_TAU);
      if (this.spinRate <= SPIN_MIN_RATE) this.stopFling();
      changed = true;
    }
    // 缩放过程中不回正，保证不动点严格不动
    if (levelUp && !this.spinAxis && !zoomed) changed = this.relaxUp(dt) || changed;
    return changed;
  }

  /** “向上”方向朝“zenith 在上”缓慢回正（拖拽时视线纬度变化会让地平线倾斜）。 */
  relaxUp(dt: number, zenith: Vec3 = [0, 1, 0], tau = LEVEL_TAU): boolean {
    const target = viewBasis(this.center, zenith).up;
    const angle = angleBetween(this.up, target);
    if (angle < 1e-6) {
      this.up = target;
      return false;
    }
    const step = angle * (1 - Math.exp(-dt / tau));
    if (step < 1e-9) return false;
    const axis =
      angle > Math.PI - 1e-6
        ? normalize(cross(this.up, this.center))
        : normalize(cross(this.up, target));
    this.up = normalize(rotateAxis(axis, step, this.up));
    return true;
  }
}
