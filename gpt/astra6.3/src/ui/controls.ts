import type { State } from '../state'
import type { Catalog } from '../data/catalog'
import type { Frame, Planet } from '../astro/sky'
import type { Target } from '../render/overlay'
import { angles, DEG, clamp, dot } from '../astro/geometry'
import { temperature, earthState, icrs } from '../astro/sky'
import { places, toggles, query } from '../state'
import { position, display, starName } from '../render/overlay'
import { template, icon } from './template'

interface Actions {
  state: State
  catalog: Catalog
  select: (t?: Target, center?: boolean) => void
  zoom: (ratio: number) => void
  home: () => void
  message: (s: string) => void
  refresh: () => void
  getBodies: () => Planet[]
}

const el = (id: string) => document.getElementById(id)!
const input = (id: string) => el(id) as HTMLInputElement
const all = (selector: string) => document.querySelectorAll<HTMLElement>(selector)
const click = (id: string, fn: () => void) => el(id).addEventListener('click', fn)
const text = (id: string, value: string) => {
  if (el(id).textContent !== value) el(id).textContent = value
}
const pressed = (e: HTMLElement, on: boolean) => {
  if (e.getAttribute('aria-pressed') !== String(on)) e.setAttribute('aria-pressed', String(on))
}
const stamp = (ms: number) => new Date(ms + 28800000).toISOString().slice(0, 19)
const deg = (v: number, n = 2) => v.toFixed(n) + '°'
const speeds = [-86400, -3600, -600, -60, -10, -1, 0, 1, 10, 60, 600, 3600, 86400]
const title = (o: Target) => ('hip' in o ? starName(o) : o.name)
const formatRate = (n: number) =>
  n === 0 ? '暂停' : Math.abs(n) >= 1000 ? n / 3600 + 'h/s' : n + '×'

