/**
 * The control panel, the object card, the status read-out and the licence
 * dialog.
 *
 * This module only reads and writes `AppState`; it never touches the renderer
 * or the astronomy layer, which keeps the UI a thin shell around them.
 */

import type { DataSource } from '../data/manifest';
import type { SkyCulture } from '../data/skycultures';
import type { Picked, RenderStats } from '../render/skyRenderer';
import { SITES, type AppState } from '../state';
import { BODY_LABELS } from './labels';

/** Light years per parsec. */
const LY_PER_PC = 3.261563778;

const TIME_RATES: readonly { readonly value: number; readonly label: string }[] = [
  { value: 0, label: '暂停' },
  { value: 1, label: '1×' },
  { value: 10, label: '10×' },
  { value: 60, label: '1分/秒' },
  { value: 600, label: '10分/秒' },
  { value: 3600, label: '1时/秒' },
  { value: 86400, label: '1天/秒' },
];

const FOV_PRESETS: readonly { readonly degrees: number; readonly label: string }[] = [
  { degrees: 180, label: '全天' },
  { degrees: 90, label: '90°' },
  { degrees: 30, label: '30°' },
  { degrees: 10, label: '10°' },
  { degrees: 1, label: '1°' },
  { degrees: 0.1, label: '0.1°' },
];

const TOGGLES: readonly { readonly field: keyof AppState; readonly label: string }[] = [
  { field: 'stars', label: '恒星' },
  { field: 'milkyWay', label: '银河背景' },
  { field: 'planets', label: '日月行星' },
  { field: 'labels', label: '名称标签' },
  { field: 'ground', label: '地面' },
  { field: 'equatorialGrid', label: '赤道网格' },
  { field: 'horizontalGrid', label: '地平网格' },
];

export interface UiCallbacks {
  onChange(state: AppState): void;
  onShare(): void;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function control<K extends 'input' | 'select'>(
  tag: K,
  type: string,
  value: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (node instanceof HTMLInputElement) node.type = type;
  node.value = value;
  return node;
}

function option(value: string, label: string): HTMLOptionElement {
  const node = document.createElement('option');
  node.value = value;
  node.textContent = label;
  return node;
}

function pad(value: number, width: number): string {
  return value.toFixed(0).padStart(width, '0');
}

/** Right ascension in hours, minutes and seconds from degrees. */
export function formatRa(degrees: number): string {
  const hours = (((degrees % 360) + 360) % 360) / 15;
  const h1 = Math.floor(hours);
  const minutes = (hours - h1) * 60;
  const m1 = Math.floor(minutes);
  const seconds = (minutes - m1) * 60;
  return `${pad(h1, 2)}h ${pad(m1, 2)}m ${seconds.toFixed(1).padStart(4, '0')}s`;
}

/** Declination in degrees, arcminutes and arcseconds. */
export function formatDec(degrees: number): string {
  const sign = degrees < 0 ? '−' : '+';
  const abs = Math.abs(degrees);
  const d1 = Math.floor(abs);
  const minutes = (abs - d1) * 60;
  const m1 = Math.floor(minutes);
  const seconds = (minutes - m1) * 60;
  return `${sign}${pad(d1, 2)}° ${pad(m1, 2)}′ ${seconds.toFixed(0).padStart(2, '0')}″`;
}

function formatAzimuth(degrees: number): string {
  return `${(((degrees % 360) + 360) % 360).toFixed(2)}°`;
}

/**
 * The observer's local mean time as an `<input type="datetime-local">` value.
 *
 * The app keeps UTC internally; the site offset is its longitude, so the clock
 * reads the same as a wall clock at the site without needing a time zone
 * database. The share link still carries the exact UTC instant.
 */
function toLocalInput(jdUtc: number, longitude: number): string {
  const shifted = (jdUtc - 2440587.5) * 86400000 + (longitude / 15) * 3600000;
  return new Date(shifted).toISOString().slice(0, 16);
}

function fromLocalInput(value: string, longitude: number): number | null {
  const parsed = Date.parse(`${value}:00Z`);
  if (!Number.isFinite(parsed)) return null;
  return (parsed - (longitude / 15) * 3600000) / 86400000 + 2440587.5;
}

export class Ui {
  private readonly panel: HTMLElement;
  private readonly site: HTMLSelectElement;
  private readonly latitude: HTMLInputElement;
  private readonly longitude: HTMLInputElement;
  private readonly time: HTMLInputElement;
  private readonly fov: HTMLInputElement;
  private readonly fovValue: HTMLElement;
  private readonly culture: HTMLSelectElement;
  private readonly atmosphere: HTMLInputElement;
  private readonly lightPollution: HTMLInputElement;
  private readonly toggles = new Map<string, HTMLInputElement>();
  private readonly rateButtons = new Map<number, HTMLButtonElement>();
  private readonly card: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly toast: HTMLElement;
  private state: AppState;
  private toastTimer = 0;

