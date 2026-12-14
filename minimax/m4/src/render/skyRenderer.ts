/**
 * Frame orchestration.
 *
 * Everything that depends on the instant, the observer and the camera is worked
 * out once per frame here: the sky frame, the solar system, the sky brightness
 * and - from the field of view - the magnitude limit that decides which
 * catalogue tiles to fetch. The layers themselves only draw.
 *
 * The order of the passes is what produces the occlusion: sky gradient, then
 * the survey, then stars, then lines, then the Sun, Moon and planets, and
 * finally the ground over all of it, with the horizon line on top of that.
 */

import { DEG, RAD } from '../astro/constants';
import {
  apparentHorizontal,
  buildSkyFrame,
  horizontalViewOffset,
  tileCenterIcrs,
  viewToIcrs,
  type SkyFrame,
} from '../astro/astrometry';
import { NATURAL_DARK_SKY, airMass, skyBrightness, type SkyBrightness } from '../astro/atmosphere';
import { matApply, matMul, matTranspose, vecToRadec, type Vec3 } from '../astro/mat3';
import {
  maxProjectedRadius,
  offsetToPixel,
  projectionScale,
  unprojectPixel,
  type Viewport,
} from '../astro/projection';
import {
  SOLAR_SYSTEM_BODIES,
  bodyHorizontalDirection,
  solarSystemBodyState,
  type SolarSystemBodyState,
} from '../astro/solarsystem';
import { makeTimeContext, type EarthOrientationTable } from '../astro/time';
import { HipsGeometry } from '../data/hips';
import { STAR_FLOATS, STAR_OFFSET, magnitudeAtCount, type SkyManifest } from '../data/manifest';
import type { NamedStar } from '../data/names';
import type { SkyCulture } from '../data/skycultures';
import { StarCatalog, type StarTile } from '../data/starCatalog';
import { defaultState, observerOf, type AppState } from '../state';
import { HipsLayer } from './hipsLayer';
import {
  LineBuilder,
  arcBetween,
  greatCircle,
  parallel,
  type Arc,
  type LineStyle,
} from './lineGeometry';
import { LineLayer } from './lineLayer';
import {
  SolarSystemLayer,
  angularRadius,
  screenDirection,
  type BodySprite,
} from './solarSystemLayer';
import { skyColors } from './skyColor';
import { SkyLayer } from './skyLayer';
import { StarLayer } from './starLayer';

const TWO_PI = 2 * Math.PI;

/** Backing store resolution is capped here; the geometry is in CSS pixels anyway. */
const MAX_DPR = 2;

/**
 * Stars the renderer aims to have on screen per square CSS pixel. This is the
 * knob that turns the field of view into a magnitude limit: about 7.7 mag at
 * 90 degrees, and the whole catalogue from roughly 3 degrees down.
 */
const STARS_PER_PIXEL = 0.009;

/** V-band extinction at sea level, magnitudes per air mass. */
const EXTINCTION_COEFFICIENT = 0.22;

/** Milliseconds per frame spent recomputing apparent places after the epoch moved. */
const REFRESH_BUDGET_MS = 4;

/**
 * Survey display transfer. The mirrored DSS2 colour tiles are very dark - the
 * sky background sits near 0.027 and the Milky Way only reaches 0.06 to 0.27 -
 * so the background is subtracted and the rest scaled up into the range the
 * night sky gradient occupies.
 */
const HIPS_GAIN = 2.6;
const HIPS_PEDESTAL = 0.024;

/** How far from a click a body may be and still be picked, in CSS pixels. */
const PICK_RADIUS_PX = 12;
/** Planets are points at most zooms; they are drawn at least this large. */
const MIN_BODY_RADIUS_PX = 1.5;
/** Extinction applied to the Sun and Moon is capped so they stay visible as they set. */
const MAX_BODY_EXTINCTION = 1.2;

