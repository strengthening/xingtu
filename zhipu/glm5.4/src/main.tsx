// 应用入口：全屏画布 + 侧栏控制面板（位置、时间、图层、大气、巡天图像）+ 状态栏 + 信息卡 + 来源许可面板。
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { render } from 'preact';
import '@/app.css';
import { Planetarium, type PlanetariumStatus } from './app/planetarium.ts';
import { LabelLayer } from './app/label-layer.ts';
import { LOCATION_PRESETS, formatLat, formatLon } from './app/presets.ts';
import {
  decodeState,
  encodeSearch,
  stretchFor,
  type LayerFlags,
  type SharedState,
} from './app/url-state.ts';
import { DATA_SOURCES, type DataSource } from './data/sources.ts';
import type { PickedStar } from './render/picking.ts';
import type { PickedBody } from './render/bodies.ts';
import { formatTyc } from './data/star-format.ts';

type Picked = PickedStar | PickedBody;

// ------------------------------------------------------------------ 状态

/** 可分享的设置（观测地、时间、视图只在分享时从 Planetarium 读取） */
const initial = decodeState(new URLSearchParams(location.search));
const settings = signal<SharedState>(initial);
const status = signal<PlanetariumStatus | null>(null);
const picked = signal<Picked | null>(null);
const clock = signal(Date.now() / 86400000 + 2440587.5);
const error = signal<string | null>(null);
const ready = signal(false);
const sidebarOpen = signal(window.innerWidth > 960);
const sourcesOpen = signal(false);
const toast = signal<string | null>(null);
/** 时间输入框的值（本地时间，YYYY-MM-DDTHH:mm） */
const timeInput = signal('');

const RATES: Array<[string, number]> = [
  ['⏸', 0],
  ['1×', 1 / 86400],
  ['1 分/秒', 60 / 86400],
  ['1 时/秒', 3600 / 86400],
  ['1 天/秒', 1],
];

/** 巡天图像服务（与 data/sources.ts 的 id 对应） */
const HIPS_SURVEYS = DATA_SOURCES.filter((s) => s.id.startsWith('hips-'));

function surveyUrl(id: string | null): string | null {
  return id ? (HIPS_SURVEYS.find((s) => s.id === id)?.url ?? null) : null;
}

function showToast(message: string): void {
  toast.value = message;
  window.setTimeout(() => {
    if (toast.value === message) toast.value = null;
  }, 2200);
}

// ------------------------------------------------------------------ 格式化

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 儒略日 → Date（毫秒取整，去掉浮点误差造成的 59.998 秒） */
function jdToDate(jdUtc: number): Date {
  return new Date(Math.round((jdUtc - 2440587.5) * 86400000));
}

