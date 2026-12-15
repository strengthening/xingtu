import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYERS,
  DEFAULT_SHARED_STATE,
  decodeLayers,
  decodeState,
  encodeLayers,
  encodeSearch,
  encodeState,
  jdToIso,
  isoToJd,
  type SharedState,
} from './url-state.ts';

const full: SharedState = {
  observer: { latDeg: -33.87, lonDeg: 151.21, elevationM: 58 },
  jdUtc: isoToJd('2026-12-15T14:00:00Z'),
  view: { azDeg: 126.9, altDeg: 44.7, fovDeg: 60 },
  speed: 3600,
  atmosphere: true,
  extinction: 0.12,
  skyGlow: 0.5,
  pressureMbar: 1013,
  temperatureC: -5,
  layers: {
    ground: false,
    constellations: false,
    chinese: true,
    equatorial: true,
    azimuthal: false,
    labels: true,
    cardinals: false,
    bodies: true,
    hips: false,
  },
  hipsSurvey: 'hips-ps1',
  hipsGain: 25,
  hipsFloor: 0.02,
  hipsGamma: 1.2,
};

describe('url-state', () => {
  it('默认状态不产生任何参数', () => {
    expect(encodeState(DEFAULT_SHARED_STATE).size).toBe(0);
    expect(encodeSearch(DEFAULT_SHARED_STATE)).toBe('');
    expect(decodeState(new URLSearchParams())).toEqual(DEFAULT_SHARED_STATE);
  });

  it('完整状态往返一致', () => {
    const search = encodeSearch(full);
    expect(search.startsWith('?')).toBe(true);
    const back = decodeState(new URLSearchParams(search));
    expect(back.observer.latDeg).toBeCloseTo(-33.87, 4);
    expect(back.observer.lonDeg).toBeCloseTo(151.21, 4);
    expect(back.observer.elevationM).toBe(58);
    expect(jdToIso(back.jdUtc!)).toBe('2026-12-15T14:00:00Z');
    expect(back.view!.azDeg).toBeCloseTo(126.9, 3);
    expect(back.view!.altDeg).toBeCloseTo(44.7, 3);
    expect(back.view!.fovDeg).toBeCloseTo(60, 3);
    expect(back.speed).toBe(3600);
    expect(back.extinction).toBeCloseTo(0.12, 5);
    expect(back.skyGlow).toBe(0.5);
    expect(back.pressureMbar).toBe(1013);
    expect(back.temperatureC).toBe(-5);
    expect(back.layers).toEqual(full.layers);
    expect(back.hipsSurvey).toBe('hips-ps1');
    expect(back.hipsGain).toBe(25);
    expect(back.hipsFloor).toBeCloseTo(0.02, 6);
    expect(back.hipsGamma).toBeCloseTo(1.2, 6);
  });

  it('图层字母编码', () => {
    expect(encodeLayers(DEFAULT_LAYERS)).toBe('g,c,l,n,b,i');
    expect(decodeLayers('gclnbi')).toEqual(DEFAULT_LAYERS); // 分隔符可有可无
    expect(decodeLayers('xe')).toEqual({
      ...DEFAULT_LAYERS,
      ground: false,
      constellations: false,
      labels: false,
      cardinals: false,
      bodies: false,
      hips: false,
      chinese: true,
      equatorial: true,
    });
    // 省略 show 时取默认；未知字母忽略
    expect(decodeLayers(null)).toEqual(DEFAULT_LAYERS);
    expect(decodeLayers('c,z,q')).toEqual({
      ...DEFAULT_LAYERS,
      ground: false,
      labels: false,
      cardinals: false,
      bodies: false,
      hips: false,
    });
  });

  it('无效值按默认或截断处理', () => {
    const s = decodeState(
      new URLSearchParams(
        'lat=abc&lon=999&el=-1e9&t=not-a-date&k=5&glow=-1&p=50&fov=abc&hips=none&gam=99',
      ),
    );
    expect(s.observer.latDeg).toBe(31.23);
    expect(s.observer.lonDeg).toBeCloseTo(-81, 6); // 999 → 归一到 (−180, 180]
    expect(s.observer.elevationM).toBe(-500);
    expect(s.jdUtc).toBeNull();
    expect(s.extinction).toBe(1);
    expect(s.skyGlow).toBe(0);
    expect(s.pressureMbar).toBe(300);
    expect(s.view).toBeNull(); // 缺 az/alt
    expect(s.hipsSurvey).toBeNull();
    expect(s.hipsGamma).toBe(3);
  });

  it('只给视图三个参数时得到视图', () => {
    const s = decodeState(new URLSearchParams('az=200&alt=-10&fov=0.5'));
    expect(s.view).toEqual({ azDeg: -160, altDeg: -10, fovDeg: 0.5 });
  });

  it('儒略日与 ISO 互逆', () => {
    // ISO 取整到秒，误差 < 1 秒
    const jd = 2461390.083333333;
    expect(Math.abs(isoToJd(jdToIso(jd))! - jd)).toBeLessThan(1 / 86400);
    expect(isoToJd('garbage')).toBeNull();
  });
});
