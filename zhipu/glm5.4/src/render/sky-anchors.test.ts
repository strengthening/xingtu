import { describe, expect, it } from 'vitest';
import { buildLineSet, hipIndex, type Anchor } from './sky-anchors.ts';
import type { StarTile } from '@/data/star-tiles.ts';
import { encodeStarRecord, STAR_RECORD_SIZE, type StarRecord } from '@/data/star-format.ts';

function astro(hip: number): Anchor {
  return {
    hip,
    astro: { ra: 0, dec: 0, pmRa: 0, pmDec: 0, parallax: 0, radialVelocity: 0, epoch: 2000 },
    mag: 5,
    idx: hip,
  };
}

describe('buildLineSet', () => {
  it('HIP 折线 → 锚点下标折线；缺端点的折线丢弃并计数', () => {
    const byHip = new Map<number, Anchor>([
      [1, astro(1)],
      [2, astro(2)],
      [3, astro(3)],
      [99, astro(99)],
    ]);
    const r = buildLineSet(
      [[1, 2, 3], [1, 99, 3], [2], [1, 98, 99]],
      byHip,
      new Map([[99, [10, 20, 6]]]),
    );
    expect(r.polylines).toEqual([
      [1, 2, 3],
      [1, 99, 3],
    ]);
    expect(r.missing).toBe(1);
  });
  it('全部端点存在', () => {
    const byHip = new Map<number, Anchor>([
      [5, astro(7)],
      [6, astro(8)],
    ]);
    expect(buildLineSet([[5, 6]], byHip, new Map()).polylines).toEqual([[7, 8]]);
  });
});

describe('hipIndex', () => {
  it('按 HIP 建立记录下标', () => {
    const recs: StarRecord[] = [
      { ra: 0, dec: 0, pmRa: 0, pmDec: 0, plx: 0, mag: 1, bv: 0, flags: 0, hip: 32349, tyc: 0 },
      { ra: 1, dec: 0, pmRa: 0, pmDec: 0, plx: 0, mag: 2, bv: 0, flags: 0, hip: 0, tyc: 1234 },
      { ra: 2, dec: 0, pmRa: 0, pmDec: 0, plx: 0, mag: 3, bv: 0, flags: 0, hip: 65474, tyc: 0 },
    ];
    const buf = new ArrayBuffer(recs.length * STAR_RECORD_SIZE);
    const view = new DataView(buf);
    recs.forEach((r, i) => encodeStarRecord(view, i * STAR_RECORD_SIZE, r));
    // hipIndex 只读 records，其余字段无关
    const tile = { records: new Uint8Array(buf) } as unknown as StarTile;
    const idx = hipIndex(tile);
    expect(idx.get(32349)).toBe(0);
    expect(idx.get(65474)).toBe(2);
    expect(idx.size).toBe(2);
  });
});