function localString(jdUtc: number): string {
  const d = jdToDate(jdUtc);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 儒略日 → datetime-local 输入框的值（本地时间，分钟精度） */
function jdToLocalInput(jdUtc: number): string {
  const d = jdToDate(jdUtc);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function raString(raDeg: number): string {
  const h = raDeg / 15;
  const hh = Math.floor(h);
  const m = (h - hh) * 60;
  const mm = Math.floor(m);
  const ss = (m - mm) * 60;
  return `${pad(hh)}h ${pad(mm)}m ${pad(Math.floor(ss))}s`;
}

function decString(decDeg: number): string {
  const sign = decDeg < 0 ? '−' : '+';
  const a = Math.abs(decDeg);
  const d = Math.floor(a);
  const m = (a - d) * 60;
  return `${sign}${pad(d)}° ${pad(Math.floor(m))}′`;
}

/** 恒星标题：中文名 / IAU 专名 / 拜耳名 / 编号；副标题为拜耳名或 IAU 专名。 */
function starTitle(pick: PickedStar, p: Planetarium | null): { title: string; sub: string } {
  const id = pick.record.hip ? `HIP ${pick.record.hip}` : (formatTyc(pick.record.tyc) ?? '恒星');
  const n = pick.record.hip ? p?.starName(pick.record.hip) : null;
  if (!n) return { title: id, sub: '' };
  const parts = [n.iau, n.bayer].filter((x): x is string => !!x && x !== n.title);
  return { title: n.title, sub: parts.join(' · ') };
}

function fmt(n: number, digits = 0): string {
  return n.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function currentPreset(lat: number, lon: number): string | null {
  const hit = LOCATION_PRESETS.find(
    (p) => Math.abs(p.latDeg - lat) < 0.005 && Math.abs(p.lonDeg - lon) < 0.005,
  );
  return hit ? hit.id : null;
}

// ------------------------------------------------------------------ 应用

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const planetariumRef = useRef<Planetarium | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const s = settings.value;
    let p: Planetarium;
    try {
      p = new Planetarium(canvas, {
        observer: { ...s.observer },
        jdUtc: s.jdUtc ?? undefined,
        view: s.view ? { ...s.view } : { azDeg: 170, altDeg: 38, fovDeg: 70 },
        atmosphere: {
          extinction: s.extinction,
          skyGlowScale: s.skyGlow,
          pressureMbar: s.pressureMbar,
          temperatureC: s.temperatureC,
        },
        hipsUrl: surveyUrl(s.hipsSurvey),
      });
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      return;
    }
    planetariumRef.current = p;
    if (import.meta.env.DEV) (window as unknown as { __xingtu: Planetarium }).__xingtu = p;
    const labels = new LabelLayer(canvas.parentElement ?? document.body);
    p.onLabels = (l) => labels.update(l);
    p.atmosphereOn = s.atmosphere;
    p.timeRate = s.speed / 86400;
    applyLayers(p, s.layers);
    p.hipsGain = s.hipsGain;
    p.hipsFloor = s.hipsFloor;
    p.hipsGamma = s.hipsGamma;
    p.onStatus = (st) => {
      // 同一对象每帧原地更新，复制一份让 signals 察觉变化
      status.value = { ...st };
    };
    p.onPick = (s) => {
      picked.value = s;
    };
    p.onError = (m) => {
      error.value = m;
      window.setTimeout(() => {
        if (error.value === m) error.value = null;
      }, 6000);
    };
    const tick = window.setInterval(() => {
      // 时间流动时刷新时钟与时间输入框
      if (p.timeRate !== 0) {
        clock.value = p.jdUtc;
        timeInput.value = jdToLocalInput(p.jdUtc);
      }
    }, 200);
    p.init()
      .then(() => {
        ready.value = true;
        clock.value = p.jdUtc;
        timeInput.value = jdToLocalInput(p.jdUtc);
      })
      .catch((e: unknown) => {
        error.value = e instanceof Error ? e.message : String(e);
      });
    return () => {
      window.clearInterval(tick);
      p.dispose();
      labels.dispose();
      planetariumRef.current = null;
    };
  }, []);

  // ---- 位置
  const setLocation = (lat: number, lon: number, elevationM: number): void => {
    settings.value = { ...settings.value, observer: { latDeg: lat, lonDeg: lon, elevationM } };
    planetariumRef.current?.setObserver({ latDeg: lat, lonDeg: lon, elevationM });
  };

  // ---- 时间
  const setTime = (jd: number): void => {
    const p = planetariumRef.current;
    if (!p) return;
    p.setTime(jd);
    clock.value = jd;
    timeInput.value = jdToLocalInput(jd);
  };
  const setRate = (r: number): void => {
    const p = planetariumRef.current;
    if (!p) return;
    p.timeRate = r;
    settings.value = { ...settings.value, speed: r * 86400 };
    if (r !== 0) clock.value = p.jdUtc;
  };
  const now = (): void => {
    setTime(Date.now() / 86400000 + 2440587.5);
    settings.value = { ...settings.value, jdUtc: null };
  };
  const step = (days: number): void => {
    const p = planetariumRef.current;
    if (p) setTime(p.jdUtc + days);
  };

  // ---- 图层与大气
  const toggleLayer = (key: keyof LayerFlags): void => {
    const layers = { ...settings.value.layers, [key]: !settings.value.layers[key] };
    settings.value = { ...settings.value, layers };
    const p = planetariumRef.current;
    if (p) applyLayers(p, layers);
  };
  const setAtmosphere = (patch: Partial<SharedState>): void => {
    settings.value = { ...settings.value, ...patch };
    const p = planetariumRef.current;
    if (!p) return;
    const s = settings.value;
    p.setAtmosphere(
      {
        pressureMbar: s.pressureMbar,
        temperatureC: s.temperatureC,
        extinction: s.extinction,
        skyGlowScale: s.skyGlow,
      },
      s.atmosphere,
    );
  };

  // ---- 巡天图像
  const setSurvey = (id: string | null): void => {
    // 切换巡天时换成该巡天的默认拉伸（滑块仍可再调）
    const stretch = stretchFor(id);
    settings.value = {
      ...settings.value,
      ...stretch,
      hipsSurvey: id,
      layers: { ...settings.value.layers, hips: id !== null },
    };
    const p = planetariumRef.current;
    if (!p) return;
    p.hipsGain = stretch.hipsGain;
    p.hipsFloor = stretch.hipsFloor;
    p.hipsGamma = stretch.hipsGamma;
    p.setHips(surveyUrl(id));
    applyLayers(p, settings.value.layers);
  };
  const setStretch = (patch: Partial<SharedState>): void => {
    settings.value = { ...settings.value, ...patch };
    const p = planetariumRef.current;
    if (!p) return;
    p.hipsGain = settings.value.hipsGain;
    p.hipsFloor = settings.value.hipsFloor;
    p.hipsGamma = settings.value.hipsGamma;
  };

  // ---- 分享
  const share = async (): Promise<void> => {
    const p = planetariumRef.current;
    if (!p) return;
    const v = p.getView();
    const state: SharedState = {
      ...settings.value,
      observer: {
        latDeg: p.observer.latDeg,
        lonDeg: p.observer.lonDeg,
        elevationM: p.observer.elevationM,
      },
      jdUtc: p.jdUtc,
      view: { azDeg: v.azDeg, altDeg: v.altDeg, fovDeg: v.fovDeg },
      speed: Math.round(p.timeRate * 86400),
    };
    const url = `${location.origin}${location.pathname}${encodeSearch(state)}${location.hash}`;
    history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
      showToast('分享链接已复制到剪贴板');
    } catch {
      showToast('分享链接已写入地址栏，请自行复制');
    }
  };

  const s = settings.value;
  const st = status.value;
  const pick = picked.value;
  const jd = clock.value;
  const utc = jdToDate(jd);
  const presetId = currentPreset(s.observer.latDeg, s.observer.lonDeg);
  const hipsSource = s.hipsSurvey ? HIPS_SURVEYS.find((x) => x.id === s.hipsSurvey) : null;

  return (
    <div class="app">
      <canvas ref={canvasRef} class="sky" />

      <header class="hud hud-top">
        <button
          class="iconbtn"
          title={sidebarOpen.value ? '收起面板' : '展开面板'}
          onClick={() => (sidebarOpen.value = !sidebarOpen.value)}
        >
          ☰
        </button>
        <div class="brand">
          星图 <span class="brand-latin">xingtu</span>
        </div>
        <div class="readout">
          <span>
            {formatLat(s.observer.latDeg)} {formatLon(s.observer.lonDeg)}
            {s.observer.elevationM >= 1 ? ` · ${fmt(s.observer.elevationM)} m` : ''}
          </span>
          <span class="local">{localString(jd)}</span>
          <span class="utc">
            {utc.getUTCFullYear()}-{pad(utc.getUTCMonth() + 1)}-{pad(utc.getUTCDate())}{' '}
            {pad(utc.getUTCHours())}:{pad(utc.getUTCMinutes())}:{pad(utc.getUTCSeconds())} UTC
          </span>
        </div>
        <div class="topbtns">
          <button onClick={() => void share()} title="把当前视图、时间与设置编进链接">
            分享
          </button>
          <button onClick={() => (sourcesOpen.value = true)} title="数据来源与许可证">
            数据来源
          </button>
        </div>
      </header>

      {sidebarOpen.value && (
        <aside class="sidebar">
          <section class="section">
            <h3>位置</h3>
            <div class="presets">
              {LOCATION_PRESETS.map((pr) => (
                <button
                  key={pr.id}
                  class={presetId === pr.id ? 'on' : ''}
                  title={`${pr.region} · ${formatLat(pr.latDeg)} ${formatLon(pr.lonDeg)} · ${pr.elevationM} m`}
                  onClick={() => setLocation(pr.latDeg, pr.lonDeg, pr.elevationM)}
                >
                  <span class={`hemi ${pr.latDeg < 0 ? 's' : 'n'}`}>
                    {pr.latDeg < 0 ? 'S' : 'N'}
                  </span>
                  {pr.name}
                </button>
              ))}
            </div>
            <div class="row inputs">
              <label>
                纬度
                <input
                  type="number"
                  step="0.01"
                  min="-90"
                  max="90"
                  value={s.observer.latDeg}
                  onChange={(e) => {
                    const v = Number(e.currentTarget.value);
                    if (Number.isFinite(v))
                      setLocation(
                        Math.max(-90, Math.min(90, v)),
                        s.observer.lonDeg,
                        s.observer.elevationM,
                      );
                  }}
                />
              </label>
              <label>
                经度
                <input
                  type="number"
                  step="0.01"
                  min="-180"
                  max="180"
                  value={s.observer.lonDeg}
                  onChange={(e) => {
                    const v = Number(e.currentTarget.value);
                    if (Number.isFinite(v))
                      setLocation(
                        s.observer.latDeg,
                        Math.max(-180, Math.min(180, v)),
                        s.observer.elevationM,
                      );
                  }}
                />
              </label>
              <label>
                海拔 m
                <input
                  type="number"
                  step="10"
                  value={s.observer.elevationM}
                  onChange={(e) => {
                    const v = Number(e.currentTarget.value);
                    if (Number.isFinite(v)) setLocation(s.observer.latDeg, s.observer.lonDeg, v);
                  }}
                />
              </label>
            </div>
          </section>

          <section class="section">
            <h3>时间</h3>
            <div class="row">
              <input
                class="dt"
                aria-label="日期与时间（本地时间）"
                type="datetime-local"
                value={timeInput.value}
                onInput={(e) => {
                  const ms = new Date(e.currentTarget.value).getTime();
                  if (Number.isFinite(ms)) setTime(ms / 86400000 + 2440587.5);
                }}
              />
              <button onClick={now} title="回到当前时刻">
                现在
              </button>
            </div>
            <div class="chips">
              <button onClick={() => step(-1)} title="后退一天">
                −1 天
              </button>
              <button onClick={() => step(-1 / 24)} title="后退一小时">
                −1 时
              </button>
              <button onClick={() => step(1 / 24)} title="前进一小时">
                +1 时
              </button>
              <button onClick={() => step(1)} title="前进一天">
                +1 天
              </button>
            </div>
            <div class="row slider">
              <label>时间流速</label>
              <div class="chips">
                {RATES.map(([label, r]) => (
                  <button
                    class={s.speed === r * 86400 ? 'on' : ''}
                    onClick={() => setRate(r)}
                    key={label}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section class="section">
            <h3>图层</h3>
            <div class="chips wrap">
              {(
                [
                  ['constellations', '星座连线'],
                  ['chinese', '星官'],
                  ['labels', '星名'],
                  ['bodies', '日月行星'],
                  ['hips', '巡天图像'],
                  ['ground', '地面'],
                  ['cardinals', '方位标'],
                  ['equatorial', '赤道网格'],
                  ['azimuthal', '地平网格'],
                ] as Array<[keyof LayerFlags, string]>
              ).map(([key, label]) => (
                <button
                  class={s.layers[key] ? 'on' : ''}
                  onClick={() => toggleLayer(key)}
                  key={key}
                >
                  {label}
                </button>
              ))}
            </div>
          </section>

          <section class="section">
            <h3>
              大气
              <button
                class={`switch${s.atmosphere ? ' on' : ''}`}
                onClick={() => setAtmosphere({ atmosphere: !s.atmosphere })}
              >
                {s.atmosphere ? '开' : '关'}
              </button>
            </h3>
            <div class="row slider">
              <label>
                消光 <span class="val">{s.extinction.toFixed(2)} 等/大气质量</span>
              </label>
              <input
                type="range"
                min="0"
                max="0.6"
                step="0.01"
                aria-label="消光系数"
                value={s.extinction}
                onInput={(e) => setAtmosphere({ extinction: Number(e.currentTarget.value) })}
              />
            </div>
            <div class="row slider">
              <label>
                天光 <span class="val">×{s.skyGlow.toFixed(2)}</span>
              </label>
              <input
                type="range"
                min="0"
                max="3"
                step="0.05"
                aria-label="天光倍率"
                value={s.skyGlow}
                onInput={(e) => setAtmosphere({ skyGlow: Number(e.currentTarget.value) })}
              />
            </div>
            <div class="row slider">
              <label>
                气压 <span class="val">{fmt(s.pressureMbar)} 毫巴</span>
              </label>
              <input
                type="range"
                min="300"
                max="1100"
                step="5"
                aria-label="气压"
                value={s.pressureMbar}
                onInput={(e) => setAtmosphere({ pressureMbar: Number(e.currentTarget.value) })}
              />
            </div>
            <div class="row slider">
              <label>
                气温 <span class="val">{s.temperatureC} °C</span>
              </label>
              <input
                type="range"
                min="-40"
                max="45"
                step="1"
                aria-label="气温"
                value={s.temperatureC}
                onInput={(e) => setAtmosphere({ temperatureC: Number(e.currentTarget.value) })}
              />
            </div>
          </section>

          <section class="section">
            <h3>巡天图像</h3>
            <div class="row">
              <select
                aria-label="巡天图像服务"
                value={s.hipsSurvey ?? ''}
                onChange={(e) => setSurvey(e.currentTarget.value || null)}
              >
                <option value="">关闭</option>
                {HIPS_SURVEYS.map((src) => (
                  <option value={src.id} key={src.id}>
                    {src.title}
                  </option>
                ))}
              </select>
            </div>
            {hipsSource && st && st.hipsState === 'ready' && (
              <div class="hint">
                已显示 {fmt(st.hipsTiles)} 块
                {st.hipsLoading > 0 ? `，加载中 ${st.hipsLoading}` : ''}
              </div>
            )}
            {st && st.hipsState === 'error' && (
              <div class="hint error">巡天图像服务不可用（需要联网）</div>
            )}
            <div class="row slider">
              <label>
                亮度 <span class="val">×{fmt(s.hipsGain)}</span>
              </label>
              <input
                type="range"
                min="1"
                max="200"
                step="1"
                aria-label="巡天图像亮度"
                value={s.hipsGain}
                onInput={(e) => setStretch({ hipsGain: Number(e.currentTarget.value) })}
              />
            </div>
            <div class="row slider">
              <label>
                底噪 <span class="val">{s.hipsFloor.toFixed(2)}</span>
              </label>
              <input
                type="range"
                min="0"
                max="0.5"
                step="0.01"
                aria-label="巡天图像底噪"
                value={s.hipsFloor}
                onInput={(e) => setStretch({ hipsFloor: Number(e.currentTarget.value) })}
              />
            </div>
            <div class="row slider">
              <label>
                伽马 <span class="val">{s.hipsGamma.toFixed(2)}</span>
              </label>
              <input
                type="range"
                min="0.3"
                max="1.6"
                step="0.01"
                aria-label="巡天图像伽马"
                value={s.hipsGamma}
                onInput={(e) => setStretch({ hipsGamma: Number(e.currentTarget.value) })}
              />
            </div>
            {hipsSource && <div class="hint">{hipsSource.purpose}</div>}
            {hipsSource && (
              <div class="credit small">
                {hipsSource.title} · {hipsSource.copyright}
              </div>
            )}
          </section>
        </aside>
      )}

      <div class="hud hud-bottom">
        {st ? (
          <>
            <span>
              方位 {fmt(viewAz(planetariumRef.current), 1)}° · 高度{' '}
              {fmt(viewAlt(planetariumRef.current), 1)}°
            </span>
            <span>视场 {fmt(st.fovDeg, st.fovDeg < 10 ? 2 : 1)}°</span>
            <span>星等 ≤ {fmt(st.magLimit, 1)}</span>
            <span>恒星 {fmt(st.stars)}</span>
            <span>{st.loading > 0 ? `星表块加载中 ${st.loading}` : '已就绪'}</span>
            <span>{st.exact ? '双精度精确路径' : 'GPU 路径'}</span>
            {st.hipsState === 'ready' && (
              <span>
                巡天 {fmt(st.hipsTiles)} 块
                {st.hipsLoading > 0 ? `（加载中 ${st.hipsLoading}）` : ''}
              </span>
            )}
            {!st.hdr && <span>（无 HDR）</span>}
          </>
        ) : (
          <span>{ready.value ? '渲染中' : '正在加载星表与历表…'}</span>
        )}
        {error.value && <span class="error">{error.value}</span>}
      </div>

      <nav class="hud timebar">
        {RATES.map(([label, r]) => (
          <button class={s.speed === r * 86400 ? 'on' : ''} onClick={() => setRate(r)} key={label}>
            {label}
          </button>
        ))}
        <button onClick={now}>现在</button>
      </nav>

      {pick && (
        <InfoCard pick={pick} p={planetariumRef.current} onClose={() => (picked.value = null)} />
      )}

      <footer class="hud credit">
        <button class="link" onClick={() => (sourcesOpen.value = true)}>
          数据来源与许可证
        </button>
        ：星表 Tycho-2 · Hipparcos-2 · BSC-5（CDS） · 星座连线 Stellarium Sky Cultures（CC BY-SA
        4.0） · 巡天图像 {hipsSource ? hipsSource.copyright : '关闭'}
      </footer>

      {sourcesOpen.value && <SourcesDialog onClose={() => (sourcesOpen.value = false)} />}
      {toast.value && <div class="toast">{toast.value}</div>}
    </div>
  );
}

function viewAz(p: Planetarium | null): number {
  return p ? p.getView().azDeg : 0;
}
function viewAlt(p: Planetarium | null): number {
  return p ? p.getView().altDeg : 0;
}

function applyLayers(p: Planetarium, l: LayerFlags): void {
  p.showGround = l.ground;
  p.showConstellations = l.constellations;
  p.showChinese = l.chinese;
  p.showEquatorialGrid = l.equatorial;
  p.showAzimuthalGrid = l.azimuthal;
  p.showLabels = l.labels;
  p.showCardinals = l.cardinals;
  p.showBodies = l.bodies;
  p.showHips = l.hips;
}

function InfoCard({
  pick,
  p,
  onClose,
}: {
  pick: Picked;
  p: Planetarium | null;
  onClose: () => void;
}) {
  const title = pick.kind === 'star' ? starTitle(pick, p) : null;
  return (
    <aside class="card">
      {pick.kind === 'body' ? (
        <>
          <h2>
            {pick.nameZh} <small>{pick.nameEn}</small>
          </h2>
          <dl>
            <dt>视星等</dt>
            <dd>{fmt(pick.magnitude, 2)}</dd>
            <dt>角直径</dt>
            <dd>{fmt(pick.angularRadiusDeg * 60, pick.angularRadiusDeg * 60 < 1 ? 2 : 1)}′</dd>
            {pick.id !== 'sun' && (
              <>
                <dt>照亮比例</dt>
                <dd>{fmt(pick.illuminatedFraction * 100, 1)}%</dd>
                <dt>距离</dt>
                <dd>
                  {pick.id === 'moon'
                    ? `${fmt(pick.distAu * 149597870.7, 0)} km`
                    : `${fmt(pick.distAu, 3)} AU`}
                </dd>
              </>
            )}
            <dt>赤经</dt>
            <dd>{raString(pick.raDeg)}</dd>
            <dt>赤纬</dt>
            <dd>{decString(pick.decDeg)}</dd>
            <dt>方位</dt>
            <dd>{fmt(pick.azDeg, 2)}°</dd>
            <dt>高度</dt>
            <dd>{fmt(pick.altDeg, 2)}°</dd>
          </dl>
        </>
      ) : (
        <>
          <h2>
            {title!.title} {title!.sub && <small>{title!.sub}</small>}
          </h2>
          <dl>
            <dt>星等</dt>
            <dd>{fmt(pick.record.mag, 2)}</dd>
            <dt>B−V</dt>
            <dd>{fmt(pick.record.bv, 2)}</dd>
            <dt>赤经</dt>
            <dd>{raString(pick.record.ra)}</dd>
            <dt>赤纬</dt>
            <dd>{decString(pick.record.dec)}</dd>
            <dt>方位</dt>
            <dd>{fmt((pick.az * 180) / Math.PI, 2)}°</dd>
            <dt>高度</dt>
            <dd>{fmt((pick.alt * 180) / Math.PI, 2)}°</dd>
            <dt>自行</dt>
            <dd>
              {fmt(pick.record.pmRa, 0)} / {fmt(pick.record.pmDec, 0)} mas/年
            </dd>
            {pick.record.plx > 0 && (
              <>
                <dt>视差</dt>
                <dd>{fmt(pick.record.plx, 1)} mas</dd>
              </>
            )}
          </dl>
        </>
      )}
      <button class="close" onClick={onClose}>
        关闭
      </button>
    </aside>
  );
}

function SourcesDialog({ onClose }: { onClose: () => void }) {
  return (
    <div
      class="dialog-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="dialog" role="dialog" aria-label="数据来源与许可证">
        <h2>
          数据来源与许可证
          <button class="iconbtn" onClick={onClose} title="关闭">
            ✕
          </button>
        </h2>
        <p class="lead">
          星图表、星座连线、天空文化数据与巡天图像全部来自下列公开来源；代码以 MIT 许可证发布（见
          LICENSE）。各条目的许可条款均按原始发布页面核对，点击条目可打开出处。
        </p>
        <ul class="sources">
          {DATA_SOURCES.map((src) => (
            <SourceItem src={src} key={src.id} />
          ))}
        </ul>
      </div>
    </div>
  );
}

function SourceItem({ src }: { src: DataSource }) {
  return (
    <li>
      <div class="source-head">
        <a href={src.url} target="_blank" rel="noopener noreferrer">
          {src.title}
        </a>
        <span class="provider">{src.provider}</span>
      </div>
      <div class="purpose">{src.purpose}</div>
      <div class="license">
        <strong>许可：</strong>
        {src.licenseUrl ? (
          <a href={src.licenseUrl} target="_blank" rel="noopener noreferrer">
            {src.license}
          </a>
        ) : (
          src.license
        )}
      </div>
      <div class="copyright">
        <strong>版权：</strong>
        {src.copyright}
      </div>
      <details>
        <summary>引用</summary>
        <p>{src.citation}</p>
      </details>
    </li>
  );
}

render(<App />, document.getElementById('app')!);
