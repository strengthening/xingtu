/**
 * Label overlay: names for bright stars, the Sun, Moon and planets, the
 * constellation figures and the cardinal points.
 *
 * Labels are drawn on a 2D canvas over the WebGL view. Every position comes
 * from the same double-precision projection the renderer uses, so a label sits
 * exactly on its star at any zoom.
 *
 * Which labels appear is a function of the field of view: only stars brighter
 * than about magnitude 2 at a wide field, reaching the whole named set at a
 * narrow one. The survivors are chosen greedily in priority order with a
 * rectangle test, so labels never overlap.
 */

import { DEG, MAS } from '../astro/constants';
import {
  apparentIcrs,
  horizontalViewOffset,
  viewOffset,
  viewToIcrs,
  type SkyFrame,
} from '../astro/astrometry';
import { matApply, matMul, radecToVec, type Vec3 } from '../astro/mat3';
import { maxProjectedRadius, offsetToPixel, type Viewport } from '../astro/projection';
import { bodyHorizontalDirection, type SolarSystemBodyState } from '../astro/solarsystem';
import type { NamedStar } from '../data/names';
import type { SkyCulture } from '../data/skycultures';
import type { AppState } from '../state';

export const BODY_LABELS: Readonly<Record<string, string>> = {
  sun: '太阳',
  moon: '月亮',
  mercury: '水星',
  venus: '金星',
  mars: '火星',
  jupiter: '木星',
  saturn: '土星',
  uranus: '天王星',
  neptune: '海王星',
};

const CARDINALS: readonly {
  readonly azimuth: number;
  readonly text: string;
  readonly major: boolean;
}[] = [
  { azimuth: 0, text: '北 N', major: true },
  { azimuth: 90, text: '东 E', major: true },
  { azimuth: 180, text: '南 S', major: true },
  { azimuth: 270, text: '西 W', major: true },
  { azimuth: 45, text: '东北', major: false },
  { azimuth: 135, text: '东南', major: false },
  { azimuth: 225, text: '西南', major: false },
  { azimuth: 315, text: '西北', major: false },
];

/** Faintest star labelled at a wide field, and how fast that opens up with zoom. */
const LABEL_BASE_MAGNITUDE = 2.0;
const LABEL_GAIN_PER_DECADE = 1.7;

interface Candidate {
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly rank: number;
  readonly font: string;
  readonly color: string;
  readonly align: CanvasTextAlign;
  /** Vertical offset from the anchor to the text's middle. */
  readonly dy: number;
  /** 1 for bodies and compass points, lower for anything the sky can wash out. */
  readonly alpha: number;
}

interface StarLabel {
  readonly u0: Vec3;
  readonly pmRa: number;
  readonly pmDec: number;
  readonly parallax: number;
  readonly text: string;
  readonly magnitude: number;
}

export interface LabelSource {
  readonly viewport: Viewport;
  readonly frame: SkyFrame;
  readonly bodies: readonly SolarSystemBodyState[];
  readonly state: AppState;
  /** Opacity of the star and figure names, 1 on a dark night. */
  readonly skyFade: number;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/** Magnitude limit of the star labels for a field of view in degrees. */
export function labelMagnitudeLimit(fovDegrees: number): number {
  const limit =
    LABEL_BASE_MAGNITUDE + LABEL_GAIN_PER_DECADE * Math.log10(90 / Math.max(fovDegrees, 1e-6));
  return clamp(limit, LABEL_BASE_MAGNITUDE, 8);
}

export class LabelLayer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly stars: StarLabel[];
  private readonly figureCentres = new Map<string, { u0: Vec3; text: string }[]>();
  private readonly candidates: Candidate[] = [];
  private readonly boxes: number[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    namedStars: readonly NamedStar[],
    cultures: readonly SkyCulture[],
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas is not available');
    this.ctx = ctx;

    this.stars = namedStars
      .map((star) => ({
        u0: radecToVec(star.ra * DEG, star.dec * DEG),
        pmRa: star.pmRa * MAS,
        pmDec: star.pmDec * MAS,
        parallax: star.parallax * MAS,
        text: star.name ?? star.designation ?? '',
        magnitude: star.mag,
      }))
      .filter((star) => star.text !== '')
      .sort((a, b) => a.magnitude - b.magnitude);

    for (const culture of cultures) {
      this.figureCentres.set(
        culture.id,
        culture.constellations.map((figure) => ({
          u0: figure.center,
          text: figure.native ?? figure.name ?? '',
        })),
      );
    }
  }

  private resize(): { width: number; height: number } {
    const { canvas } = this;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { width, height };
  }

  /** Reserve a box if it is free; returns false when it would overlap another. */
  private place(x0: number, y0: number, x1: number, y1: number): boolean {
    const boxes = this.boxes;
    for (let i = 0; i < boxes.length; i += 4) {
      if (x0 < boxes[i + 2] && x1 > boxes[i] && y0 < boxes[i + 3] && y1 > boxes[i + 1])
        return false;
    }
    boxes.push(x0, y0, x1, y1);
    return true;
  }

