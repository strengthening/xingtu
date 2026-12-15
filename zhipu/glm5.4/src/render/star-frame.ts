// GPU 路径的每帧参数与着色器数学的 JS 镜像。
//
// 着色器对每颗星做的事与 astro/stars.ts 的 starApparentApprox 相同（自行沿大圆、一阶视差、
// 太阳引力偏转、一阶光行差），只是用 float32 逐星计算；本文件把 site 里的量整理成 uniform，
// 并提供同一套算式的 JS 版本（可逐操作舍入到 float32），用于测试 GPU 路径的精度。

import {
  type Mat3,
  type Vec3,
  dirFromRaDec,
  mat3Apply,
  mat3Transpose,
  scale,
} from '@/astro/vector.ts';
import { type StarRecord } from '@/data/star-format.ts';
import { C_AU_PER_DAY, MAS_PER_RAD, SUN_LIGHT_DEFLECTION_AU } from '@/astro/constants.ts';

import type { SiteState } from '@/astro/observer.ts';

export interface StarFrame {
  /** GCRS → 地平系 */
  toHorizon: Mat3;
  /** 观测者质心速度 / c（GCRS 轴向） */
  beta: Vec3;
  /** 观测者质心位置（AU） */
  obsPos: Vec3;
  /** 自观测者指向太阳的单位向量 */
  sunDir: Vec3;
  /** 太阳引力偏转常数 / 日地距离 */
  deflectK: number;
  /** 自 J2000.0、J1991.25 起的年数 */
  dt2000: number;
  dt1991: number;
}

const EPOCH_1991 = 1 << 0;

export function starFrame(site: SiteState): StarFrame {
  const beta = scale(site.velBary, 1 / C_AU_PER_DAY);
  const s: Vec3 = [
    site.sunBaryPos[0] - site.posBary[0],
    site.sunBaryPos[1] - site.posBary[1],
    site.sunBaryPos[2] - site.posBary[2],
  ];
  const d = Math.hypot(s[0], s[1], s[2]);
  return {
    toHorizon: site.gcrsToHorizon,
    beta,
    obsPos: site.posBary,
    sunDir: scale(s, 1 / d),
    deflectK: SUN_LIGHT_DEFLECTION_AU / d,
    dt2000: site.time.yearsJ2000,
    dt1991: site.time.yearsJ2000 + 8.75,
  };
}

/** 行主序 Mat3 → GLSL mat3 用的列主序数组。 */
export function mat3ColumnMajor(m: Mat3): Float32Array {
  return new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
}

/**
 * GLSL 恒星顶点着色器的 JS 镜像：星表记录 → 地平系方向。
 * round 对每一步的结果舍入；传 Math.fround 即模拟 float32 着色器，传恒等函数即双精度版本。
 */