  constructor(
    root: HTMLElement,
    initial: AppState,
    private readonly sources: readonly DataSource[],
    cultures: readonly SkyCulture[],
    private readonly callbacks: UiCallbacks,
  ) {
    this.state = initial;

    this.panel = h('aside', 'panel');
    const head = h('header', 'panel-head');
    head.append(
      h('h1', '', '星图 xingtu'),
      h('p', 'panel-sub', '立体投影 · 百万星表 · 亚角秒天体测量'),
    );
    const collapse = h('button', 'panel-toggle', '‹');
    collapse.type = 'button';
    collapse.title = '收起 / 展开面板';
    collapse.addEventListener('click', () => {
      const collapsed = this.panel.classList.toggle('collapsed');
      collapse.textContent = collapsed ? '›' : '‹';
    });
    head.append(collapse);
    this.panel.append(head);
    // Everything between the title and the footer scrolls, so the share and
    // licence buttons stay reachable on a short window.
    const body = h('div', 'panel-body');

    // Observer
    const observer = h('section', 'panel-section');
    observer.append(h('h2', '', '观测者'));
    const siteRow = h('label', 'field');
    this.site = control('select', '', '') as HTMLSelectElement;
    for (const site of SITES) this.site.append(option(site.id, site.name));
    this.site.append(option('', '自定义经纬度'));
    siteRow.append(h('span', 'field-label', '地点'), this.site);
    observer.append(siteRow);

    const coordinates = h('div', 'field-row');
    const latRow = h('label', 'field');
    this.latitude = control('input', 'number', '') as HTMLInputElement;
    this.latitude.step = '0.01';
    this.latitude.min = '-90';
    this.latitude.max = '90';
    latRow.append(h('span', 'field-label', '纬度 °N'), this.latitude);
    const lonRow = h('label', 'field');
    this.longitude = control('input', 'number', '') as HTMLInputElement;
    this.longitude.step = '0.01';
    this.longitude.min = '-180';
    this.longitude.max = '180';
    lonRow.append(h('span', 'field-label', '经度 °E'), this.longitude);
    coordinates.append(latRow, lonRow);
    observer.append(coordinates);

    const timeRow = h('label', 'field');
    this.time = control('input', 'datetime-local', '') as HTMLInputElement;
    timeRow.append(h('span', 'field-label', '当地时间'), this.time);
    observer.append(timeRow);

    const rates = h('div', 'chips');
    for (const rate of TIME_RATES) {
      const button = h('button', 'chip', rate.label);
      button.type = 'button';
      button.addEventListener('click', () => this.commit({ timeRate: rate.value }));
      this.rateButtons.set(rate.value, button);
      rates.append(button);
    }
    observer.append(rates);
    body.append(observer);

    // View
    const view = h('section', 'panel-section');
    view.append(h('h2', '', '视图'));
    const fovRow = h('label', 'field');
    this.fov = control('input', 'range', '') as HTMLInputElement;
    this.fov.min = '-1.7';
    this.fov.max = '2.2553';
    this.fov.step = '0.01';
    this.fovValue = h('span', 'field-value', '');
    fovRow.append(h('span', 'field-label', '视场'), this.fov, this.fovValue);
    view.append(fovRow);
    const presets = h('div', 'chips');
    for (const preset of FOV_PRESETS) {
      const button = h('button', 'chip', preset.label);
      button.type = 'button';
      button.addEventListener('click', () => this.commit({ fov: preset.degrees }));
      presets.append(button);
    }
    view.append(presets);
    body.append(view);

    // Display
    const display = h('section', 'panel-section');
    display.append(h('h2', '', '显示'));
    const toggleGrid = h('div', 'toggle-grid');
    for (const toggle of TOGGLES) {
      const row = h('label', 'toggle');
      const box = control('input', 'checkbox', '') as HTMLInputElement;
      box.addEventListener('change', () =>
        this.commit({ [toggle.field]: box.checked } as Partial<AppState>),
      );
      this.toggles.set(toggle.field, box);
      row.append(box, h('span', '', toggle.label));
      toggleGrid.append(row);
    }
    display.append(toggleGrid);
    const cultureRow = h('label', 'field');
    this.culture = control('select', '', '') as HTMLSelectElement;
    for (const culture of cultures) this.culture.append(option(culture.id, culture.label));
    this.culture.append(option('', '不显示星官连线'));
    cultureRow.append(h('span', 'field-label', '星座'), this.culture);
    display.append(cultureRow);
    body.append(display);

    // Atmosphere
    const atmosphere = h('section', 'panel-section');
    atmosphere.append(h('h2', '', '大气'));
    const airRow = h('label', 'field');
    this.atmosphere = control('input', 'range', '') as HTMLInputElement;
    this.atmosphere.min = '0';
    this.atmosphere.max = '1';
    this.atmosphere.step = '0.01';
    airRow.append(
      h('span', 'field-label', '大气'),
      this.atmosphere,
      h('span', 'field-note', '0 为无大气'),
    );
    const pollutionRow = h('label', 'field');
    this.lightPollution = control('input', 'range', '') as HTMLInputElement;
    this.lightPollution.min = '0';
    this.lightPollution.max = '1';
    this.lightPollution.step = '0.01';
    pollutionRow.append(
      h('span', 'field-label', '光污染'),
      this.lightPollution,
      h('span', 'field-note', '0 为暗夜'),
    );
    atmosphere.append(airRow, pollutionRow);
    body.append(atmosphere);

    const footer = h('footer', 'panel-foot');
    const share = h('button', 'button primary', '分享当前视图');
    share.type = 'button';
    share.addEventListener('click', () => this.callbacks.onShare());
    const licences = h('button', 'button', '数据来源与许可证');
    licences.type = 'button';
    licences.addEventListener('click', () => this.showLicences());
    footer.append(share, licences);
    this.panel.append(body, footer);

    this.card = h('div', 'card');
    this.card.hidden = true;
    this.stats = h('div', 'stats');
    this.toast = h('div', 'toast');
    this.toast.hidden = true;

    root.append(this.panel, this.card, this.stats, this.toast);

    this.site.addEventListener('change', () => {
      const site = SITES.find((entry) => entry.id === this.site.value);
      if (site) {
        this.commit({
          siteId: site.id,
          latitude: site.latitude,
          longitude: site.longitude,
          height: site.height,
        });
      }
    });
    const onCoordinate = (): void => {
      const latitude = Number(this.latitude.value);
      const longitude = Number(this.longitude.value);
      if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
        this.commit({ siteId: null, latitude, longitude });
      }
    };
    this.latitude.addEventListener('change', onCoordinate);
    this.longitude.addEventListener('change', onCoordinate);
    this.time.addEventListener('change', () => {
      const jdUtc = fromLocalInput(this.time.value, this.state.longitude);
      if (jdUtc !== null) this.commit({ jdUtc });
    });
    this.fov.addEventListener('input', () => this.commit({ fov: 10 ** Number(this.fov.value) }));
    this.culture.addEventListener('change', () =>
      this.commit({ culture: this.culture.value === '' ? null : this.culture.value }),
    );
    this.atmosphere.addEventListener('input', () =>
      this.commit({ atmosphere: Number(this.atmosphere.value) }),
    );
    this.lightPollution.addEventListener('input', () =>
      this.commit({ lightPollution: Number(this.lightPollution.value) }),
    );

