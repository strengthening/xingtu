import { expect, it } from 'vitest'
import { angles, DEG, dot, scale, add, sphere } from '../src/astro/geometry'
import {
  environment,
  horizontal,
  icrs,
  orientation,
  solarSystem,
  temperature,
  type Star,
} from '../src/astro/sky'
const ms = Date.parse('2024-01-01T14:00:00Z')
const site = { lat: 31.23, lon: 121.47 }
const ra = 6.7524809147317 * 15,
  dec = -16.716115780693563
const direction = sphere(ra, dec)
const motion = add(
  add(
    scale(sphere(ra + 90, 0), (-546.01 * DEG) / 3600000),
    sphere(ra, dec + 90),
    (-1223.08 * DEG) / 3600000,
  ),
  direction,
  (-9.4 * 1.022712165e-6) / 2.6371,
)
const sirius: Star = {
  direction,
  motion,
  parallax: DEG / 3600 / 2.6371,
  mag: -1.44,
  bv: 0.009,
  id: 584955,
  hip: 32349,
}
it('agrees with Stellarium Web Engine on Sirius, Shanghai, no refraction', () => {
  // SWE e7ed3c82 observer_update_full + convert_frame_forward(ASTROM → OBSERVED_GEOM),
  // using eraPmpx, UTC = UT1, zero polar motion and 69.184 s TT−UTC.
  const [az, alt] = angles(horizontal(sirius, environment(ms, site)))
  expect(Math.abs(az - 145.3429582453)).toBeLessThan(0.1)
  expect(Math.abs(alt - 34.3490303201)).toBeLessThan(0.1)
})
it('keeps apparent positions within one arcsecond of independent ERFA eraAtco13', () => {
  const frame = environment(ms, site, { dut1: 0.008645, xp: 0.136, yp: 0.202 })
  const v = horizontal(sirius, frame)
  // A chord retains resolution at sub-arcsecond separation; acos(dot)
  // can round out of its domain for nearly coincident directions.
  const ref = sphere(145.3429664211, 34.3491043363)
  const separation =
    ((2 * Math.atan2(Math.hypot(...add(v, ref, -1)), Math.hypot(...add(v, ref)))) / DEG) * 3600
  expect(separation).toBeLessThan(1)
  expect(dot(icrs(v, frame), direction)).toBeGreaterThan(0.9999999)
})
it('interpolates Earth orientation without smearing leap seconds', () => {
  const table = new Float32Array([60310, -0.4, 0.1, 0.2, 60311, 0.59, 0.11, 0.22])
  expect(orientation(table, ms)?.dut1).toBeCloseTo(-0.405833, 5)
  expect(orientation(table, 0)).toBeUndefined()
})
it('computes the topocentric Sun, Moon and seven other planets', () => {
  const objects = solarSystem(environment(ms, site))
  expect(objects).toHaveLength(9)
  expect(objects[0].h[2]).toBeLessThan(0)
  expect(objects[1].distance).toBeGreaterThan(350000)
  for (const p of objects) expect(dot(p.h, p.h)).toBeCloseTo(1, 10)
  expect(temperature(0.65)).toBeCloseTo(5778, -2)
})

it('applies a second DUT1 solution at the same terrestrial time', () => {
  const initial = environment(ms, site, { dut1: 0, xp: 0, yp: 0 })
  const corrected = environment(ms, site, { dut1: 0.5, xp: 0, yp: 0 })
  const angle = (Math.acos(dot(initial.basis[1], corrected.basis[1])) / DEG) * 3600
  expect(angle).toBeCloseTo(7.5205, 3)
})
