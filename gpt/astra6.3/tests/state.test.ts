import { expect, it } from 'vitest'
import { places, query, readState } from '../src/state'
import { environment, orientation, solarSystem } from '../src/astro/sky'
it('shares a frozen viewpoint with every layer and exact observation site', () => {
  const live = readState('')
  expect(live).toMatchObject({ lat: 31.23, lon: 121.47, speed: 1 })
  const target = {
    ...live,
    ms: 1704117600000,
    lat: -33.87,
    az: 145.34296642,
    fov: 0.02,
    culture: 'chinese' as const,
    ground: false,
    equator: true,
    air: 1.32,
    speed: -60,
  }
  expect(readState(query(target))).toMatchObject({ ...target, speed: 0 })
  expect(readState('?lat=100&lon=NaN&fov=0&ms=Infinity')).toMatchObject({
    lat: 90,
    lon: 121.47,
    fov: 0.02,
  })
})
it('yields finite positions at every preset including the South Pole', () => {
  for (const [, lat, lon] of places) {
    const frame = environment(1704117600000, { lat, lon }, orientation(new Float32Array(), 0))
    for (const obj of solarSystem(frame)) {
      expect(obj.h.every(Number.isFinite)).toBe(true)
      expect(obj.phase).toBeGreaterThanOrEqual(0)
    }
  }
})
