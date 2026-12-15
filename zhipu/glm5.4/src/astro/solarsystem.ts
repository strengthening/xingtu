// 太阳、月球与八大行星的视位置（VSOP87 + ELP2000-82B）。
//
// 处理链（与 JPL Horizons 的 OBSERVER 量 1、2 对应）：
//   几何位置（TDB）→ 光行时迭代 → 观测者地心位置（地平视差）→ 光行差 → 视方向（GCRS）
//   → 偏差-岁差-章动 → 真赤道-真春分点 → 地平坐标。
// 单元测试用 Horizons 的 DE 星历输出做独立核对（tests/fixtures/horizons）。

import type { Mat3, Vec3 } from './vector.ts';
import {
  add,
  angleBetween,
  mat3Apply,
  normalize,
  raDecFromDir,
  rotX,
  scale,
  sub,
  tangentFrame,
} from './vector.ts';
import type { AstroTime } from './time.ts';
import { vsopPosition, vsopTime, type VsopBody } from './vsop87.ts';
import { moonGeocentric } from './moon.ts';
import { type SiteState, toHorizon, anp } from './observer.ts';
import { aberrate } from './stars.ts';
import { AU_KM, C_AU_PER_DAY } from './constants.ts';
import { nutation, obliquity } from './earthorientation.ts';

export type BodyId =
  'sun' | 'moon' | 'mercury' | 'venus' | 'mars' | 'jupiter' | 'saturn' | 'uranus' | 'neptune';

interface BodyInfo {
  id: BodyId;
  nameZh: string;
  nameEn: string;
  /** 赤道半径（km） */
  radiusKm: number;
  /** 星等公式里的 V(1,0)：日心距与地心距均为 1 AU、相角 0 时的视星等 */
  v10: number;
  /** 相角修正 Δm = c1·FV + c2·FV² + c3·FV³（FV 为相角度数）；天文年历（Meeus 1998 第 41 章） */
  magPhase: [number, number, number];
  /** 显示用颜色（sRGB） */
  color: string;
}

export const BODIES: readonly BodyInfo[] = [
  {
    id: 'sun',
    nameZh: '太阳',
    nameEn: 'Sun',
    radiusKm: 695_700,
    v10: -26.74,
    magPhase: [0, 0, 0],
    color: '#fff4e0',
  },
  {
    id: 'moon',
    nameZh: '月球',
    nameEn: 'Moon',
    radiusKm: 1737.4,
    v10: 0,
    magPhase: [0, 0, 0],
    color: '#e8e6e0',
  },
  {
    id: 'mercury',
    nameZh: '水星',
    nameEn: 'Mercury',
    radiusKm: 2439.7,
    v10: -0.36,
    magPhase: [0.027, 0, 2.2e-9],
    color: '#d9cfc0',
  },
  {
    id: 'venus',
    nameZh: '金星',
    nameEn: 'Venus',
    radiusKm: 6051.8,
    v10: -4.34,
    magPhase: [0.013, 0, 4.2e-7],
    color: '#fff2d2',
  },
  {
    id: 'mars',
    nameZh: '火星',
    nameEn: 'Mars',
    radiusKm: 3389.5,
    v10: -1.52,
    magPhase: [0.016, 0, 0],
    color: '#e6a27a',
  },
  {
    id: 'jupiter',
    nameZh: '木星',
    nameEn: 'Jupiter',
    radiusKm: 69_911,
    v10: -9.25,
    magPhase: [0.005, 0, 0],
    color: '#e9d9b8',
  },
  {
    id: 'saturn',
    nameZh: '土星',
    nameEn: 'Saturn',
    radiusKm: 58_232,
    v10: -8.68,
    magPhase: [0.034, 0, 0],
    color: '#e8d8a8',
  },
  {
    id: 'uranus',
    nameZh: '天王星',
    nameEn: 'Uranus',
    radiusKm: 25_362,
    v10: -7.15,
    magPhase: [0.001, 0, 0],
    color: '#bfe3e6',
  },
  {
    id: 'neptune',
    nameZh: '海王星',
    nameEn: 'Neptune',
    radiusKm: 24_622,
    v10: -6.87,
    magPhase: [0.001, 0, 0],
    color: '#7fa7e6',
  },
];

const VSOP_OF: Partial<Record<BodyId, VsopBody>> = {
  mercury: 'mer',
  venus: 'ven',
  mars: 'mar',
  jupiter: 'jup',
  saturn: 'sat',
  uranus: 'ura',
  neptune: 'nep',
};