    this.sync(initial);
  }

  private commit(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    this.sync(this.state);
    this.callbacks.onChange(this.state);
  }

  /** Reflect a state in every control. */
  sync(state: AppState): void {
    this.state = state;
    this.site.value = state.siteId ?? '';
    if (document.activeElement !== this.latitude) this.latitude.value = state.latitude.toFixed(2);
    if (document.activeElement !== this.longitude)
      this.longitude.value = state.longitude.toFixed(2);
    this.fov.value = Math.log10(state.fov).toFixed(2);
    this.fovValue.textContent = formatFov(state.fov);
    this.culture.value = state.culture ?? '';
    this.atmosphere.value = state.atmosphere.toFixed(2);
    this.lightPollution.value = state.lightPollution.toFixed(2);
    for (const [field, box] of this.toggles) {
      box.checked = Boolean(state[field as keyof AppState]);
    }
    for (const [value, button] of this.rateButtons) {
      button.classList.toggle('active', value === state.timeRate);
    }
  }

  /** Update the clock; skipped while the user is editing it. */
  setClock(jdUtc: number, longitude: number): void {
    if (document.activeElement === this.time) return;
    const value = toLocalInput(jdUtc, longitude);
    if (value !== this.time.value) this.time.value = value;
  }

  setStats(stats: RenderStats, fps: number): void {
    this.stats.textContent =
      `视场 ${formatFov(stats.fovDegrees)} · 极限星等 ${stats.limitMagnitude.toFixed(1)} · ` +
      `星点 ${stats.starsDrawn.toLocaleString()} · 已载入 ${stats.starsResident.toLocaleString()} · ` +
      `巡天瓦片 ${stats.surveyTiles} · 天光 ${stats.zenithBrightness.toFixed(1)} mag/arcsec² · ` +
      `${fps.toFixed(0)} fps`;
  }

