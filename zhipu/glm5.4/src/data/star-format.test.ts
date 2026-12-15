import { describe, expect, it } from 'vitest';
import {
  STAR_FLAGS,
  STAR_HEADER_SIZE,
  STAR_MAG_BINS,
  STAR_RECORD_SIZE,
  decodeStarHeader,
  decodeStarRecord,
  encodeStarHeader,
  encodeStarRecord,
  formatTyc,
  packTyc,
  starCountBrighterThan,
  unpackTyc,
  type StarRecord,
} from './star-format.ts';

const SIRIUS: StarRecord = {
  ra: 101.2885410520664,
  dec: -16.713143062644765,
  pmRa: -546.01,
  pmDec: -1223.07,
  plx: 379.21,
  mag: -1.46,
  bv: 0.009,
  flags: STAR_FLAGS.EPOCH_1991 | STAR_FLAGS.PLX_HIP,
  hip: 32349,
  tyc: packTyc(5949, 6547, 1),
};

function roundTrip(rec: StarRecord): StarRecord {
  const buf = new ArrayBuffer(STAR_RECORD_SIZE);
  const view = new DataView(buf);
  encodeStarRecord(view, 0, rec);
  expect(new Uint8Array(buf).every((b, i) => i === 19 || b !== undefined)).toBe(true);
  return decodeStarRecord(view, 0);
}

describe('星表记录格式', () => {
  it('编码/解码往返：位置误差 < 0.002″，星等、颜色精确到量化步长', () => {
    const r = roundTrip(SIRIUS);
    // 赤经 2^32 级、赤纬 2^31 级定点：分辨率约 0.0008″
    const posErrorArcsec = Math.hypot(
      ((r.ra - SIRIUS.ra) * 3600 * Math.cos((SIRIUS.dec * Math.PI) / 180)),
      (r.dec - SIRIUS.dec) * 3600,
    );
    expect(posErrorArcsec).toBeLessThan(0.002);
    expect(r.mag).toBeCloseTo(SIRIUS.mag, 2);
    expect(r.bv).toBeCloseTo(SIRIUS.bv, 2);
    expect(r.pmRa).toBe(Math.round(SIRIUS.pmRa));
    expect(r.plx).toBeCloseTo(SIRIUS.plx, 1);
    expect(r.hip).toBe(SIRIUS.hip);
    expect(r.tyc).toBe(SIRIUS.tyc);
    expect(r.flags).toBe(SIRIUS.flags);
  });

  it('覆盖全天与负星等：极点、赤道、0/360° 赤经边界', () => {
    for (const [ra, dec] of [
      [0, 0],
      [359.9999999, 0],
      [123.456789, 89.999999],
      [180, -90],
    ] as const) {
      const r = roundTrip({ ...SIRIUS, ra, dec, mag: -1.9 });
      expect(Math.abs(r.dec - dec) * 3600).toBeLessThan(0.002);
      // 赤经在 0/360 处可能绕回，比较角度差
      const d = Math.abs((((r.ra - ra + 540) % 360) + 360) % 360 - 180);
      expect(d * 3600).toBeLessThan(0.002);
      expect(r.mag).toBeCloseTo(-1.9, 2);
    }
  });

  it('文件头：往返一致，魔数错误时抛异常', () => {
    const buf = new ArrayBuffer(STAR_HEADER_SIZE + 3 * STAR_RECORD_SIZE);
    const view = new DataView(buf);
    encodeStarHeader(view, { ipix: 1234, order: 5, recordSize: STAR_RECORD_SIZE, count: 3, cumulative: [1, 2, 3, 3, 3, 3, 3, 3, 3, 3] });
    const h = decodeStarHeader(view);
    expect(h).toEqual({ ipix: 1234, order: 5, recordSize: 28, count: 3, cumulative: [1, 2, 3, 3, 3, 3, 3, 3, 3, 3] });
    view.setUint8(0, 'X'.charCodeAt(0) + 1);
    expect(() => decodeStarHeader(view)).toThrow();
  });

  it('按星等上限取记录数', () => {
    const h = { ipix: 1, order: 5, recordSize: 28, count: 100, cumulative: [5, 12, 20, 30, 45, 60, 72, 85, 95, 100] };
    // 取“上限 ≥ 星等限制”的最小档：宁多画不漏画，多出的由着色器按星等剔除
    expect(starCountBrighterThan(h, 0)).toBe(5);
    expect(starCountBrighterThan(h, 8)).toBe(5);
    expect(starCountBrighterThan(h, 9)).toBe(12);
    expect(starCountBrighterThan(h, 9.7)).toBe(30);
    expect(starCountBrighterThan(h, 99)).toBe(100);
    expect(STAR_MAG_BINS.at(-1)).toBe(Infinity);
  });

  it('TYC 编码：全表范围（TYC1 ≤ 9537、TYC2 ≤ 12121）都能放进 32 位且无损往返', () => {
    expect(formatTyc(packTyc(5949, 6547, 1))).toBe('TYC 5949-6547-1');
    expect(formatTyc(0)).toBeNull();
    const code = packTyc(9537, 12121, 3);
    expect(code).toBeLessThan(2 ** 32);
    expect(unpackTyc(code)).toEqual({ t1: 9537, t2: 12121, t3: 3 });
    const r = roundTrip({ ...SIRIUS, tyc: code });
    expect(r.tyc).toBe(code);
    expect(() => packTyc(16384, 1, 1)).toThrow();
  });
});
