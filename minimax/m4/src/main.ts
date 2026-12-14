import './style.css';

import { DEG, RAD } from './astro/constants';
import { matMul, rotationBetween, type Mat3, type Vec3 } from './astro/mat3';
import { unprojectPixel } from './astro/projection';
import { loadEarthOrientation } from './data/eop';
import { loadManifest } from './data/manifest';
import { loadNamedStars } from './data/names';
import { loadSkyCultures } from './data/skycultures';
import { SkyRenderer } from './render/skyRenderer';
import {
  MAX_FOV_DEG,
  MIN_FOV_DEG,
  normalizeState,
  stateFromUrl,
  stateToUrl,
  type AppState,
} from './state';
import { Ui } from './ui/controls';
import { LabelLayer } from './ui/labels';

const DAY_MS = 86400000;
/** A drag shorter than this many pixels is a click, not a pan. */
const CLICK_SLOP_PX = 5;
/** The URL is rewritten at most this often while the view or the clock moves. */
const URL_SYNC_MS = 400;

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/**
 * Camera direction after rotating the view so that the view-frame direction
 * `from` ends up at `to`.
 *
 * This is what makes dragging feel like grabbing the sky: the point under the
 * cursor stays under the cursor. The roll introduced by the rotation is
 * dropped by reading the direction back out as an azimuth and altitude, which
 * is the same thing Stellarium does.
 */
export function rotateView(
  horToView: Mat3,
  from: Vec3,
  to: Vec3,
): { azimuth: number; altitude: number } {
  const next = matMul(rotationBetween(from, to), horToView);
  const forward: Vec3 = [next[6], next[7], next[8]];
  return {
    azimuth: Math.atan2(forward[0], forward[1]) * RAD,
    altitude: Math.asin(clamp(forward[2], -1, 1)) * RAD,
  };
}

function showFatal(message: string): void {
  const loading = document.getElementById('loading');
  if (!loading) return;
  loading.hidden = false;
  loading.textContent = message;
}

