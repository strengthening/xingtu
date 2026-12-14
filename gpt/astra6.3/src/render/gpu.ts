import { clamp, dot, inverse, type Projection, type Vec } from '../astro/geometry'
import { horizontal, type Frame, type Planet } from '../astro/sky'
import { decode, STRIDE, Stream, type Catalog, type Named } from '../data/catalog'
import { Survey } from '../data/hips'
import type { State } from '../state'
import background from './sky.frag?raw'
import starV from './stars.vert?raw'
import starF from './stars.frag?raw'

type GL = WebGL2RenderingContext
const vertex = `#version 300 es
void main(){
 vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
 gl_Position=vec4(p*2.-1.,0.,1.);
}`
function program(g: GL, v: string, f: string) {
  const prog = g.createProgram()!
  for (const [kind, source] of [
    [g.VERTEX_SHADER, v],
    [g.FRAGMENT_SHADER, f],
  ] as const) {
    const shader = g.createShader(kind)!
    g.shaderSource(shader, source)
    g.compileShader(shader)
    if (!g.getShaderParameter(shader, g.COMPILE_STATUS))
      throw Error(g.getShaderInfoLog(shader) ?? 'shader')
    g.attachShader(prog, shader)
    g.deleteShader(shader)
  }
  g.linkProgram(prog)
  if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw Error(g.getProgramInfoLog(prog) ?? 'link')
  const locations = new Map<string, WebGLUniformLocation | null>()
  return {
    use: () => g.useProgram(prog),
    u: (key: string) => {
      if (!locations.has(key)) locations.set(key, g.getUniformLocation(prog, key))
      return locations.get(key)!
    },
  }
}
function upload(g: GL, data: Float32Array) {
  const buffer = g.createBuffer()!,
    vao = g.createVertexArray()!
  g.bindVertexArray(vao)
  g.bindBuffer(g.ARRAY_BUFFER, buffer)
  g.bufferData(g.ARRAY_BUFFER, data, g.STATIC_DRAW)
  for (let i = 0; i < 4; i++) {
    g.enableVertexAttribArray(i)
    g.vertexAttribPointer(i, 3, g.FLOAT, false, STRIDE * 4, i * 12)
  }
  g.bindVertexArray(null)
  return { buffer, vao }
}
export function magLimit(fov: number) {
  return clamp(7.65 + 4.7 * Math.log10(74 / fov), 6.25, 21)
}
export function createGpu(canvas: HTMLCanvasElement, catalog: Catalog, invalidate: () => void) {
  const g = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    powerPreference: 'high-performance',
  })
  if (!g) throw Error('需要 WebGL 2，请启用硬件加速并重载页面。')
  const sky = program(g, vertex, background),
    stars = program(g, starV, starF)
  const survey = new Survey(g, invalidate)
  const stream = new Stream(
    catalog.tiles,
    (a) => upload(g, a),
    ({ buffer, vao }) => {
      g.deleteBuffer(buffer)
      g.deleteVertexArray(vao)
    },
    invalidate,
  )
  // Bright stars must be drawn and pickable in the very first interactive frame.
  stream.cache.set(0, { data: catalog.bright, handle: upload(g, catalog.bright), used: 0 })
  let visible: ReturnType<typeof stream.select> = []
  function render(p: Projection, f: Frame, state: State, bodies: Planet[], dpr: number) {
    const gl = g!
    const limit = magLimit(state.fov),
      air = state.atmosphere ? state.air : 0
    const camera = p.axes.map((v) => inverse(f.basis, v))
    const center = camera[2]
    const high = center.map(Math.fround)
    const sun = bodies[0].h,
      moon = bodies[1].h
    const ground = Number(state.ground)
    const phase = bodies[1].phase
    visible = stream.select(center, p.radius, limit)
    survey.update(p, f, state.milky)
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.disable(gl.BLEND)
    for (const shader of [sky, stars]) {
      shader.use()
      const u = shader.u
      gl.uniform2f(u('size'), canvas.width, canvas.height)
      gl.uniform1f(u('s'), p.s * dpr)
      gl.uniform1f(u('air'), air)
      gl.uniform1f(u('ground'), ground)
      gl.uniform1f(u('bend'), f.bend)
      gl.uniform3fv(u('beta'), f.beta)
      gl.uniform3fv(u('earth'), f.sunToEarth)
      if (shader === sky) {
        gl.uniformMatrix3fv(u('view'), false, p.axes.flat())
        gl.uniformMatrix3fv(u('horizon'), false, f.basis.flat())
        gl.uniform3fv(u('moon'), moon)
        gl.uniform3fv(u('sun'), sun)
        gl.uniform1f(u('phase'), phase)
        gl.uniform1f(
          u('galaxy'),
          state.milky ? state.galaxy * clamp(Math.pow(state.fov / 3, 0.36), 0.18, 1) : 0,
        )
        gl.uniform1i(u('order'), survey.order)
        gl.uniform2iv(u('lookup[0]'), survey.lookup)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      } else {
        gl.uniform1f(
          u('light'),
          clamp(sun[2] * 3 + 0.4, 0, 1) * 0.65 + phase * Math.max(0, moon[2]),
        )
        gl.uniformMatrix3fv(u('camera'), false, camera.flat())
        gl.uniform3fv(u('centerHi'), high)
        gl.uniform3fv(
          u('centerLo'),
          center.map((v, i) => v - high[i]),
        )
        gl.uniform3fv(u('origin'), f.origin)
        gl.uniform3fv(u('up'), f.basis[2])
        gl.uniform1f(u('years'), f.years)
        gl.uniform1f(u('limit'), limit)
        gl.uniform1f(u('dpr'), dpr)
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE)
        for (const { handle, n } of visible) {
          gl.bindVertexArray(handle.vao)
          gl.drawArrays(gl.POINTS, 0, n)
        }
        gl.bindVertexArray(null)
      }
    }
  }
  function pick(x: number, y: number, p: Projection, f: Frame, state: State) {
    const target = inverse(f.basis, p.ray(x, y))
    let closest: Named | undefined,
      best = 14
    const tolerance = 1 - 0.5 * (30 / p.s + 0.012) ** 2
    for (const { data, n } of visible)
      for (let i = 0; i < n; i++) {
        const o = i * STRIDE
        const dir: Vec = [data[o], data[o + 1], data[o + 2]]
        if (dot(dir, target) < tolerance) continue
        const star = decode(data, i)
        const h = horizontal(star, f)
        if (state.ground && h[2] < 0) continue
        const [a, b] = p.project(h)
        const score = Math.hypot(a - x, b - y) + Math.max(0, star.mag) * 0.32
        if (score < best) {
          best = score
          closest = catalog.byId.get(star.id) ?? { ...star, name: '', alias: '' }
        }
      }
    return closest
  }
  return { render, pick }
}