const GRID_STYLE: LineStyle = { color: [0.45, 0.62, 0.9, 0.26], width: 1 };
const GRID_MAJOR_STYLE: LineStyle = { color: [0.6, 0.78, 1.0, 0.5], width: 1.2 };
const HORIZON_STYLE: LineStyle = { color: [0.55, 0.8, 0.62, 0.7], width: 1.5 };
const FIGURE_STYLES: Readonly<Record<string, LineStyle>> = {
  western: { color: [0.42, 0.64, 0.98, 0.5], width: 1.1 },
  chinese: { color: [0.98, 0.74, 0.42, 0.45], width: 1.1 },
};
const DEFAULT_FIGURE_STYLE: LineStyle = { color: [0.6, 0.75, 0.95, 0.45], width: 1.1 };

/** A style with its opacity scaled, used to wash lines out under a bright sky. */
function faded(style: LineStyle, factor: number): LineStyle {
  if (factor >= 1) return style;
  return {
    color: [style.color[0], style.color[1], style.color[2], style.color[3] * factor],
    width: style.width,
  };
}

export interface SkyAssets {
  readonly manifest: SkyManifest;
  readonly eop: EarthOrientationTable;
  readonly namedStars: readonly NamedStar[];
  readonly cultures: readonly SkyCulture[];
}

export interface RenderStats {
  readonly frameMs: number;
  readonly starsDrawn: number;
  readonly starsResident: number;
  readonly tilesResident: number;
  readonly surveyTiles: number;
  readonly lineQuads: number;
  readonly limitMagnitude: number;
  readonly zenithBrightness: number;
  readonly fovDegrees: number;
}

export interface PickedStar {
  readonly kind: 'star';
  readonly hip: number;
  readonly tyc: string | null;
  readonly name: string | null;
  readonly designation: string | null;
  readonly hd: number | null;
  readonly spectralType: string | null;
  readonly magnitude: number;
  readonly bv: number;
  /** J2000, degrees. */
  readonly ra: number;
  readonly dec: number;
  /** mas. */
  readonly parallax: number;
  /** mas/yr, with the RA component already multiplied by cos(dec). */
  readonly pmRa: number;
  readonly pmDec: number;
  /** Apparent horizontal coordinates, degrees. */
  readonly azimuth: number;
  readonly altitude: number;
}

export interface PickedBody {
  readonly kind: 'body';
  readonly id: string;
  readonly name: string;
  readonly magnitude: number;
  readonly phase: number;
  /** AU. */
  readonly distance: number;
  /** Apparent place of date, degrees. */
  readonly ra: number;
  readonly dec: number;
  readonly azimuth: number;
  readonly altitude: number;
}

export type Picked = PickedStar | PickedBody;

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/** Grid arcs for a frame whose pole or zenith is the +z axis. */
function buildGridArcs(): { minor: Arc[]; major: Arc[] } {
  const minor: Arc[] = [];
  const major: Arc[] = [];
  const axis: Vec3 = [0, 0, 1];
  const start: Vec3 = [1, 0, 0];
  for (let deg = -75; deg <= 75; deg += 15) {
    const polar = (90 - deg) * DEG;
    (deg === 0 ? major : minor).push(parallel(axis, start, polar, 0, TWO_PI));
  }
  for (let i = 0; i < 12; i++) {
    const angle = i * 15 * DEG;
    minor.push(greatCircle([Math.cos(angle), Math.sin(angle), 0], axis, 0, TWO_PI));
  }
  return { minor, major };
}

const GRID_ARCS = buildGridArcs();
const HORIZON_ARC: Arc = greatCircle([1, 0, 0], [0, 1, 0], 0, TWO_PI);

/** Sample positions, in normalised viewport coordinates, for the solid angle integral. */
const SOLID_ANGLE_SAMPLES = (() => {
  const n = 8;
  const out = new Float64Array(n * n * 2);
  let k = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      out[k++] = ((i + 0.5) / n) * 2 - 1;
      out[k++] = ((j + 0.5) / n) * 2 - 1;
    }
  }
  return out;
})();

