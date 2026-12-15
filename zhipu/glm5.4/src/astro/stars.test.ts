import { describe, expect, it } from 'vitest';
import { aberrate, starApparentApprox, starApparentGcrs, type StarAstro } from './stars.ts';
import {
  type Vec3,
  addScaled,
  cross,
  dirFromRaDec,
  dot,
  length,
  mat3Apply,
  normalize,
  rotZ,
  scale,
  tangentFrame,
} from './vector.ts';
import { C_AU_PER_DAY, C_AU_PER_YEAR, KMS_TO_AU_PER_YEAR } from './constants.ts';

const ARCSEC = 206264.80624709636;

function separation(a: Vec3, b: Vec3): number {
  // 用 atan2(|a×b|, a·b) 而不是 acos，避免接近 0 时的精度损失
  return Math.atan2(length(cross(a, b)), dot(a, b)) * ARCSEC;
}

// SOFA iauAb 的移植（Klioner 2003 的完整形式，含有限距离项），用来核对本实现的光行差公式
function sofAb(pnat: Vec3, v: Vec3, s: number, bm1: number): Vec3 {
  const pdv = dot(pnat, v);
  const w1 = 1 + pdv / (1 + bm1);
  const w2 = C_AU_PER_DAY / s;
  return normalize([
    pnat[0]! * bm1 + w1 * v[0]! + w2 * (v[0]! - pdv * pnat[0]!),
    pnat[1]! * bm1 + w1 * v[1]! + w2 * (v[1]! - pdv * pnat[1]!),
    pnat[2]! * bm1 + w1 * v[2]! + w2 * (v[2]! - pdv * pnat[2]!),
  ]);
}

describe('光行差', () => {
  // SOFA t_ab.c 的输入
  const pnat: Vec3 = [-0.76321968546737951, -0.60869453983060384, -0.21676408580639883];
  const vC: Vec3 = [2.1044018893653786e-5, -8.9108923304429319e-5, -3.8633714797716569e-5];
  const bm1 = 0.99999999506209258;

  it('与 SOFA iauAb 在无限远极限下一致（恒星：距离 ≥ 1e5 AU，差异 < 1e-13）', () => {
    const mine = aberrate(pnat, scale(vC, C_AU_PER_DAY));
    const far = sofAb(pnat, vC, 1e14, bm1);
    far.forEach((x, i) => expect(x).toBeCloseTo(mine[i]!, 13));
    expect(length(mine)).toBeCloseTo(1, 15);
  });

  it('位移量级：周年光行差最大 20.5″，朝向运动方向', () => {
    const v = scale([1, 0, 0], 0.0172); // AU/天
    for (const n of [
      dirFromRaDec(0.7, 0),
      dirFromRaDec(Math.PI / 2, 0.3),
      dirFromRaDec(2.5, -1.1),
    ]) {
      const a = aberrate(n, v);
      const sep = separation(a, n);
      expect(sep).toBeLessThan(21);
      expect(sep).toBeGreaterThan(0.0001);
      // 位移向量与速度的方向一致
      const d: Vec3 = [a[0]! - n[0]!, a[1]! - n[1]!, a[2]! - n[2]!];
      expect(dot(d, v)).toBeGreaterThan(0);
    }
    // 与速度垂直的方向位移最大（≈ v/c）
    const n = dirFromRaDec(Math.PI / 2, 0);
    expect(separation(aberrate(n, v), n)).toBeCloseTo((0.0172 / C_AU_PER_DAY) * ARCSEC, 5);
  });

  it('往复：先 +v 再 −v 回到原方向', () => {
    const n = dirFromRaDec(1.1, 0.6);
    const v: Vec3 = [1e-5, 2e-5, -1.5e-5];
    const back = aberrate(aberrate(n, v), scale(v, -1));
    back.forEach((x, i) => expect(x).toBeCloseTo(n[i]!, 12));
  });
});

