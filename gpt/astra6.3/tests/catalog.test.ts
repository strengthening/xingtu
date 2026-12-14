import { expect, it } from 'vitest'
import { healpix, tileUrl } from '../src/data/hips'
import { decode, STRIDE, visibleCount } from '../src/data/catalog'
import { sphere } from '../src/astro/geometry'
it('finds the Galactic center in the top left of 2MASS base tile 7', () => {
  const c = sphere(266.405, -28.936)
  const { id, u, v } = healpix(c, 0)
  expect(id).toBe(7)
  expect(u * 512).toBeCloseTo(91, 0)
  expect(v * 512).toBeCloseTo(50, 0)
  for (let level = 1; level <= 9; level++)
    expect(healpix(c, level).id >> 2).toBe(healpix(c, level - 1).id)
  expect(tileUrl(9, 23456)).toContain('/Norder9/Dir20000/Npix23456.jpg')
})
it('binary searches the inclusive magnitude prefix and preserves the low bits', () => {
  const a = new Float32Array(3 * STRIDE)
  a[0] = 1
  a[3] = 1e-9
  a[10] = -1
  a[STRIDE + 10] = 2
  a[STRIDE * 2 + 10] = 3
  expect(visibleCount(a, 2)).toBe(2)
  expect(visibleCount(a, -2)).toBe(0)
  expect(decode(a, 0).direction[0]).toBeCloseTo(1.000000001, 14)
})