export function controls(a: Actions) {
  const { state: s, refresh, catalog: c } = a
  el('hud').innerHTML = template()
  let panel = '',
    selection: Target | undefined,
    following = false,
    earth = false,
    lastSpeed = 1
  const close = () => {
    if (panel) el(panel).hidden = true
    if (panel === 'results') {
      input('search').blur()
      input('search').value = ''
    }
    panel = ''
    el('searchbar').classList.remove('focused')
    pressed(el('settings'), false)
    if (earth || selection) refresh()
  }
  function show(id: string) {
    if (panel === id && id !== 'results') {
      close()
      return
    }
    if (panel !== id) close()
    panel = id
    el(id).hidden = false
    if (id === 'results') el('searchbar').classList.add('focused')
    if (id === 'layers') pressed(el('settings'), true)
    if (innerWidth < 730 || ['results', 'about', 'link'].includes(id)) el('card').hidden = true
  }
  all('.close').forEach(
    (btn) =>
      (btn.onclick = () => {
        if (btn.closest('#card')) {
          earth = false
          a.select()
          el('card').hidden = true
        } else close()
      }),
  )
  all('#about a').forEach((link) => {
    link.setAttribute('target', '_blank')
    link.setAttribute('rel', 'noopener')
  })
  el('map').addEventListener('pointerdown', () => {
    close()
    earth = false
  })
  click('settings', () => show('layers'))
  click('credits', () => show('about'))
  click('home', () => {
    close()
    earth = false
    a.home()
  })
  click('plus', () => a.zoom(0.7))
  click('minus', () => a.zoom(1 / 0.7))
  click('full', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      a.message('此浏览器未开放全屏模式')
    }
  })
  document.addEventListener('fullscreenchange', () => {
    const b = el('full')
    b.innerHTML = icon(document.fullscreenElement ? 'Minimize' : 'Maximize', 18)
    b.dataset.tip = document.fullscreenElement ? '退出全屏' : '全屏'
    b.setAttribute('aria-label', b.dataset.tip)
  })
  click('share', async () => {
    const link = location.origin + location.pathname + query(s)
    try {
      await navigator.clipboard.writeText(link)
      a.message('已复制星空链接，打开后时间将暂停')
    } catch {
      show('link')
      input('url').value = link
      input('url').select()
    }
  })
  click('place', () => {
    input('lat').value = String(s.lat)
    input('lon').value = String(s.lon)
    show('location')
  })
  function move(lat: number, lon: number) {
    earth = false
    s.lat = lat
    s.lon = lon
    close()
    refresh()
    a.home()
  }
  all('[data-place]').forEach(
    (b) =>
      (b.onclick = () => {
        const [, lat, lon] = places[Number(b.dataset.place)]
        move(lat, lon)
      }),
  )
  el('coords').onsubmit = (e) => {
    e.preventDefault()
    move(input('lat').valueAsNumber, input('lon').valueAsNumber)
  }
  function sync() {
    const place = places.findIndex(([, lat, lon]) => lat === s.lat && lon === s.lon)
    text('city', places[place]?.[0] ?? '自定义地点')
    all('[data-place]').forEach((b, i) => pressed(b, place === i))
    for (const key of toggles) {
      const b = document.getElementById(key)
      if (b) pressed(b, s[key])
      pressed(document.querySelector<HTMLElement>('[data-toggle="' + key + '"]')!, s[key])
    }
    for (const key of ['modern', 'chinese'] as const) pressed(el(key), s.culture === key)
    text('culture-note', s.culture === 'modern' ? '全天 88 星座' : '三垣、二十八宿与传统星官')
    for (const key of ['air', 'galaxy'] as const) {
      const value = String(Math.round(s[key] * 100))
      input(key).value = value
      text(key + 'Val', value + '%')
    }
  }
  for (const key of toggles) {
    const toggle = () => {
      s[key] = !s[key]
      sync()
      refresh()
    }
    if (document.getElementById(key)) click(key, toggle)
    document.querySelector<HTMLElement>('[data-toggle="' + key + '"]')!.onclick = toggle
  }
  for (const key of ['modern', 'chinese'] as const)
    click(key, () => {
      s.culture = key
      s.lines = true
      sync()
      refresh()
    })
  for (const key of ['air', 'galaxy'] as const)
    input(key).oninput = () => {
      s[key] = input(key).valueAsNumber / 100
      s[key === 'air' ? 'atmosphere' : 'milky'] = true
      sync()
      refresh()
    }
  sync()
  function speed(n: number) {
    s.speed = n
    if (n) lastSpeed = n
    el('play').innerHTML = icon(n ? 'Pause' : 'Play', 17)
    const label = n ? '暂停' : '播放'
    el('play').setAttribute('aria-label', label)
    el('play').dataset.tip = label
    text('rate', formatRate(n))
    refresh()
  }
  speed(s.speed)
  function shift(d: number) {
    const i = speeds.indexOf(s.speed)
    speed(speeds[clamp(i + d, 0, speeds.length - 1)])
  }
  click('back', () => shift(-1))
  click('next', () => shift(1))
  click('play', () => speed(s.speed ? 0 : lastSpeed))
  click('now', () => {
    s.ms = Date.now()
    speed(1)
    close()
  })
  click('speed', () => {
    el('rates-list').replaceChildren()
    for (const n of speeds) {
      const b = document.createElement('button')
      b.textContent = formatRate(n)
      pressed(b, s.speed === n)
      b.onclick = () => {
        speed(n)
        close()
      }
      el('rates-list').append(b)
    }
    show('rates')
  })
  click('time', () => {
    input('instant').value = stamp(s.ms)
    show('calendar')
  })
  const instant = () => Date.parse(input('instant').value + '+08:00')
  for (const [id, d] of [
    ['yesterday', -1],
    ['tomorrow', 1],
  ] as const)
    click(id, () => {
      input('instant').value = stamp((instant() || s.ms) + d * 86400000)
    })
  click('night', () => {
    input('instant').value = stamp(Date.now()).slice(0, 10) + 'T22:00:00'
  })
  el('set-time').onsubmit = (e) => {
    e.preventDefault()
    s.ms = instant()
    speed(0)
    close()
  }
  let seq = 0
  async function search() {
    const q = input('search').value.trim().toLowerCase(),
      id = ++seq
    const items: (Target | 'earth')[] = []
    const extras = [...c.groups.modern, ...c.groups.chinese]
    const match = (...terms: string[]) => terms.some((t) => t.toLowerCase().includes(q))
    if (!q) {
      items.push(
        ...a.getBodies().slice(0, 2),
        ...c.named.filter((t) => t.hip === 32349 || t.hip === 11767 || t.hip === 91262),
        ...extras.filter((t) => t.name === '猎户座'),
      )
    } else if (/^(hip\s*)?\d+$/i.test(q)) {
      el('results').textContent = '检索中…'
      const star = await c.lookup(+q.replace(/hip\s*/i, ''))
      if (star) items.push(star)
    } else {
      items.push(...a.getBodies().filter((b) => match(b.name, b.id)))
      if (match('地球', 'earth')) items.push('earth')
      items.push(
        ...extras.filter((t) => match(t.name, t.alias)),
        ...c.named.filter((t) => match(t.name, t.alias)),
      )
    }
    if (id !== seq || panel !== 'results') return
    const result = el('results')
    result.replaceChildren()
    const note = document.createElement('small')
    note.textContent = items.length ? (q ? '匹配天体' : '快速定位') : '未找到天体，可输入 HIP 编号'
    result.append(note)
    for (const obj of items.slice(0, 10)) {
      const b = document.createElement('button')
      const group = obj !== 'earth' && 'lines' in obj
      b.innerHTML = icon(group ? 'lines' : obj === 'earth' || 'h' in obj ? 'Orbit' : 'Stars', 17)
      b.append(obj === 'earth' ? '地球' : title(obj))
      const desc = document.createElement('small')
      desc.textContent =
        obj === 'earth'
          ? '观测平台'
          : group
            ? obj.alias === obj.name
              ? '中国星官'
              : obj.alias
            : 'hip' in obj
              ? obj.hip
                ? 'HIP ' + obj.hip
                : 'AT ' + obj.id
              : obj.id
      b.append(desc)
      b.onclick = () => {
        close()
        earth = obj === 'earth'
        if (obj === 'earth') {
          a.select()
          refresh()
          return
        }
        if ('lines' in obj) {
          if (!obj.lines.flat().some((k) => typeof k === 'number' && c.byHip.has(k))) {
            a.message('此星官的深空天体尚未收录')
            return
          }
          s.lines = true
          s.culture = c.groups.chinese.includes(obj) ? 'chinese' : 'modern'
        }
        if ('h' in obj) s.planets = true
        a.select(obj, true)
        sync()
      }
      result.append(b)
    }
  }
  input('search').onfocus = () => {
    show('results')
    void search().catch(() => text('results', '星表索引不可用'))
  }
  input('search').oninput = () => {
    show('results')
    void search().catch(() => text('results', '星表索引不可用'))
  }
  input('search').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) el('results').querySelector('button')?.click()
  }
  click('follow', () => {
    a.select(selection, !following)
    sync()
  })
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (panel) close()
      else {
        earth = false
        a.select()
      }
    }
    if (e.target instanceof HTMLInputElement) return
    if (e.key === '/') {
      e.preventDefault()
      input('search').focus()
    }
    if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault()
      el('play').click()
    }
  })
  let prevGround = s.ground
  function update(active: Target | undefined, f: Frame, tracking: boolean) {
    if (s.ground !== prevGround) {
      sync()
      prevGround = s.ground
    }
    const ts = stamp(s.ms)
    text('date', ts.slice(0, 10).replaceAll('-', '.'))
    text('clock', ts.slice(11))
    pressed(el('now'), s.speed === 1 && Math.abs(Date.now() - s.ms) < 3000)
    text('az', deg(s.az, 1))
    text('alt', deg(s.alt, 1))
    text('fov', deg(s.fov, s.fov < 1 ? 2 : 1))
    el('bearings').setAttribute('transform', 'rotate(' + -s.az + ')')
    all('#bearings text').forEach((t, i) =>
      t.setAttribute('transform', 'rotate(' + i * 90 + ') rotate(' + (s.az - i * 90) + ' 0 -22)'),
    )
    following = tracking
    selection = active
    const card = el('card')
    card.hidden =
      (!active && !earth) ||
      (!!panel && (innerWidth < 730 || ['results', 'about', 'link'].includes(panel)))
    if (card.hidden) return
    const rows: [string, string][] = []
    el('follow').hidden = !active
    if (earth) {
      const { direction, distance } = earthState(f)
      const [r, d] = angles(direction)
      text('name', '地球')
      text('type', '观测平台 · EARTH')
      rows.push(
        ['日心距离', distance.toFixed(6) + ' AU'],
        ['日心赤经 J2000', deg(r, 5)],
        ['日心赤纬 J2000', deg(d, 5)],
        ['观测地', el('city').textContent ?? ''],
      )
    } else if (active) {
      const v = position(active, c, f)
      if (!v) {
        card.hidden = true
        return
      }
      const [az, alt] = angles(v)
      text('name', title(active))
      if ('lines' in active) {
        text('type', active.alias === active.name ? '中国星官' : '西方星座 · ' + active.alias)
        rows.push(['星图节点', String(new Set(active.lines.flat()).size)])
      } else if ('hip' in active) {
        text('type', '恒星 · ' + (active.alias || display(active)))
        rows.push(
          ['星表编号', active.hip ? 'HIP ' + active.hip : 'AT ' + active.id],
          ['视星等', active.mag.toFixed(2)],
          ['色指数 B−V', active.bv === 99 ? '未知' : active.bv.toFixed(3)],
          ['估计色温', active.bv === 99 ? '未知' : temperature(active.bv) + ' K'],
          [
            '总自行',
            (
              (Math.hypot(
                ...active.motion.map(
                  (x, i) => x - active.direction[i] * dot(active.direction, active.motion),
                ),
              ) *
                3600000) /
              DEG
            ).toFixed(2) + ' mas/年',
          ],
          [
            '距离',
            active.parallax
              ? ((DEG / 3600 / active.parallax) * 3.26156).toFixed(2) + ' 光年'
              : '未知',
          ],
        )
      } else {
        text('type', '太阳系 · ' + active.id)
        rows.push(
          ['视星等', active.mag.toFixed(2)],
          [
            '距离',
            active.id === 'Moon'
              ? Math.round(active.distance).toLocaleString() + ' km'
              : (active.distance / 149597870.7).toFixed(5) + ' AU',
          ],
          ['照明比例', (active.phase * 100).toFixed(1) + '%'],
        )
      }
      const [ra, dec] = angles(icrs(v, f))
      rows.push(
        ['方位角', deg(az, 5)],
        ['高度角', deg(alt, 5)],
        ['赤经 / 赤纬 (ICRS)', deg(ra, 3) + ' / ' + deg(dec, 3)],
      )
      text('follow', tracking ? '停止跟踪' : '居中并跟踪')
    }
    const list = el('rows')
    if (list.childElementCount !== rows.length)
      list.innerHTML = rows.map(() => '<div><span></span><b></b></div>').join('')
    rows.forEach(([k, v], i) => {
      const row = list.children[i]
      if (row.firstChild!.textContent !== k) row.firstChild!.textContent = k
      if (row.lastChild!.textContent !== v) row.lastChild!.textContent = v
    })
  }
  return { update, speed }
}