describe('恒星视位置', () => {
  // Hipparcos-2：天狼星、巴纳德星、比邻星
  const sirius: StarAstro = {
    ra: 1.7678185359,
    dec: -0.2916993748,
    pmRa: -546.01,
    pmDec: -1223.07,
    parallax: 379.21,
    radialVelocity: -5.5,
    epoch: 1991.25,
  };
  const barnard: StarAstro = {
    ra: 4.7028598776,
    dec: 0.0814769927,
    pmRa: -798.58,
    pmDec: 10328.12,
    parallax: 548.31,
    radialVelocity: -110.5,
    epoch: 1991.25,
  };
  const proxima: StarAstro = {
    ra: 3.7952000878,
    dec: -1.0939959696,
    pmRa: -3775.75,
    pmDec: 765.54,
    parallax: 771.64,
    radialVelocity: -22.4,
    epoch: 1991.25,
  };
  const distant: StarAstro = {
    ra: 2.0,
    dec: 0.5,
    pmRa: 0,
    pmDec: 0,
    parallax: 0.4,
    radialVelocity: 0,
    epoch: 1991.25,
  };
  const atEpoch = -8.75; // 1991.25 自 J2000 的年数
  const in2026 = 26.25; // 2026.25

  it('历元时刻、无运动观测者：视方向 = 星表方向', () => {
    const n = starApparentGcrs(sirius, atEpoch, [0, 0, 0], [0, 0, 0]);
    const u = dirFromRaDec(sirius.ra, sirius.dec);
    n.forEach((x, i) => expect(x).toBeCloseTo(u[i]!, 12));
  });

  it('自行：35 年后天狼星移动约 35·|μ| ≈ 46.9″，沿自行方向', () => {
    const n0 = starApparentGcrs(sirius, atEpoch, [0, 0, 0], [0, 0, 0]);
    const n1 = starApparentGcrs(sirius, in2026, [0, 0, 0], [0, 0, 0]);
    const sep = separation(n0, n1);
    const mu = Math.hypot(sirius.pmRa, sirius.pmDec) / 1000; // ″/年
    expect(Math.abs(sep - 35 * mu)).toBeLessThan(0.05); // 径向速度带来的透视加速等二阶项
    const motion = addScaled(n1, n0, -1);
    const { u: east, v: north } = tangentFrame(n0);
    const expected = addScaled(scale(east, sirius.pmRa), north, sirius.pmDec);
    expect(dot(motion, expected)).toBeGreaterThan(0.999 * length(motion) * length(expected));
  });

  it('距离未知的星（视差 ≤ 0）只做自行外推，同样沿大圆移动', () => {
    const star: StarAstro = { ...sirius, parallax: 0, radialVelocity: 0 };
    const n1 = starApparentGcrs(star, in2026, [0.5, 0.3, 0.1], [0, 0, 0]);
    const n0 = starApparentGcrs(star, atEpoch, [0.5, 0.3, 0.1], [0, 0, 0]);
    expect(separation(n0, n1)).toBeCloseTo((35 * Math.hypot(sirius.pmRa, sirius.pmDec)) / 1000, 6);
  });

  it('巴纳德星：径向速度为零时精确式与渲染近似式相差 < 0.005″（35 年外推）', () => {
    const obsPos: Vec3 = [0.5, -0.8, 0.0001];
    const obsVel: Vec3 = [0.012, 0.009, 0.0003];
    const star: StarAstro = { ...barnard, radialVelocity: 0 };
    const a = starApparentGcrs(star, in2026, obsPos, obsVel);
    const b = starApparentApprox(star, in2026, obsPos, obsVel);
    expect(separation(a, b)).toBeLessThan(0.005);
  });

  it('巴纳德星：计入径向速度（−110 km/s）后相差来自透视加速，35 年 < 1″', () => {
    const obsPos: Vec3 = [0.5, -0.8, 0.0001];
    const obsVel: Vec3 = [0.012, 0.009, 0.0003];
    const a = starApparentGcrs(barnard, in2026, obsPos, obsVel);
    const b = starApparentApprox(barnard, in2026, obsPos, obsVel);
    const sep = separation(a, b);
    // 透视加速：θ ≈ μ·Δ·(1 + |V_r|·Δ/d)，d = 1/ϖ
    const dAu = (ARCSEC * 1000) / barnard.parallax;
    const vRadial = 110.5 * KMS_TO_AU_PER_YEAR;
    const expected = (Math.hypot(barnard.pmRa, barnard.pmDec) / 1000) * 35 * ((vRadial * 35) / dAu);
    expect(sep).toBeGreaterThan(0.3);
    expect(sep).toBeLessThan(1);
    expect(sep / expected).toBeCloseTo(1, 0);
  });

  it('周年视差：位移 = 觖 × 观测者位置的切向分量，方向背离观测者（朝向太阳）', () => {
    const u0 = dirFromRaDec(distant.ra, distant.dec);
    const e: Vec3 = [1, 0, 0];
    const ePerp = addScaled(e, u0, -dot(e, u0));
    // 太阳放在观测者处，排除引力偏转的影响
    const a = starApparentGcrs(distant, 0.0, e, [0, 0, 0], e);
    const b = starApparentGcrs(distant, 0.0, scale(e, -1), [0, 0, 0], scale(e, -1));
    expect(separation(a, b)).toBeCloseTo(2 * (distant.parallax / 1000) * length(ePerp), 4);
    // 从 (1,0,0) 看：相对太阳处的方向，位移在 −E⊥ 上
    const shift = addScaled(a, u0, -1);
    expect(dot(shift, ePerp)).toBeLessThan(0);
    expect(separation(a, u0)).toBeCloseTo((distant.parallax / 1000) * length(ePerp), 4);
  });

  it('周年视差随地球公转周期变化：地球在轨道两侧时位移相反，幅度 2ϖ', () => {
    const u0 = dirFromRaDec(sirius.ra, sirius.dec);
    const star: StarAstro = { ...sirius, pmRa: 0, pmDec: 0, radialVelocity: 0 };
    const e: Vec3 = [1, 0, 0];
    const ePerp = addScaled(e, u0, -dot(e, u0));
    const a = starApparentGcrs(star, 0.0, e, [0, 0, 0], e);
    const b = starApparentGcrs(star, 0.0, scale(e, -1), [0, 0, 0], scale(e, -1));
    expect(separation(a, b)).toBeCloseTo(2 * (sirius.parallax / 1000) * length(ePerp), 4);
  });

  it('光行差：运动观测者使恒星朝运动方向移动，垂直于速度处约 v/c', () => {
    const star: StarAstro = { ...distant, ra: Math.PI / 2, dec: 0, parallax: 0 };
    const n0 = starApparentGcrs(star, 0.0, [0, 0, 0], [0, 0, 0]);
    const n1 = starApparentGcrs(star, 0.0, [0, 0, 0], [0.0172, 0, 0]);
    expect(separation(n0, n1)).toBeCloseTo((0.0172 / C_AU_PER_DAY) * ARCSEC, 4);
  });

  it('自行沿大圆：一阶切平面外推与旋转式外推对巴纳德星相差很小（100 年 < 0.05″）', () => {
    const u0 = dirFromRaDec(barnard.ra, barnard.dec);
    const east: Vec3 = normalize(cross([0, 0, 1], u0));
    const north: Vec3 = normalize(cross(u0, east));
    const theta = (Math.hypot(barnard.pmRa, barnard.pmDec) / (ARCSEC * 1000)) * 100; // 100 年
    const dir = addScaled(scale(east, barnard.pmRa), north, barnard.pmDec);
    const dirN = normalize(dir);
    const linear = normalize(addScaled(u0, dirN, theta));
    const rotated = addScaled(scale(u0, Math.cos(theta)), dirN, Math.sin(theta));
    const sep = separation(linear, rotated);
    expect(sep).toBeLessThan(0.05);
    expect(sep).toBeGreaterThan(0);
  });

  it('坐标无关性：整体旋转后结果随之旋转', () => {
    const obsPos: Vec3 = [0.7, 0.6, 0.00005];
    const obsVel: Vec3 = [-0.01, 0.013, 0.0002];
    const r = rotZ(0.9);
    const a = starApparentGcrs(sirius, in2026, obsPos, obsVel);
    const u0 = dirFromRaDec(sirius.ra, sirius.dec);
    const u0r = mat3Apply(r, u0);
    const starRot: StarAstro = {
      ...sirius,
      ra: Math.atan2(u0r[1], u0r[0]),
      dec: Math.asin(u0r[2]!),
    };
    const b = starApparentGcrs(starRot, in2026, mat3Apply(r, obsPos), mat3Apply(r, obsVel));
    const ar = mat3Apply(r, a);
    ar.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 9));
  });

  it('比邻星：精确式与近似式 35 年外推相差 < 0.2″（透视加速），径向速度为零时 < 0.005″', () => {
    const obsPos: Vec3 = [0.3, 0.9, 0];
    const obsVel: Vec3 = [0.01, 0.01, 0];
    expect(
      separation(
        starApparentGcrs(proxima, in2026, obsPos, obsVel),
        starApparentApprox(proxima, in2026, obsPos, obsVel),
      ),
    ).toBeLessThan(0.2);
    const still = { ...proxima, radialVelocity: 0 };
    expect(
      separation(
        starApparentGcrs(still, in2026, obsPos, obsVel),
        starApparentApprox(still, in2026, obsPos, obsVel),
      ),
    ).toBeLessThan(0.005);
    // 1 km/s ≈ 0.211 AU/年
    expect(KMS_TO_AU_PER_YEAR).toBeCloseTo(0.21095, 4);
    expect(C_AU_PER_YEAR).toBeCloseTo(63241.08, 1);
  });
});