const RAD2DEG = 180 / Math.PI;

export interface BodyState {
  id: BodyId;
  /** 地心天测量方向（GCRS，含光行时，不含光行差与地平视差）：对应 Horizons 的地心量 1 */
  geoDirGcrs: Vec3;
  /** 站心天测量方向（GCRS，含光行时与地平视差，不含光行差） */
  astroDirGcrs: Vec3;
  /** 视方向（GCRS，含光行时、地平视差与光行差） */
  dirGcrs: Vec3;
  /** 观测者到天体中心的距离（AU） */
  distAu: number;
  /** 地心距离（AU） */
  geoDistAu: number;
  /** 角半径（弧度） */
  angularRadius: number;
  /** 相角（度）：太阳—天体—观测者 */
  phaseAngleDeg: number;
  /** 被照亮的比例 */
  illuminatedFraction: number;
  /** 亮边缘中点的位置角（度，自北经过东） */
  brightLimbAngleDeg: number;
  /** 目视星等 */
  magnitude: number;
  /** 视赤经、赤纬（度，真赤道与真春分点） */
  raDeg: number;
  decDeg: number;
  /** 视黄经、黄纬（度，真黄道 of date） */
  eclLonDeg: number;
  eclLatDeg: number;
  /** 地平坐标（度，不含折射）与地平系方向 */
  altDeg: number;
  azDeg: number;
  dirHor: Vec3;
}

/**
 * 星历查询（AU，GCRS 轴向）。VSOP87E 的 sun 是太阳的质心位置，其余 VSOP87A 是日心位置。
 * 同一帧内会反复查询相近时刻，按 (天体, 时刻) 缓存。
 */
class Ephemeris {
  private readonly cache = new Map<string, Vec3>();
  private readonly eclToGcrs: Mat3;

  constructor(eclToGcrs: Mat3) {
    this.eclToGcrs = eclToGcrs;
  }

  private remember(key: string, value: () => Vec3): Vec3 {
    let v = this.cache.get(key);
    if (!v) {
      v = value();
      this.cache.set(key, v);
    }
    return v;
  }

  private ecl(body: VsopBody, jdTdb: number): Vec3 {
    return this.remember(`${body}:${jdTdb}`, () =>
      mat3Apply(this.eclToGcrs, vsopPosition(body, vsopTime(jdTdb))),
    );
  }

  /** 太阳的质心位置。 */
  sun(jdTdb: number): Vec3 {
    return this.ecl('sun', jdTdb);
  }

  /** 地球的质心位置。 */
  earth(jdTdb: number): Vec3 {
    return this.remember(`earth:${jdTdb}`, () => add(this.sun(jdTdb), this.ecl('ear', jdTdb)));
  }

  /** 天体的地心几何位置（同一时刻，未做光行时改正）。 */
  geocentric(id: BodyId, jdTdb: number): Vec3 {
    return this.remember(`geo:${id}:${jdTdb}`, () => {
      if (id === 'sun') return scale(this.ecl('ear', jdTdb), -1);
      if (id === 'moon') return mat3Apply(this.eclToGcrs, scale(moonGeocentric(jdTdb), 1 / AU_KM));
      return sub(this.ecl(VSOP_OF[id]!, jdTdb), this.ecl('ear', jdTdb));
    });
  }

  /** 天体的质心位置。 */
  bary(id: BodyId, jdTdb: number): Vec3 {
    return this.remember(`bary:${id}:${jdTdb}`, () =>
      id === 'sun' ? this.sun(jdTdb) : add(this.earth(jdTdb), this.geocentric(id, jdTdb)),
    );
  }
}

/** 光行时迭代 + 地平视差 + 光行差。 */
function apparentDirection(
  id: BodyId,
  time: AstroTime,
  eph: Ephemeris,
  obsPosGcrs: Vec3,
  obsVelBary: Vec3,
): { geo: Vec3; astro: Vec3; dir: Vec3; dist: number; geoDist: number } {
  // 光行时：天体取发出时刻 t − τ 的位置，观测者（地球）取接收时刻 t 的位置
  const earth = eph.earth(time.jdTdb);
  let tau = 0;
  let geo = sub(eph.bary(id, time.jdTdb), earth);
  for (let i = 0; i < 4; i++) {
    geo = sub(eph.bary(id, time.jdTdb - tau), earth);
    tau = Math.hypot(geo[0], geo[1], geo[2]) / C_AU_PER_DAY;
  }
  const geoDist = Math.hypot(geo[0], geo[1], geo[2]);
  const topo = sub(geo, obsPosGcrs);
  const dist = Math.hypot(topo[0], topo[1], topo[2]);
  const astro = normalize(topo);
  return { geo: normalize(geo), astro, dir: aberrate(astro, obsVelBary), dist, geoDist };
}