  draw(source: LabelSource): void {
    const { ctx } = this;
    const { width, height } = this.resize();
    ctx.clearRect(0, 0, width, height);
    const { state } = source;
    if (!state.labels) return;

    const { viewport, frame } = source;
    const candidates = this.candidates;
    candidates.length = 0;
    this.boxes.length = 0;

    const margin = 40;
    const onScreen = (x: number, y: number): boolean =>
      x > -margin && x < width + margin && y > -margin && y < height + margin;

    // The horizontal frame is needed to hide labels the ground would cover.
    const toHor = matMul(frame.eqToHor, frame.celestial.bpn);
    const hidden = (icrs: Vec3): boolean => {
      if (!state.ground) return false;
      const hor = matApply(toHor, icrs);
      return hor[2] < -0.01;
    };

    const toPixel = (icrs: Vec3): [number, number] | null => {
      const offset = viewOffset(frame, icrs);
      return offsetToPixel(offset[0], offset[1], offset[2], viewport);
    };

    for (const cardinal of CARDINALS) {
      const azimuth = cardinal.azimuth * DEG;
      const hor: Vec3 = [Math.sin(azimuth), Math.cos(azimuth), 0];
      const offset = horizontalViewOffset(frame, hor);
      const pixel = offsetToPixel(offset[0], offset[1], offset[2], viewport);
      if (!pixel || !onScreen(pixel[0], pixel[1])) continue;
      candidates.push({
        x: pixel[0],
        y: pixel[1],
        text: cardinal.text,
        rank: cardinal.major ? 0 : 1,
        font: cardinal.major ? '600 14px system-ui, sans-serif' : '12px system-ui, sans-serif',
        color: cardinal.major ? '#a8e6b4' : '#7fae8a',
        align: 'center',
        dy: -12,
        alpha: 1,
      });
    }

    if (state.planets) {
      for (const body of source.bodies) {
        const hor = bodyHorizontalDirection(frame.eqToHor, body.direction);
        if (state.ground && hor[2] < -0.01) continue;
        const offset = horizontalViewOffset(frame, hor);
        const pixel = offsetToPixel(offset[0], offset[1], offset[2], viewport);
        if (!pixel || !onScreen(pixel[0], pixel[1])) continue;
        candidates.push({
          x: pixel[0],
          y: pixel[1],
          text: BODY_LABELS[body.id] ?? body.name,
          rank: body.id === 'sun' || body.id === 'moon' ? 2 : 3,
          font: '600 13px system-ui, sans-serif',
          color: '#ffe7ad',
          align: 'left',
          dy: -10,
          alpha: 1,
        });
      }
    }

    if (state.stars) {
      const limit = labelMagnitudeLimit(state.fov);
      const forward = viewToIcrs(frame, [0, 0, 1]);
      const halfAngle = 2 * Math.atan(maxProjectedRadius(viewport)) + 0.02;
      const cosCone = Math.cos(Math.min(Math.PI, halfAngle));
      for (const star of this.stars) {
        if (star.magnitude > limit) break;
        if (star.u0[0] * forward[0] + star.u0[1] * forward[1] + star.u0[2] * forward[2] < cosCone) {
          continue;
        }
        const apparent = apparentIcrs(frame, star.u0, {
          pmRa: star.pmRa,
          pmDec: star.pmDec,
          parallax: star.parallax,
          radialVelocity: 0,
        });
        if (hidden(apparent)) continue;
        const pixel = toPixel(apparent);
        if (!pixel || !onScreen(pixel[0], pixel[1])) continue;
        candidates.push({
          x: pixel[0],
          y: pixel[1],
          text: star.text,
          rank: 4 + star.magnitude / 100,
          font: '12px system-ui, sans-serif',
          color: '#d5e4ff',
          align: 'left',
          dy: -8,
          alpha: source.skyFade,
        });
      }
    }

    if (state.culture && state.fov <= 60) {
      const figures = this.figureCentres.get(state.culture);
      const color = state.culture === 'chinese' ? '#ffcf8f' : '#9cc0ff';
      if (figures) {
        for (const figure of figures) {
          if (figure.text === '') continue;
          const centre: Vec3 = [
            figure.u0[0] + frame.beta[0],
            figure.u0[1] + frame.beta[1],
            figure.u0[2] + frame.beta[2],
          ];
          const inv = 1 / Math.hypot(centre[0], centre[1], centre[2]);
          const apparent: Vec3 = [centre[0] * inv, centre[1] * inv, centre[2] * inv];
          if (hidden(apparent)) continue;
          const pixel = toPixel(apparent);
          if (!pixel || !onScreen(pixel[0], pixel[1])) continue;
          candidates.push({
            x: pixel[0],
            y: pixel[1],
            text: figure.text,
            rank: 6,
            font: 'italic 13px system-ui, sans-serif',
            color,
            align: 'center',
            dy: 0,
            alpha: source.skyFade,
          });
        }
      }
    }

    candidates.sort((a, b) => a.rank - b.rank);
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const candidate of candidates) {
      ctx.font = candidate.font;
      const textWidth = ctx.measureText(candidate.text).width;
      const left = candidate.align === 'center' ? candidate.x - textWidth / 2 : candidate.x + 7;
      const top = candidate.y + candidate.dy - 8;
      if (!this.place(left - 3, top - 2, left + textWidth + 3, top + 18)) continue;
      ctx.globalAlpha = candidate.alpha;
      ctx.textAlign = 'left';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(4, 6, 12, 0.85)';
      ctx.strokeText(candidate.text, left, top + 8);
      ctx.fillStyle = candidate.color;
      ctx.fillText(candidate.text, left, top + 8);
    }
    ctx.globalAlpha = 1;
  }
}