  showPicked(picked: Picked | null): void {
    const card = this.card;
    card.replaceChildren();
    if (!picked) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const close = h('button', 'card-close', '×');
    close.type = 'button';
    close.title = '关闭';
    close.addEventListener('click', () => this.showPicked(null));
    card.append(close);

    const list = h('dl', 'card-list');
    const row = (label: string, value: string): void => {
      list.append(h('dt', '', label), h('dd', '', value));
    };

    if (picked.kind === 'body') {
      const title = BODY_LABELS[picked.id] ?? picked.name;
      card.append(h('h3', 'card-title', title), h('p', 'card-sub', picked.name));
      row('视星等', picked.magnitude.toFixed(2));
      row('照亮比例', `${(picked.phase * 100).toFixed(1)}%`);
      row('地心距离', `${picked.distance.toFixed(4)} AU`);
      row('视赤经 / 赤纬', `${formatRa(picked.ra)} / ${formatDec(picked.dec)}`);
      row(
        '地平坐标',
        `方位 ${formatAzimuth(picked.azimuth)} · 高度 ${picked.altitude.toFixed(2)}°`,
      );
    } else {
      const title =
        picked.name ?? picked.designation ?? (picked.hip > 0 ? `HIP ${picked.hip}` : '恒星');
      const subtitle = picked.name && picked.designation ? picked.designation : null;
      card.append(h('h3', 'card-title', title));
      if (subtitle) card.append(h('p', 'card-sub', subtitle));
      row('视星等', picked.magnitude.toFixed(2));
      row('色指数 B−V', picked.bv.toFixed(2));
      if (picked.spectralType) row('光谱型', picked.spectralType);
      row('赤经 / 赤纬 (J2000)', `${formatRa(picked.ra)} / ${formatDec(picked.dec)}`);
      row(
        '地平坐标',
        `方位 ${formatAzimuth(picked.azimuth)} · 高度 ${picked.altitude.toFixed(2)}°`,
      );
      if (picked.parallax > 0) {
        const parsecs = 1000 / picked.parallax;
        row(
          '距离',
          `${(parsecs * LY_PER_PC).toFixed(1)} 光年（视差 ${picked.parallax.toFixed(2)} mas）`,
        );
      }
      row('自行', `μα·cosδ ${picked.pmRa.toFixed(2)} · μδ ${picked.pmDec.toFixed(2)} mas/yr`);
      const ids = [
        picked.hip > 0 ? `HIP ${picked.hip}` : null,
        picked.hd ? `HD ${picked.hd}` : null,
        picked.tyc,
      ].filter((entry): entry is string => entry !== null);
      row('星表编号', ids.join(' · ') || '—');
    }
    card.append(list);
  }

  showToast(message: string): void {
    this.toast.textContent = message;
    this.toast.hidden = false;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toast.hidden = true;
    }, 2600);
  }

  private showLicences(): void {
    const existing = document.querySelector('dialog.licences');
    if (existing) {
      (existing as HTMLDialogElement).showModal();
      return;
    }
    const dialog = document.createElement('dialog');
    dialog.className = 'licences';
    dialog.append(h('h2', '', '数据来源与许可证'));
    dialog.append(
      h(
        'p',
        'licences-note',
        '本项目代码以 MIT 许可证发布；下列数据各自适用其原始许可证，详见 README。',
      ),
    );
    const list = h('ul', 'licences-list');
    for (const source of this.sources) {
      const item = h('li');
      item.append(h('strong', '', source.name), h('span', 'licences-use', source.use));
      const link = h('a', '', source.url);
      link.href = source.url;
      link.target = '_blank';
      link.rel = 'noreferrer';
      item.append(link, h('span', 'licences-licence', `许可证：${source.license}`));
      list.append(item);
    }
    dialog.append(list);
    const close = h('button', 'button', '关闭');
    close.type = 'button';
    close.addEventListener('click', () => dialog.close());
    dialog.append(close);
    document.body.append(dialog);
    dialog.showModal();
  }
}

/** Field of view as a human-readable angle. */
export function formatFov(degrees: number): string {
  if (degrees >= 1) return `${degrees.toFixed(degrees >= 10 ? 0 : 1)}°`;
  if (degrees >= 1 / 60) return `${(degrees * 60).toFixed(1)}′`;
  return `${(degrees * 3600).toFixed(1)}″`;
}