/**
 * Solid angle of the viewport, steradians.
 *
 * The stereographic area element is `4 dA / (1 + r^2)^2`, which is why the
 * integral is done numerically rather than approximated by a rectangle: at a
 * 180 degree field the two differ by a factor of two.
 */
function viewSolidAngle(viewport: Viewport, scale: number): number {
  const n = 8;
  const halfW = viewport.width / 2 / scale;
  const halfH = viewport.height / 2 / scale;
  const cellArea = ((2 * halfW) / n) * ((2 * halfH) / n);
  let sum = 0;
  for (let i = 0; i < SOLID_ANGLE_SAMPLES.length; i += 2) {
    const x = SOLID_ANGLE_SAMPLES[i] * halfW;
    const y = SOLID_ANGLE_SAMPLES[i + 1] * halfH;
    const r2 = x * x + y * y;
    sum += 4 / ((1 + r2) * (1 + r2));
  }
  return sum * cellArea;
}

/**
 * Constellation figures as great-circle arcs, in apparent ICRS.
 *
 * Aberration shifts the whole sky, so the figures are re-aberrated with the
 * stars. That only changes on the scale of a year, so the arcs are cached and
 * rebuilt only once the aberration vector has moved by more than 0.02".
 */
class FigureArcs {
  private readonly points: Float32Array;
  private arcs: Arc[] = [];
  private beta: Vec3 = [0, 0, 0];
  private primed = false;

  constructor(segments: Float32Array) {
    this.points = segments;
  }

  get(frame: SkyFrame): readonly Arc[] {
    const beta = frame.beta;
    const previous = this.beta;
    const drift =
      Math.abs(beta[0] - previous[0]) +
      Math.abs(beta[1] - previous[1]) +
      Math.abs(beta[2] - previous[2]);
    if (this.primed && drift < 1e-7) return this.arcs;

    const points = this.points;
    const arcs: Arc[] = [];
    for (let i = 0; i + 5 < points.length; i += 6) {
      const p = aberrate(points[i], points[i + 1], points[i + 2], beta);
      const q = aberrate(points[i + 3], points[i + 4], points[i + 5], beta);
      const arc = arcBetween(p, q);
      if (arc) arcs.push(arc);
    }
    this.arcs = arcs;
    this.beta = [beta[0], beta[1], beta[2]];
    this.primed = true;
    return arcs;
  }
}

function aberrate(x: number, y: number, z: number, beta: Vec3): Vec3 {
  const ax = x + beta[0];
  const ay = y + beta[1];
  const az = z + beta[2];
  const inv = 1 / Math.hypot(ax, ay, az);
  return [ax * inv, ay * inv, az * inv];
}

export class SkyRenderer {
  readonly viewport: Viewport = { width: 1, height: 1, fov: 90 * DEG };
  /** The frame the last `render` call built. Labels and picking read this. */
  frame: SkyFrame;
  /** Apparent places of the Sun, Moon and planets for the last frame. */
  readonly bodies: SolarSystemBodyState[] = [];
  brightness: SkyBrightness;
  limitMagnitude = 6;
  /** How much of the starlight survives the sky brightness: 1 on a dark night. */
  skyContrast = 1;

