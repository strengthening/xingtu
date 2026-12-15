import { describe, expect, it } from 'vitest';
import { type Vec3, angleBetween, dot, rotateAToB } from '@/astro/vector.ts';
import { dirFromProjected, ndcScale, projectDir, viewBasis } from './projection.ts';
import { Camera, MAX_FOV_DEG, MIN_FOV_DEG } from './camera.ts';

const DEG = Math.PI / 180;
const close = (a: number, b: number, eps = 1e-12): void =>
  expect(Math.abs(a - b)).toBeLessThan(eps);
const horizonDir = (altDeg: number, azDeg: number): Vec3 => {
  const a = altDeg * DEG;
  const z = azDeg * DEG;
  return [Math.cos(a) * Math.cos(z), Math.sin(a), Math.cos(a) * Math.sin(z)];
};

describe('Camera', () => {
  it('初始视图：视线、视场角、向上的方向', () => {
    const cam = new Camera(horizonDir(30, 180), 60);
    close(dot(cam.getCenter(), horizonDir(30, 180)), 1, 1e-15);
    close(cam.getFovDeg(), 60);
    close(cam.getTargetFovDeg(), 60);
    // 朝南看：屏幕上方偏向天顶
    expect(cam.getUp()[1]).toBeGreaterThan(0.8);
    expect(cam.isMoving()).toBe(false);
  });

  it('拖拽：抓住的天空点随指针移动，其它点保持相对关系（旋转）', () => {
    const cam = new Camera(horizonDir(30, 180), 60);
    const b0 = cam.getBasis();
    const s = ndcScale(60);
    const from = dirFromProjected(b0, 0.3 / s, -0.2 / s);
    const to = dirFromProjected(b0, -0.1 / s, 0.4 / s);
    cam.drag(from, to);
    // 被抓住的点现在正好在指针处
    const p = projectDir(cam.getBasis(), from);
    close(p.x * cam.getNdcScale(), -0.1, 1e-9);
    close(p.y * cam.getNdcScale(), 0.4, 1e-9);
    // 视线沿“把 to 转回 from”的旋转移动：新的视线与被抓点的角距等于旧的视线与 to 的角距
    close(dot(cam.getCenter(), from), dot(b0.center, to), 1e-12);
    expect(angleBetween(horizonDir(30, 180), cam.getCenter())).toBeLessThanOrEqual(
      angleBetween(from, to),
    );
    // 其它点：新标架下的屏幕坐标 = 旧标架下“被同一旋转带动后”的坐标（整个标架刚体转动）
    const other = dirFromProjected(b0, -0.5 / s, 0.1 / s);
    const carried = rotateAToB(from, to, other);
    const po = projectDir(cam.getBasis(), other);
    const pc = projectDir(b0, carried);
    close(po.x - pc.x, 0, 1e-12);
    close(po.y - pc.y, 0, 1e-12);
    expect(cam.isMoving()).toBe(false);
  });

  it('多次 drag 调用相对按下时的视图定位（beginDrag 后不累积）', () => {
    const cam = new Camera(horizonDir(30, 180), 60);
    const b0 = cam.getBasis();
    const s = ndcScale(60);
    const from = dirFromProjected(b0, 0.2 / s, 0 / s);
    const to = dirFromProjected(b0, 0.3 / s, 0.3 / s);
    cam.beginDrag();
    for (let i = 0; i < 5; i++) cam.drag(from, to);
    const p = projectDir(cam.getBasis(), from);
    close(p.x * cam.getNdcScale(), 0.3, 1e-9);
    close(p.y * cam.getNdcScale(), 0.3, 1e-9);
    cam.endDrag();
  });

  it('缩放围绕不动点：平滑结束后不动点的 NDC 不变，视场角到达目标', () => {
    const cam = new Camera(horizonDir(40, 200), 80);
    const b0 = cam.getBasis();
    const about = dirFromProjected(b0, 0.5 / ndcScale(80), 0.25 / ndcScale(80));
    cam.zoom(0.25, about);
    expect(cam.isMoving()).toBe(true);
    for (let i = 0; i < 2000 && cam.isMoving(); i++) cam.step(1 / 60);
    close(cam.getFovDeg(), 20, 1e-9);
    const p = projectDir(cam.getBasis(), about);
    close(p.x * cam.getNdcScale(), 0.5, 1e-6);
    close(p.y * cam.getNdcScale(), 0.25, 1e-6);
    expect(cam.isMoving()).toBe(false);
  });

  it('视场角限制在 [MIN, MAX]', () => {
    const cam = new Camera([1, 0, 0], 60);
    cam.zoom(1e-9);
    cam.step(1);
    for (let i = 0; i < 600; i++) cam.step(1 / 60);
    close(cam.getFovDeg(), MIN_FOV_DEG, 1e-12);
    cam.zoom(1e9);
    for (let i = 0; i < 600; i++) cam.step(1 / 60);
    close(cam.getFovDeg(), MAX_FOV_DEG, 1e-12);
  });

  it('惯性：匀速转动后衰减停止，期间 isMoving 为真', () => {
    const cam = new Camera(horizonDir(30, 0), 60);
    const before = cam.getCenter();
    cam.fling([0, 1, 0], 0.5);
    expect(cam.isMoving()).toBe(true);
    let steps = 0;
    while (cam.isMoving() && steps < 100000) {
      cam.step(1 / 60, false);
      steps++;
    }
    expect(cam.isMoving()).toBe(false);
    expect(steps).toBeGreaterThan(60);
    expect(angleBetween(before, cam.getCenter())).toBeGreaterThan(0.1);
    // 高度角不变（绕天顶轴转动）
    close(cam.getCenter()[1], before[1], 1e-9);
  });

  it('“向上”在静止后回到天顶', () => {
    const cam = new Camera(horizonDir(20, 0), 60, [0.3, 0.8, 0.5]);
    expect(angleBetween(cam.getUp(), [0, 1, 0])).toBeGreaterThan(0.3);
    const level = viewBasis(cam.getCenter(), [0, 1, 0]);
    for (let i = 0; i < 600; i++) cam.step(1 / 60);
    // 与“天顶投影到视线切平面”的方向一致（视线高度角 20°，故它与天顶本身的夹角是 20°）
    close(angleBetween(cam.getUp(), level.up), 0, 1e-3);
    close(angleBetween(cam.getUp(), [0, 1, 0]), 20 * DEG, 1e-3);
  });

  it('setView 立即生效并清除运动', () => {
    const cam = new Camera([1, 0, 0], 60);
    cam.fling([0, 1, 0], 1);
    cam.zoom(0.1);
    cam.setView(horizonDir(-10, 90), 45);
    close(dot(cam.getCenter(), horizonDir(-10, 90)), 1, 1e-15);
    close(cam.getFovDeg(), 45);
    expect(cam.isMoving()).toBe(false);
  });
});