async function main(): Promise<void> {
  const skyCanvas = document.getElementById('sky') as HTMLCanvasElement;
  const labelCanvas = document.getElementById('labels') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui') as HTMLElement;

  const manifest = await loadManifest();
  const [eop, namedStars, cultures] = await Promise.all([
    loadEarthOrientation(manifest.files.eop),
    loadNamedStars(manifest.files.names),
    loadSkyCultures(manifest.files.skycultures),
  ]);
  const renderer = await SkyRenderer.create(skyCanvas, { manifest, eop, namedStars, cultures });
  const labels = new LabelLayer(labelCanvas, namedStars, cultures);

  let state = stateFromUrl(window.location.search);
  let urlTimer = 0;

  const writeUrl = (): void => {
    window.history.replaceState(null, '', stateToUrl(state));
  };
  // A throttle, not a debounce: the clock re-arms this every frame, and a
  // debounce would then never fire while time is running.
  const scheduleUrlSync = (): void => {
    if (urlTimer !== 0) return;
    urlTimer = window.setTimeout(() => {
      urlTimer = 0;
      writeUrl();
    }, URL_SYNC_MS);
  };

  const ui = new Ui(uiRoot, state, manifest.sources, cultures, {
    onChange: (next) => {
      state = normalizeState(next);
      scheduleUrlSync();
    },
    onShare: () => {
      writeUrl();
      const url = window.location.href;
      if (navigator.clipboard) {
        void navigator.clipboard.writeText(url).then(
          () => ui.showToast('链接已复制到剪贴板'),
          () => ui.showToast(url),
        );
      } else {
        ui.showToast(url);
      }
    },
  });

  const setState = (next: AppState): void => {
    state = normalizeState(next);
    ui.sync(state);
    scheduleUrlSync();
  };

  // --- pointer: drag to pan, click to query ---------------------------------
  let drag: { id: number; x: number; y: number; moved: number; anchor: Vec3 } | null = null;

  const pixelOf = (event: { clientX: number; clientY: number }): [number, number] => {
    const rect = skyCanvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  };

  skyCanvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const [px, py] = pixelOf(event);
    const anchor = unprojectPixel(px, py, renderer.viewport);
    if (!anchor) return;
    skyCanvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0, anchor };
  });

  skyCanvas.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    drag.moved += Math.abs(event.clientX - drag.x) + Math.abs(event.clientY - drag.y);
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.moved < CLICK_SLOP_PX) return;
    const [px, py] = pixelOf(event);
    const target = unprojectPixel(px, py, renderer.viewport);
    if (!target) return;
    const rotated = rotateView(renderer.frame.horToView, drag.anchor, target);
    setState({ ...state, azimuth: rotated.azimuth, altitude: rotated.altitude });
  });

  const endDrag = (event: PointerEvent): void => {
    if (!drag || event.pointerId !== drag.id) return;
    const wasClick = drag.moved < CLICK_SLOP_PX;
    drag = null;
    if (skyCanvas.hasPointerCapture(event.pointerId))
      skyCanvas.releasePointerCapture(event.pointerId);
    if (wasClick) ui.showPicked(renderer.pick(event.clientX, event.clientY));
  };
  skyCanvas.addEventListener('pointerup', endDrag);
  skyCanvas.addEventListener('pointercancel', endDrag);

  // --- wheel: zoom about the cursor -----------------------------------------
  skyCanvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const [px, py] = pixelOf(event);
      const before = unprojectPixel(px, py, renderer.viewport);
      const fov = clamp(
        state.fov * Math.exp(clamp(event.deltaY, -400, 400) * 0.002),
        MIN_FOV_DEG,
        MAX_FOV_DEG,
      );
      if (fov === state.fov) return;
      const after = unprojectPixel(px, py, {
        width: renderer.viewport.width,
        height: renderer.viewport.height,
        fov: fov * DEG,
      });
      const rotated = before && after ? rotateView(renderer.frame.horToView, before, after) : null;
      setState({
        ...state,
        fov,
        azimuth: rotated ? rotated.azimuth : state.azimuth,
        altitude: rotated ? rotated.altitude : state.altitude,
      });
    },
    { passive: false },
  );

  // --- keyboard --------------------------------------------------------------
  window.addEventListener('keydown', (event) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement)
      return;
    const step = 5;
    switch (event.key) {
      case ' ':
        setState({ ...state, timeRate: state.timeRate === 0 ? 1 : 0 });
        break;
      case 'ArrowLeft':
        setState({ ...state, azimuth: state.azimuth - step });
        break;
      case 'ArrowRight':
        setState({ ...state, azimuth: state.azimuth + step });
        break;
      case 'ArrowUp':
        setState({ ...state, altitude: state.altitude + step });
        break;
      case 'ArrowDown':
        setState({ ...state, altitude: state.altitude - step });
        break;
      case '+':
      case '=':
        setState({ ...state, fov: state.fov / 1.25 });
        break;
      case '-':
      case '_':
        setState({ ...state, fov: state.fov * 1.25 });
        break;
      default:
        return;
    }
    event.preventDefault();
  });

  // --- frame loop ------------------------------------------------------------
  let last = performance.now();
  let fps = 60;
  const loop = (now: number): void => {
    const elapsed = Math.min(250, now - last);
    last = now;
    if (elapsed > 0) fps += (1000 / elapsed - fps) * 0.1;
    if (state.timeRate !== 0) {
      state = { ...state, jdUtc: state.jdUtc + (elapsed * state.timeRate) / DAY_MS };
      scheduleUrlSync();
    }
    const stats = renderer.render(state, state.jdUtc);
    labels.draw({
      viewport: renderer.viewport,
      frame: renderer.frame,
      bodies: renderer.bodies,
      state,
      skyFade: clamp(1.6 * Math.sqrt(renderer.skyContrast), 0.25, 1),
    });
    ui.setStats(stats, fps);
    ui.setClock(state.jdUtc, state.longitude);
    requestAnimationFrame(loop);
  };

  document.getElementById('loading')?.setAttribute('hidden', '');
  writeUrl();
  requestAnimationFrame(loop);
}

main().catch((error: unknown) => {
  console.error(error);
  const message = error instanceof Error ? error.message : String(error);
  showFatal(
    `无法载入星空数据：${message}\n` +
      '请先运行 python3 scripts/fetch.py 与 python3 scripts/prepare.py 生成 public/sky 与 public/hips。',
  );
});