export function gpuStarDirection(
  rec: StarRecord,
  f: StarFrame,
  round: (x: number) => number = (x) => x,
): Vec3 {
  const r = round;
  const ra = r(r(r(rec.ra / 360) * 4294967296) * r(360 / 4294967296) * (Math.PI / 180));
  const dec = r(r(r(rec.dec / 90) * 2147483647) * r(90 / 2147483647) * (Math.PI / 180));
  const cosDec = r(Math.cos(dec));
  const sinDec = r(Math.sin(dec));
  const cosRa = r(Math.cos(ra));
  const sinRa = r(Math.sin(ra));
  const u0: Vec3 = [r(cosDec * cosRa), r(cosDec * sinRa), sinDec];
  const dt = rec.flags & EPOCH_1991 ? f.dt1991 : f.dt2000;
  const pmRa = r(r(rec.pmRa) / MAS_PER_RAD);
  const pmDec = r(r(rec.pmDec) / MAS_PER_RAD);
  const mu = r(Math.hypot(pmRa, pmDec));
  let n: Vec3 = u0;
  if (mu > 0) {
    const east: Vec3 = [r(-sinRa), cosRa, 0];
    const north: Vec3 = [r(-sinDec * cosRa), r(-sinDec * sinRa), cosDec];
    const dir: Vec3 = [
      r(r(r(east[0] * pmRa) + r(north[0] * pmDec)) / mu),
      r(r(r(east[1] * pmRa) + r(north[1] * pmDec)) / mu),
      r(r(r(east[2] * pmRa) + r(north[2] * pmDec)) / mu),
    ];
    const theta = r(mu * dt);
    const ct = r(Math.cos(theta));
    const st = r(Math.sin(theta));
    n = [
      r(r(u0[0] * ct) + r(dir[0] * st)),
      r(r(u0[1] * ct) + r(dir[1] * st)),
      r(r(u0[2] * ct) + r(dir[2] * st)),
    ];
  }
  if (rec.plx > 0) {
    const plx = r(r(rec.plx * 10) * r(0.1 / MAS_PER_RAD));
    const eDot = r(r(f.obsPos[0] * n[0]) + r(f.obsPos[1] * n[1]) + r(f.obsPos[2] * n[2]));
    const t: Vec3 = [
      r(r(f.obsPos[0] - r(eDot * n[0])) * -plx),
      r(r(f.obsPos[1] - r(eDot * n[1])) * -plx),
      r(r(f.obsPos[2] - r(eDot * n[2])) * -plx),
    ];
    n = normalize3([r(n[0] + t[0]), r(n[1] + t[1]), r(n[2] + t[2])], r);
  }
  {
    const c = r(r(n[0] * f.sunDir[0]) + r(n[1] * f.sunDir[1]) + r(n[2] * f.sunDir[2]));
    const sin2 = r(1 - r(c * c));
    if (sin2 > 1e-6) {
      const k = r(r(r(f.deflectK * r(1 + c)) / 2) / sin2);
      const t: Vec3 = [
        r(r(n[0] - r(c * f.sunDir[0])) * k),
        r(r(n[1] - r(c * f.sunDir[1])) * k),
        r(r(n[2] - r(c * f.sunDir[2])) * k),
      ];
      n = normalize3([r(n[0] + t[0]), r(n[1] + t[1]), r(n[2] + t[2])], r);
    }
  }
  {
    const bn = r(r(f.beta[0] * n[0]) + r(f.beta[1] * n[1]) + r(f.beta[2] * n[2]));
    n = normalize3(
      [
        r(r(n[0] + f.beta[0]) - r(bn * n[0])),
        r(r(n[1] + f.beta[1]) - r(bn * n[1])),
        r(r(n[2] + f.beta[2]) - r(bn * n[2])),
      ],
      r,
    );
  }
  const m = f.toHorizon;
  return [
    r(r(r(m[0] * n[0]) + r(m[1] * n[1])) + r(m[2] * n[2])),
    r(r(r(m[3] * n[0]) + r(m[4] * n[1])) + r(m[5] * n[2])),
    r(r(r(m[6] * n[0]) + r(m[7] * n[1])) + r(m[8] * n[2])),
  ];
}

function normalize3(v: Vec3, r: (x: number) => number): Vec3 {
  const len = r(Math.sqrt(r(r(r(v[0] * v[0]) + r(v[1] * v[1])) + r(v[2] * v[2]))));
  return [r(v[0] / len), r(v[1] / len), r(v[2] / len)];
}

/** 地平系方向 → ICRS 方向（忽略光行差与偏转，量级 20″，用于粗筛与点选）。 */
export function horizonToIcrsApprox(site: SiteState, dir: Vec3): Vec3 {
  return mat3Apply(mat3Transpose(site.gcrsToHorizon), dir);
}

/** 星表记录（历元位置）的 ICRS 单位向量。 */
export function recordDir(rec: StarRecord): Vec3 {
  return dirFromRaDec((rec.ra * Math.PI) / 180, (rec.dec * Math.PI) / 180);
}

const DEG = Math.PI / 180;

/** starVertexGpu 里 refractDir 的 JS 镜像：可逐操作舍入到 float32，用于精度测试。 */
export function gpuRefractDir(h: Vec3, scale: number, round: (x: number) => number): Vec3 {
  const bennett = (hApp: number): number => {
    const d = round((hApp * 180) / Math.PI);
    return round(
      (1.02 / round(Math.tan(round((d + round(10.3 / (d + 5.11))) * DEG))) / 60) * DEG * scale,
    );
  };
  const alt = round(Math.asin(Math.max(-1, Math.min(1, h[1]))));
  const az = Math.atan2(h[2], h[0]);
  const ha = Math.max(alt, -DEG);
  let r = bennett(ha);
  r = bennett(ha + r);
  r = bennett(ha + r);
  r = bennett(ha + r);
  r = bennett(ha + r);
  if (alt < -DEG) r = round(r * Math.max(0, 1 - (-DEG - alt) / (2 * DEG)));
  const hApp = alt + r;
  return [
    round(Math.cos(hApp) * Math.cos(az)),
    round(Math.sin(hApp)),
    round(Math.cos(hApp) * Math.sin(az)),
  ];
}