  private readonly gl: WebGL2RenderingContext;
  private readonly skyLayer: SkyLayer;
  private readonly starLayer: StarLayer;
  private readonly hipsLayer: HipsLayer;
  private readonly lineLayer: LineLayer;
  private readonly solarSystemLayer: SolarSystemLayer;
  private readonly lines = new LineBuilder();
  private readonly horizonLines = new LineBuilder();
  private readonly figures = new Map<string, FigureArcs>();
  private readonly namesByHip = new Map<number, NamedStar>();
  private sprites: BodySprite[] = [];
  /** The body each sprite was built for, in the same order. */
  private spriteBodies: SolarSystemBodyState[] = [];
  private groundShown = false;
  private width = 1;
  private height = 1;

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly assets: SkyAssets,
    private readonly catalog: StarCatalog,
    hipsGeometry: HipsGeometry,
  ) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.skyLayer = new SkyLayer(gl);
    this.starLayer = new StarLayer(gl);
    this.hipsLayer = new HipsLayer(gl, hipsGeometry);
    this.lineLayer = new LineLayer(gl);
    this.solarSystemLayer = new SolarSystemLayer(gl);

    for (const culture of assets.cultures) {
      for (const figure of culture.constellations) {
        this.figures.set(`${culture.id}/${figure.id}`, new FigureArcs(figure.segments));
      }
    }
    for (const star of assets.namedStars) this.namesByHip.set(star.hip, star);

    const state = defaultState();
    const observer = observerOf(state);
    this.frame = buildSkyFrame(makeTimeContext(state.jdUtc, assets.eop), observer, 0, 0);
    this.brightness = skyBrightness({
      sunAltitude: -Math.PI / 2,
      moonAltitude: -Math.PI / 2,
      moonPhaseAngle: Math.PI,
      lightPollution: 0,
    });
  }

  static async create(canvas: HTMLCanvasElement, assets: SkyAssets): Promise<SkyRenderer> {
    const [catalog, hipsGeometry] = await Promise.all([
      StarCatalog.create(assets.manifest),
      HipsGeometry.create(
        assets.manifest.files.hipsGeometryMeta,
        assets.manifest.files.hipsGeometry,
      ),
    ]);
    return new SkyRenderer(canvas, assets, catalog, hipsGeometry);
  }

  get culture(): readonly SkyCulture[] {
    return this.assets.cultures;
  }

  /** Match the backing store to the canvas' CSS size. */
  private resize(): void {
    const canvas = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    this.width = width;
    this.height = height;
  }

  render(state: AppState, jdUtc: number): RenderStats {
    const started = performance.now();
    const { gl } = this;
    this.resize();
    const { width, height } = this;
    const viewport = this.viewport;
    viewport.width = width;
    viewport.height = height;
    viewport.fov = state.fov * DEG;
    const scale = projectionScale(viewport);

    const observer = observerOf(state);
    const time = makeTimeContext(jdUtc, this.assets.eop);
    const frame = buildSkyFrame(time, observer, state.azimuth * DEG, state.altitude * DEG);
    this.frame = frame;

    const bodies = this.bodies;
    bodies.length = 0;
    for (const def of SOLAR_SYSTEM_BODIES) {
      bodies.push(solarSystemBodyState(def, jdUtc, observer.lat, observer.lon, observer.height));
    }
    const sun = bodies[0];
    const moon = bodies[1];
    const sunHor = bodyHorizontalDirection(frame.eqToHor, sun.direction);
    const moonHor = bodyHorizontalDirection(frame.eqToHor, moon.direction);
    const sunAltitude = Math.asin(clamp(sunHor[2], -1, 1));
    const moonAltitude = Math.asin(clamp(moonHor[2], -1, 1));
    const moonPhaseAngle = Math.acos(clamp(2 * moon.phase - 1, -1, 1));

    const brightness = skyBrightness({
      sunAltitude,
      moonAltitude,
      moonPhaseAngle,
      lightPollution: state.lightPollution,
    });
    this.brightness = brightness;

    // A brighter sky lowers the contrast of everything drawn on top of it, which
    // is what makes the Moon and a city sky wash the stars out.
    const excess = Math.max(0, 10 ** (-0.4 * (brightness.zenith - NATURAL_DARK_SKY)) - 1);
    const contrast = state.atmosphere > 0 ? 1 / Math.sqrt(1 + excess) : 1;
    this.skyContrast = contrast;
    // Lines and labels are not light, so they are not washed out as hard as the
    // stars are, but they still have to stop looking like a night sky at noon.
    const lineFade = state.atmosphere > 0 ? clamp(1.6 * Math.sqrt(contrast), 0.12, 1) : 1;
    const extinction = EXTINCTION_COEFFICIENT * state.atmosphere;
    const colors = skyColors({
      zenithMagnitude: brightness.zenith,
      moonlightMagnitude: brightness.moonlight,
      sunAltitude,
      atmosphere: state.atmosphere,
    });

    const solidAngle = viewSolidAngle(viewport, scale);
    const wanted = (STARS_PER_PIXEL * width * height * 4 * Math.PI) / solidAngle;
    const { manifest } = this.assets;
    const limit = clamp(
      magnitudeAtCount(manifest, wanted),
      manifest.brightestMagnitude,
      manifest.faintestMagnitude,
    );
    this.limitMagnitude = limit;

    const halfAngle = 2 * Math.atan(maxProjectedRadius(viewport)) + 1.5e-3;
    const cosCone = Math.cos(Math.min(Math.PI, halfAngle));
    const forward = tileCenterIcrs(frame, viewToIcrs(frame, [0, 0, 1]));

    if (state.stars) {
      this.catalog.update(frame, viewport, limit);
      this.catalog.refresh(frame, REFRESH_BUDGET_MS);
      for (const key of this.catalog.drainEvictions()) this.starLayer.forget(key);
    }
    if (state.milkyWay) this.hipsLayer.update(forward, halfAngle, viewport.fov, height);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const skyParams = {
      width,
      height,
      scale,
      colors,
      moonDirection: moonHor,
      sunDirection: sunHor,
    };
    this.skyLayer.drawSky(skyParams, frame.horToView);

    let surveyTiles = 0;
    if (state.milkyWay) {
      surveyTiles = this.hipsLayer.draw(frame, {
        width,
        height,
        scale,
        extinction,
        gain: HIPS_GAIN * contrast,
        pedestal: HIPS_PEDESTAL,
      });
    }

    let starsDrawn = 0;
    if (state.stars) {
      starsDrawn = this.starLayer.draw(
        frame,
        {
          pixelAngle: 2 / scale,
          scale,
          width,
          height,
          limitMagnitude: limit,
          extinction,
          gain: contrast,
        },
        this.catalog.visibleTiles,
      );
    }

    this.lines.clear();
    if (state.equatorialGrid) {
      const toView = matMul(frame.horToView, frame.eqToHor);
      this.lines.addArcs(GRID_ARCS.minor, faded(GRID_STYLE, lineFade), toView, viewport, cosCone);
      this.lines.addArcs(
        GRID_ARCS.major,
        faded(GRID_MAJOR_STYLE, lineFade),
        toView,
        viewport,
        cosCone,
      );
    }
    if (state.horizontalGrid) {
      this.lines.addArcs(
        GRID_ARCS.minor,
        faded(GRID_STYLE, lineFade),
        frame.horToView,
        viewport,
        cosCone,
      );
      this.lines.addArcs(
        GRID_ARCS.major,
        faded(GRID_MAJOR_STYLE, lineFade),
        frame.horToView,
        viewport,
        cosCone,
      );
    }
    if (state.culture) this.addFigures(frame, viewport, cosCone, state.culture, lineFade);
    const lineQuads = this.lineLayer.draw(this.lines, width, height);

    this.sprites = [];
    this.spriteBodies.length = 0;
    if (state.planets) {
      this.sprites = this.buildSprites(frame, viewport, scale, extinction, sunHor);
    }
    if (this.sprites.length > 0) {
      this.solarSystemLayer.draw(this.sprites, width, height, scale);
    }

    this.groundShown = state.ground;
    if (state.ground) {
      this.skyLayer.drawGround(skyParams, frame.horToView);
      this.horizonLines.clear();
      this.horizonLines.addArcs([HORIZON_ARC], HORIZON_STYLE, frame.horToView, viewport, cosCone);
      this.lineLayer.draw(this.horizonLines, width, height);
    }

    return {
      frameMs: performance.now() - started,
      starsDrawn,
      starsResident: this.catalog.residentStars,
      tilesResident: this.catalog.residentTiles,
      surveyTiles,
      lineQuads,
      limitMagnitude: limit,
      zenithBrightness: brightness.zenith,
      fovDegrees: state.fov,
    };
  }

  private addFigures(
    frame: SkyFrame,
    viewport: Viewport,
    cosCone: number,
    cultureId: string,
    fade: number,
  ): void {
    const culture = this.assets.cultures.find((entry) => entry.id === cultureId);
    if (!culture) return;
    const style = faded(FIGURE_STYLES[cultureId] ?? DEFAULT_FIGURE_STYLE, fade);
    for (const figure of culture.constellations) {
      const arcs = this.figures.get(`${cultureId}/${figure.id}`);
      if (!arcs) continue;
      this.lines.addArcs(arcs.get(frame), style, frame.icrsToView, viewport, cosCone);
    }
  }

  private buildSprites(
    frame: SkyFrame,
    viewport: Viewport,
    scale: number,
    extinction: number,
    sunHor: Vec3,
  ): BodySprite[] {
    const sunOffset = horizontalViewOffset(frame, sunHor);
    const sprites: BodySprite[] = [];
    for (let i = 0; i < this.bodies.length; i++) {
      const body = this.bodies[i];
      const def = SOLAR_SYSTEM_BODIES[i];
      const hor = bodyHorizontalDirection(frame.eqToHor, body.direction);
      const offset = horizontalViewOffset(frame, hor);
      const pixel = offsetToPixel(offset[0], offset[1], offset[2], viewport);
      if (!pixel) continue;
      this.spriteBodies.push(body);
      // The stereographic scale varies across a wide field, so the disc is
      // sized with the local scale at the body's own position.
      const x = (pixel[0] - viewport.width / 2) / scale;
      const y = (pixel[1] - viewport.height / 2) / scale;
      const localPixelAngle = 2 / (scale * (1 + x * x + y * y));
      const radius = Math.max(
        angularRadius(body.id, body.distance) / localPixelAngle,
        MIN_BODY_RADIUS_PX,
      );
      const glow = radius + clamp(2.5 * (4 - body.magnitude), 1.5, 26);
      const dimming = Math.min(
        extinction * airMass(Math.asin(clamp(hor[2], -1, 1))),
        MAX_BODY_EXTINCTION,
      );
      const dim = 10 ** (-0.4 * dimming);
      const redden = 10 ** (-0.4 * 0.15 * dimming);
      sprites.push({
        offset,
        radius,
        glow,
        phase: body.phase,
        color: [
          def.color[0] * dim,
          def.color[1] * dim * redden,
          def.color[2] * dim * redden * redden,
        ],
        sunDirection: screenDirection(offset, sunOffset, viewport),
      });
    }
    return sprites;
  }

  /**
   * The object under a screen position, or null.
   *
   * Picking goes through the same projection as everything else: the pixel is
   * unprojected to a view direction, that direction is rotated into ICRS, and
   * the catalogue is asked for the nearest star to it.
   */
  pick(clientX: number, clientY: number): Picked | null {
    const rect = this.canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const viewport = this.viewport;
    const view = unprojectPixel(px, py, viewport);
    if (!view) return null;

    const frame = this.frame;
    if (this.groundShown) {
      // The ground is drawn over everything below the horizon, so there is
      // nothing to pick there.
      const horizontal = matApply(matTranspose(frame.horToView), view);
      if (horizontal[2] < 0) return null;
    }
    const scale = projectionScale(viewport);
    const x = (px - viewport.width / 2) / scale;
    const y = (py - viewport.height / 2) / scale;
    const pixelAngle = 2 / (scale * (1 + x * x + y * y));
    const reach = PICK_RADIUS_PX * pixelAngle;

    for (let i = 0; i < this.sprites.length; i++) {
      const sprite = this.sprites[i];
      const pixel = offsetToPixel(sprite.offset[0], sprite.offset[1], sprite.offset[2], viewport);
      if (!pixel) continue;
      if (Math.hypot(pixel[0] - px, pixel[1] - py) > sprite.radius + PICK_RADIUS_PX) continue;
      const body = this.spriteBodies[i];
      const hor = bodyHorizontalDirection(frame.eqToHor, body.direction);
      return {
        kind: 'body',
        id: body.id,
        name: body.name,
        magnitude: body.magnitude,
        phase: body.phase,
        distance: body.distance,
        ra: body.ra * RAD,
        dec: body.dec * RAD,
        azimuth: Math.atan2(hor[0], hor[1]) * RAD,
        altitude: Math.asin(clamp(hor[2], -1, 1)) * RAD,
      };
    }

    const icrs = viewToIcrs(frame, view);
    let bestTile: StarTile | null = null;
    let bestIndex = -1;
    let bestScore = Infinity;
    for (const tile of this.catalog.visibleTiles) {
      const centre = tile.apparentCentre;
      const dot = centre[0] * icrs[0] + centre[1] * icrs[1] + centre[2] * icrs[2];
      if (dot < Math.cos(Math.min(Math.PI, tile.radius + reach))) continue;
      const index = StarCatalog.nearest(tile, icrs, reach);
      if (index < 0) continue;
      const apparent = tile.apparent;
      const sx = centre[0] + apparent[index * 3];
      const sy = centre[1] + apparent[index * 3 + 1];
      const sz = centre[2] + apparent[index * 3 + 2];
      const separation = Math.acos(clamp(sx * icrs[0] + sy * icrs[1] + sz * icrs[2], -1, 1));
      const magnitude = tile.raw[index * STAR_FLOATS + STAR_OFFSET.vmag];
      // A bright star is easier to hit than a faint one at the same distance.
      const score = separation - 0.15 * pixelAngle * Math.max(0, 6 - magnitude);
      if (score < bestScore) {
        bestScore = score;
        bestTile = tile;
        bestIndex = index;
      }
    }
    if (!bestTile) return null;

    const raw = bestTile.raw;
    const o = bestIndex * STAR_FLOATS;
    const u0: Vec3 = [
      bestTile.centre[0] + raw[o + STAR_OFFSET.x],
      bestTile.centre[1] + raw[o + STAR_OFFSET.y],
      bestTile.centre[2] + raw[o + STAR_OFFSET.z],
    ];
    const { ra, dec } = vecToRadec(u0);
    const horizontal = apparentHorizontal(frame, u0, {
      pmRa: raw[o + STAR_OFFSET.pmRa],
      pmDec: raw[o + STAR_OFFSET.pmDec],
      parallax: raw[o + STAR_OFFSET.parallax],
      radialVelocity: 0,
    });
    const hip = Math.round(raw[o + STAR_OFFSET.hip]);
    const zone = Math.round(raw[o + STAR_OFFSET.tycZone]);
    const packedRun = Math.round(raw[o + STAR_OFFSET.tycRun]);
    const named = hip > 0 ? this.namesByHip.get(hip) : undefined;
    return {
      kind: 'star',
      hip,
      tyc: zone > 0 ? `TYC ${zone}-${Math.floor(packedRun / 8)}-${packedRun % 8}` : null,
      name: named?.name ?? null,
      designation: named?.designation ?? null,
      hd: named?.hd ?? null,
      spectralType: named?.spect ?? null,
      magnitude: raw[o + STAR_OFFSET.vmag],
      bv: raw[o + STAR_OFFSET.bv],
      ra: ra * RAD,
      dec: dec * RAD,
      parallax: raw[o + STAR_OFFSET.parallax] * RAD * 3600 * 1000,
      pmRa: raw[o + STAR_OFFSET.pmRa] * RAD * 3600 * 1000,
      pmDec: raw[o + STAR_OFFSET.pmDec] * RAD * 3600 * 1000,
      azimuth: horizontal.az * RAD,
      altitude: horizontal.alt * RAD,
    };
  }

  dispose(): void {
    this.skyLayer.dispose();
    this.starLayer.dispose();
    this.hipsLayer.dispose();
    this.lineLayer.dispose();
    this.solarSystemLayer.dispose();
  }
}
