import {
  createElement,
  MapPin,
  ChevronDown,
  Search,
  Link2,
  Maximize,
  Minimize,
  Orbit,
  Mountain,
  SlidersHorizontal,
  Plus,
  Minus,
  LocateFixed,
  CalendarDays,
  ChevronsLeft,
  ChevronsRight,
  Pause,
  Play,
  Info,
  X,
  Tags,
  SunMoon,
  Stars,
} from 'lucide'
import { places, toggles, type Toggle } from '../state'

const icons = {
  MapPin,
  ChevronDown,
  Search,
  Link2,
  Maximize,
  Minimize,
  Orbit,
  Mountain,
  SlidersHorizontal,
  Plus,
  Minus,
  LocateFixed,
  CalendarDays,
  ChevronsLeft,
  ChevronsRight,
  Pause,
  Play,
  Info,
  X,
  Tags,
  SunMoon,
  Stars,
}
const custom = {
  lines:
    '<path d="m4 7 7 10 8-4 1-9-11 5Z"/><circle cx="4" cy="7" r="2"/><circle cx="11" cy="17" r="2"/><circle cx="19" cy="13" r="1.65"/><circle cx="20" cy="4" r="1.65"/><circle cx="9" cy="9" r="1.4"/>',
  eq: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9" transform="rotate(35 12 12)"/><path d="m3 6 18 12M18 3 6 21"/>',
  grid: '<path d="M2 17a10 10 0 1 1 20 0M7 17c0-13 10-13 10 0M3 12q9 4 18 0M2 17h20M12 7v10"/>',
}
type Icon = keyof typeof icons | keyof typeof custom
export function icon(name: Icon, size = 20) {
  if (name in custom)
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">${custom[name as keyof typeof custom]}</svg>`
  return createElement(icons[name as keyof typeof icons], {
    width: size,
    height: size,
    'stroke-width': 1.7,
  }).outerHTML
}
const labels: Record<Toggle, string> = {
  lines: '星座连线',
  labels: '天体名称',
  equator: '赤道网格',
  azimuth: '地平网格',
  ground: '地景遮挡',
  atmosphere: '大气与天光',
  milky: '银河巡天',
  planets: '日月与行星',
}
function button(id: string, title: string, symbol: Icon, cls = '', size = 20) {
  return `<button id="${id}" aria-label="${title}" data-tip="${title}" class="${cls}">${icon(symbol, size)}</button>`
}
function toggle(key: Toggle) {
  return `<button class="switch" data-toggle="${key}" aria-pressed="false">${labels[key]}<span></span></button>`
}
function panel(id: string, title: string, body: string) {
  return `<section hidden id="${id}" class="panel glass" aria-label="${title}"><header><h2>${title}</h2><button aria-label="关闭" class="close">${icon('X', 17)}</button></header>${body}</section>`
}
const compass = `<svg width="70" height="70" viewBox="-36 -36 72 72" id="dial">
 <circle r="33" fill="#0b162466" stroke="#b5d3f642"/>
 <g id="bearings">
 ${Array.from({ length: 72 }, (_, i) => `<path transform="rotate(${i * 5})" stroke="${i % 9 === 0 ? '#a7c8e9' : '#54718b'}" d="M0 -31v${i % 9 === 0 ? 4 : 2}"/>`).join('')}
 ${['N', 'E', 'S', 'W'].map((label, i) => `<text fill="${i ? '#c2d6eb' : '#8ce4fa'}" x="0" y="-19" text-anchor="middle" font-size="9" transform="rotate(${i * 90})">${label}</text>`).join('')}
 </g><path d="M0 -14 6 9 0 6 -6 9Z" fill="#86e2f1"/><path d="M0 -14 6 9 0 6Z" fill="#4495b6"/>
</svg>`
export function template() {
  return `<div class="top">
 <div class="brand"><img src="/mark.svg" width="41" alt=""><div>星图<small>XINGTU</small></div></div>
 <i></i><button id="place" aria-label="观测地点">${icon('MapPin', 17)}<span id="city">上海</span>${icon('ChevronDown', 14)}</button>
 <div class="spacer"></div>
 <div id="searchbar" class="glass">${icon('Search', 18)}<input type="search" id="search" placeholder="搜索天体或星座" aria-label="搜索天体或星座" autocomplete="off"><kbd>/</kbd></div>
 ${button('share', '分享当前星空', 'Link2', 'glass')}${button('full', '全屏', 'Maximize', 'glass', 18)}</div>
 <nav class="rail glass" aria-label="显示选项">
 ${button('lines', labels.lines, 'lines', '', 22)}
 ${button('labels', labels.labels, 'Tags')}
 ${button('equator', labels.equator, 'eq', '', 22)}
 ${button('azimuth', labels.azimuth, 'grid', '', 22)}
 ${button('ground', labels.ground, 'Mountain')}
 ${button('atmosphere', labels.atmosphere, 'SunMoon')}
 <i></i>${button('settings', '图层与显示', 'SlidersHorizontal')}
 </nav>
 <div class="bearing">${compass}<div><div>方位角 <b id="az"></b></div><div>高度角 <b id="alt"></b></div></div></div>
 <div class="timebar glass">
 <button id="time" aria-label="观测时间">${icon('CalendarDays', 18)}<span id="date"></span><strong id="clock"></strong></button>
 <i></i>${button('back', '向后加速', 'ChevronsLeft')}${button('play', '暂停', 'Pause', '', 17)}${button('next', '向前加速', 'ChevronsRight')}
 <button id="speed" aria-label="时间流速"><span id="rate"></span>${icon('ChevronDown', 13)}</button>
 <i></i><button id="now" aria-label="回到现在"><span></span>实时</button>
 </div>
 <div class="right">
 ${button('home', '重置视角', 'LocateFixed', 'glass')}
 <div class="zoom glass">${button('plus', '放大', 'Plus')}<span id="fov" title="垂直视场角"></span>${button('minus', '缩小', 'Minus')}</div>
 </div>
 <button id="credits">${icon('Info', 15)} 数据来源</button>
 ${panel(
   'location',
   '观测地点',
   `<div class="places">${places.map(([city], i) => `<button data-place="${i}">${city}</button>`).join('')}</div>
 <form id="coords"><div class="fields"><label>纬度 °（北为正）<input id="lat" type="number" step="any" min="-90" max="90" required></label><label>经度 °（东为正）<input id="lon" type="number" step="any" min="-180" max="180" required></label></div><button class="primary">应用坐标</button></form>`,
 )}
 ${panel(
   'layers',
   '图层与显示',
   `<div class="tabs"><button id="modern">西方星座</button><button id="chinese">中国星官</button></div>
 <p id="culture-note"></p>
 ${toggles.slice(0, 6).map(toggle).join('')}
 <label class="slider">大气强度<input type="range" id="air" min="0" max="150"><output id="airVal"></output></label>
 ${toggle('milky')}
 <label class="slider">银河亮度<input type="range" id="galaxy" min="0" max="180"><output id="galaxyVal"></output></label>
 ${toggle('planets')}`,
 )}
 ${panel('calendar', '观测时间', `<form id="set-time"><label>北京时间 · UTC+8<input id="instant" type="datetime-local" step="1" required min="1800-01-01T08:00" max="2200-01-01T08:00"></label><div class="tabs"><button type="button" id="yesterday">前一天</button><button type="button" id="night">今日 22:00</button><button type="button" id="tomorrow">后一天</button></div><button class="primary">定位并暂停</button></form>`)}
 ${panel('rates', '时间流速', '<div class="places" id="rates-list"></div>')}
 ${panel(
   'about',
   '星图 · XINGTU',
   `<div class="notes">
 <p>拖动旋转，滚轮或双指缩放。点选天体可查看数据并跟踪。按 / 搜索，空格暂停，Esc 关闭。时钟统一为北京时间，方位角自北向东计。</p>
 <p>日间天光经过压缩，以便观察恒星。几何高度角未计折射。地球是观测平台，可在搜索中查看日心位置。</p>
 <h3>数据来源与许可</h3>
 <p><a href="https://github.com/astronexus/ATHYG-Database/tree/e7ee3a737a17d84530e0012b77492f412e0e02c0">AT-HYG 3.2</a> · <a href="https://github.com/astronexus/HYG-Database/tree/main/hyg/CURRENT">HYG 4.1</a><br>David Nash / Astronexus，按 HIP 匹配、筛选及分块。<a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a></p>
 <p><a href="https://github.com/Stellarium/stellarium/tree/master/skycultures">Stellarium 天区文化</a><br>现代星座由 Stellarium 团队整理，中国星官由 Karrie Berglund、Sun Shuwei等整理。提取星名和连线，补充中文译名。<a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a></p>
 <p><a href="https://alasky.cds.unistra.fr/2MASS/Color/properties">2MASS 近红外 J/H/K HiPS</a><br>UMass 与 IPAC/Caltech，NASA 和 NSF 资助。CDS 的 A. Oberto 与 T. Boch 制作，© CNRS/Unistra，<a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</a>。显示时调整亮度与色调。</p>
 <p><a href="https://maia.usno.navy.mil/">USNO / IERS finals2000A</a> 地球定向参数，Distribution Statement A，允许公开分发。</p>
 <p>星图代码及 <a href="https://github.com/cosinekitty/astronomy">Astronomy Engine</a> 使用 MIT 许可。图标来自 <a href="https://lucide.dev/license">Lucide</a>（ISC / MIT）。</p></div>`,
 )}
 <section hidden id="results" class="panel glass"></section>
 <section hidden id="card" class="panel glass"><header><div><small id="type"></small><h2 id="name"></h2></div><button class="close" aria-label="关闭">${icon('X', 18)}</button></header><div id="rows"></div><button class="primary" id="follow"></button></section>
 <section hidden id="link" class="panel glass"><header>分享当前星空<button class="close" aria-label="关闭">${icon('X', 18)}</button></header><input readonly id="url" aria-label="分享链接"></section>`
}