/** 月球星等（Meeus 1998 第 48 章）。 */
function moonMagnitude(phaseAngleDeg: number, distAu: number): number {
  const i = phaseAngleDeg;
  return -12.74 + 0.026 * i + 4e-9 * i ** 3 + 5 * Math.log10((distAu * AU_KM) / 384_400);
}

/** 亮边缘中点的位置角：天体到太阳的方向在其切平面上的方位（度，自北经过东）。 */
function brightLimbAngle(bodyDir: Vec3, sunDir: Vec3): number {
  const { u: east, v: north } = tangentFrame(bodyDir);
  const proj = sub(
    sunDir,
    scale(bodyDir, sunDir[0] * bodyDir[0] + sunDir[1] * bodyDir[1] + sunDir[2] * bodyDir[2]),
  );
  const e = proj[0] * east[0] + proj[1] * east[1] + proj[2] * east[2];
  const n = proj[0] * north[0] + proj[1] * north[1] + proj[2] * north[2];
  return anp(Math.atan2(e, n)) * RAD2DEG;
}

/** 计算全部天体在给定观测者状态下的视位置。 */
export function computeBodies(site: SiteState): BodyState[] {
  const { time } = site;
  const eph = new Ephemeris(site.eclToGcrs);
  const sunBary = eph.sun(time.jdTdb);
  // 真黄道 of date 的黄赤交角（含章动）
  const epsTrue = obliquity(time.tt) + nutation(time.tt).deps;
  const eqToEcl = rotX(-epsTrue);
  const deg = (v: number): number => v * RAD2DEG;

  const sun = apparentDirection('sun', time, eph, site.posGcrs, site.velBary);

  return BODIES.map((info): BodyState => {
    const lt =
      info.id === 'sun' ? sun : apparentDirection(info.id, time, eph, site.posGcrs, site.velBary);
    const dirTrue = mat3Apply(site.npb, lt.dir);
    const { ra, dec } = raDecFromDir(dirTrue);
    const ecl = mat3Apply(eqToEcl, dirTrue);
    const h = toHorizon(site, dirTrue);

    // 相角：太阳—天体—观测者（用观测时刻的瞬时位置即可，误差 ≪ 0.01°）
    const bodyBary = eph.bary(info.id, time.jdTdb);
    const phaseAngle =
      info.id === 'sun' ? 0 : angleBetween(sub(sunBary, bodyBary), sub(site.posBary, bodyBary));
    const illum = (1 + Math.cos(phaseAngle)) / 2;

    const r = info.radiusKm / AU_KM;
    const angularRadius = Math.asin(Math.min(1, r / lt.dist));

    let magnitude: number;
    if (info.id === 'sun') {
      magnitude = info.v10 + 5 * Math.log10(lt.geoDist);
    } else if (info.id === 'moon') {
      magnitude = moonMagnitude(deg(phaseAngle), lt.dist);
    } else {
      const helioDist = Math.hypot(...sub(bodyBary, sunBary));
      const fv = deg(phaseAngle);
      const [c1, c2, c3] = info.magPhase;
      magnitude =
        info.v10 + 5 * Math.log10(helioDist * lt.geoDist) + c1 * fv + c2 * fv * fv + c3 * fv ** 3;
    }

    return {
      id: info.id,
      geoDirGcrs: lt.geo,
      astroDirGcrs: lt.astro,
      dirGcrs: lt.dir,
      distAu: lt.dist,
      geoDistAu: lt.geoDist,
      angularRadius,
      phaseAngleDeg: deg(phaseAngle),
      illuminatedFraction: illum,
      brightLimbAngleDeg: info.id === 'sun' ? 0 : brightLimbAngle(lt.dir, sun.dir),
      magnitude,
      raDeg: deg(ra),
      decDeg: deg(dec),
      eclLonDeg: deg(anp(Math.atan2(ecl[1], ecl[0]))),
      eclLatDeg: deg(Math.asin(Math.max(-1, Math.min(1, ecl[2])))),
      altDeg: deg(h.alt),
      azDeg: deg(h.az),
      dirHor: h.dir,
    };
  });
}
