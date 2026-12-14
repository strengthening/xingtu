import { expect, it } from 'vitest'
import { Projection, dot, sphere, pin } from '../src/astro/geometry'
it('maps an exact vertical field and inverts every corner even at the pole', () => {
  for (const fov of [0.02, 20, 78, 155]) {
    const p = new Projection({ az: 70, alt: 90, fov }, 1500, 900)
    expect(dot(p.ray(750, 0), sphere(70, 90 + fov / 2))).toBeCloseTo(1, 13)
    for (const x of [0, 750, 1500])
      for (const y of [0, 450, 900]) {
        const [u, v] = p.project(p.ray(x, y))
        expect(u).toBeCloseTo(x, 7)
        expect(v).toBeCloseTo(y, 7)
      }
  }
})

it('pins an off-axis target through scrolling and dragging', () => {
  for (const fov of [0.02, 20, 78, 142]) {
    const view = { az: 321, alt: 20, fov }
    const ray = new Projection(view, 1400, 900).ray(980, 540)
    view.fov *= 0.7
    const [az, alt] = pin(view, new Projection(view, 1400, 900), ray, 1000, 510)
    const xy = new Projection({ ...view, az, alt }, 1400, 900).project(ray)
    expect(xy[0]).toBeCloseTo(1000, 6)
    expect(xy[1]).toBeCloseTo(510, 6)
  }
})
