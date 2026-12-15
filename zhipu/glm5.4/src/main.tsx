// 应用入口：全屏画布 + 轻量 HUD + 标签层。完整的控制面板在后续阶段加入；这里先把渲染管线跑起来。
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { render } from 'preact';
import '@/app.css';
import { Planetarium, type PlanetariumStatus } from './app/planetarium.ts';
import { LabelLayer } from './app/label-layer.ts';
import type { PickedStar } from './render/picking.ts';
import { jdToCalendar } from './astro/time.ts';
import { formatTyc } from './data/star-format.ts';

const status = signal<PlanetariumStatus | null>(null);
const picked = signal<PickedStar | null>(null);
const clock = signal(Date.now() / 86400000 + 2440587.5);
const error = signal<string | null>(null);
const ready = signal(false);
const rate = signal(0);

/** 显示开关（键为 Planetarium 上的字段名）。 */
const TOGGLES = [
  ['atmosphereOn', '大气'],
  ['showGround', '地面'],
  ['showConstellations', '星座'],
  ['showChinese', '星官'],
  ['showEquatorialGrid', '赤道网格'],
  ['showAzimuthalGrid', '地平网格'],
  ['showLabels', '星名'],
] as const;
type ToggleKey = (typeof TOGGLES)[number][0];
const toggles = signal<Record<ToggleKey, boolean>>({
  atmosphereOn: true,
  showGround: true,
  showConstellations: true,
  showChinese: false,
  showEquatorialGrid: false,
  showAzimuthalGrid: false,
  showLabels: true,
});

const RATES: Array<[string, number]> = [
  ['⏸', 0],
  ['1×', 1 / 86400],
  ['1 分/秒', 60 / 86400],
  ['1 时/秒', 3600 / 86400],
  ['1 天/秒', 1],
];

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function localString(jdUtc: number): string {
  const d = new Date((jdUtc - 2440587.5) * 86400000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function fmt(n: number, digits = 0): string {
  return n.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const planetariumRef = useRef<Planetarium | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let p: Planetarium;
    try {
      p = new Planetarium(canvas, { view: { azDeg: 170, altDeg: 38, fovDeg: 70 } });
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      return;
    }
    planetariumRef.current = p;
    if (import.meta.env.DEV) (window as unknown as { __xingtu: Planetarium }).__xingtu = p;
    const labels = new LabelLayer(canvas.parentElement ?? document.body);
    p.onLabels = (l) => labels.update(l);
    for (const [key] of TOGGLES) p[key] = toggles.value[key];
    p.onStatus = (s) => {
      // 同一对象每帧原地更新，复制一份让 signals 察觉变化
      status.value = { ...s };
    };
    p.onPick = (s) => {
      picked.value = s;
    };
    p.onError = (m) => {
      error.value = m;
    };
    const tick = window.setInterval(() => {
      if (p.timeRate !== 0) clock.value = p.jdUtc;
    }, 200);
    p.init()
      .then(() => {
        ready.value = true;
        clock.value = p.jdUtc;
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

  const toggle = (key: ToggleKey): void => {
    const next = !toggles.value[key];
    toggles.value = { ...toggles.value, [key]: next };
    const p = planetariumRef.current;
    if (p) p[key] = next;
  };

  const setRate = (r: number): void => {
    rate.value = r;
    const p = planetariumRef.current;
    if (!p) return;
    p.timeRate = r;
    if (r !== 0) clock.value = p.jdUtc;
  };
  const now = (): void => {
    const p = planetariumRef.current;
    if (!p) return;
    p.setTime(Date.now() / 86400000 + 2440587.5);
    clock.value = p.jdUtc;
  };

  const s = status.value;
  const pick = picked.value;
  const jd = clock.value;
  const [y, mo, d, h, mi, sec] = jdToCalendar(jd);

  return (
    <div class="app">
      <canvas ref={canvasRef} class="sky" />
      <header class="hud hud-top">
        <div class="brand">
          星图 <span class="brand-latin">xingtu</span>
        </div>
        <div class="readout">
          <span>上海 31.23°N 121.47°E</span>
          <span class="local">{localString(jd)}</span>
          <span class="utc">
            {y}-{pad(mo)}-{pad(d)} {pad(h)}:{pad(mi)}:{pad(Math.floor(sec))} UTC
          </span>
        </div>
      </header>

      <div class="hud hud-bottom">
        {s ? (
          <>
            <span>视场 {fmt(s.fovDeg, s.fovDeg < 10 ? 2 : 1)}°</span>
            <span>星等 ≤ {fmt(s.magLimit, 1)}</span>
            <span>恒星 {fmt(s.stars)}</span>
            <span>块 {fmt(s.tiles)}</span>
            <span>{s.loading > 0 ? `加载中 ${s.loading}` : '已就绪'}</span>
            <span>{s.exact ? '双精度精确路径' : 'GPU 路径'}</span>
            {!s.hdr && <span>（无 HDR）</span>}
          </>
        ) : (
          <span>{ready.value ? '渲染中' : '正在加载星表…'}</span>
        )}
        {error.value && <span class="error">{error.value}</span>}
      </div>

      <nav class="hud layers">
        {TOGGLES.map(([key, label]) => (
          <button class={toggles.value[key] ? 'on' : ''} onClick={() => toggle(key)} key={key}>
            {label}
          </button>
        ))}
      </nav>

      <div class="hud timebar">
        {RATES.map(([label, r]) => (
          <button class={rate.value === r ? 'on' : ''} onClick={() => setRate(r)} key={label}>
            {label}
          </button>
        ))}
        <button onClick={now}>现在</button>
      </div>

      {pick && (
        <aside class="card">
          <h2>
            {pick.record.hip ? `HIP ${pick.record.hip}` : (formatTyc(pick.record.tyc) ?? '恒星')}
          </h2>
          <dl>
            <dt>星等</dt>
            <dd>{fmt(pick.record.mag, 2)}</dd>
            <dt>B−V</dt>
            <dd>{fmt(pick.record.bv, 2)}</dd>
            <dt>赤经</dt>
            <dd>{fmt(pick.record.ra, 5)}°</dd>
            <dt>赤纬</dt>
            <dd>{fmt(pick.record.dec, 5)}°</dd>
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
          <button class="close" onClick={() => (picked.value = null)}>
            关闭
          </button>
        </aside>
      )}

      <footer class="hud credit">星表数据：Tycho-2 · Hipparcos-2 · BSC-5（CDS VizieR）</footer>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
