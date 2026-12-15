// 应用入口：全屏画布 + 轻量 HUD。完整的控制面板在后续阶段加入；这里先把渲染管线跑起来。
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { render } from 'preact';
import '@/app.css';
import { Planetarium, type PlanetariumStatus } from './app/planetarium.ts';
import type { PickedStar } from './render/picking.ts';
import { jdToCalendar } from './astro/time.ts';
import { formatTyc } from './data/star-format.ts';

const status = signal<PlanetariumStatus | null>(null);
const picked = signal<PickedStar | null>(null);
const clock = signal(Date.now() / 86400000 + 2440587.5);
const error = signal<string | null>(null);
const ready = signal(false);
const rate = signal(0);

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
    p.onStatus = (s) => {
      status.value = s;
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
      planetariumRef.current = null;
    };
  }, []);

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
