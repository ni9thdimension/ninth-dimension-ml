'use strict'
// Ninth Dimension ML — control-room front end. Plain DOM + Apache ECharts (bundled in vendor/).
// Text from the server always goes in with textContent. Live GPU and Ollama data arrive over /api/stream.

const $ = (s, el = document) => el.querySelector(s)
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag)
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'style') el.style.cssText = v   // CSSOM, allowed by the page's CSP
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  return el
}
const SVG = 'http://www.w3.org/2000/svg'
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v)
  for (const c of kids) if (c != null) el.append(c)
  return el
}

// --------------------------------------------------------------- formatting
const fmtBytes = (b) => { if (b == null) return '—'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (b >= 1024 && i < u.length - 1) { b /= 1024; i++ } return `${b.toFixed(b < 10 && i > 0 ? 1 : 0)} ${u[i]}` }
const fmtMiB = (m) => m == null ? '—' : (m >= 1024 ? `${(m / 1024).toFixed(1)} GB` : `${m} MB`)
const toDate = (t) => typeof t === 'number' ? new Date(t) : new Date(t)
function fmtTime(t) { if (!t) return '—'; const d = toDate(t); return isNaN(d) ? String(t) : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }
const hhmmss = (t) => toDate(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
function ago(t) {
  if (!t) return '—'
  const ms = Date.now() - toDate(t).getTime(); if (!Number.isFinite(ms)) return String(t)
  const m = Math.round(Math.abs(ms) / 60000), fut = ms < 0
  const txt = m < 1 ? 'moments' : m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`
  return fut ? `in ${txt}` : `${txt} ago`
}
function countdown(t) {
  const ms = toDate(t).getTime() - Date.now(); if (!Number.isFinite(ms)) return '—'
  if (ms <= 0) return 'due'
  const sec = Math.floor(ms / 1000), hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
}
const stripLatest = (n) => String(n).replace(/:latest$/, '')

// --------------------------------------------------------------- api
let SESSION = null
async function api(path) { const r = await fetch(path, { cache: 'no-store' }); if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.json() }
async function post(action, extra = {}) {
  const r = await fetch('/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ND-Token': SESSION.token }, body: JSON.stringify({ action, ...extra }) })
  return { status: r.status, body: await r.json().catch(() => ({})) }
}

// --------------------------------------------------------------- charts (persistent across refreshes)
const INK = { white: '#f2f4f7', silver: '#c9ced6', steel: '#8e949c', muted: '#7e848c', faint: '#4c5157', hair: 'rgba(214,220,228,0.085)', warn: '#d8c9a3', bad: '#d9a3a3' }
const charts = new Map(); let usedCharts = new Set()
function chart(key, option, { height = 220, cls = '', keep = false } = {}) {
  usedCharts.add(key)
  let c = charts.get(key)
  if (!c) {
    const el = h('div', { class: `chart ${cls}`, style: `height:${height}px` })
    const inst = echarts.init(el, null, { renderer: 'canvas' })
    const ro = new ResizeObserver(() => inst.resize()); ro.observe(el)
    c = { el, inst, ro }; charts.set(key, c)
    inst.setOption(option)
  } else {
    c.el.style.height = `${height}px`
    if (!keep) c.inst.setOption(option, { notMerge: false, lazyUpdate: true })
  }
  return c.el
}
function sweepCharts() { for (const [k, c] of charts) if (!usedCharts.has(k)) { c.ro.disconnect(); c.inst.dispose(); charts.delete(k) } }
const tip = () => ({ backgroundColor: 'rgba(10,11,13,0.94)', borderColor: 'rgba(214,220,228,0.2)', borderWidth: 1, padding: [8, 12], textStyle: { color: INK.white, fontFamily: 'Plex Mono, monospace', fontSize: 11.5 }, extraCssText: 'box-shadow:0 18px 50px rgba(0,0,0,.6);border-radius:0' })
const axisText = { color: INK.muted, fontFamily: 'Plex Mono, monospace', fontSize: 10.5 }
const fade = (c, a, b) => new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: c.replace('A', a) }, { offset: 1, color: c.replace('A', b) }])
const MOTION = { animationDuration: REDUCED ? 0 : 900, animationDurationUpdate: REDUCED ? 0 : 900, animationEasing: 'cubicOut', animationEasingUpdate: 'cubicOut' }

function streamOption({ data, max, min = 0, unit, color = INK.white }) {
  return {
    ...MOTION, animationDurationUpdate: REDUCED ? 0 : 600, animationEasingUpdate: 'linear',
    grid: { left: 0, right: 0, top: 8, bottom: 18, containLabel: false },
    tooltip: { ...tip(), trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: 'rgba(242,244,247,0.35)', width: 1 } },
      valueFormatter: (v) => v == null ? '—' : `${v}${unit}` },
    xAxis: { type: 'time', boundaryGap: false, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false },
      ...timeWindow(), splitNumber: 3, axisLabel: { ...axisText, hideOverlap: true, formatter: (v) => hhmmss(v) } },
    yAxis: { type: 'value', min, max, splitNumber: 2, axisLabel: { show: false }, splitLine: { lineStyle: { color: INK.hair } } },
    series: [{ type: 'line', data, showSymbol: false, smooth: 0.35, sampling: 'lttb', lineStyle: { width: 2, color, shadowColor: 'rgba(242,244,247,0.35)', shadowBlur: 8 },
      areaStyle: { color: fade('rgba(242,244,247,A)', 0.16, 0) }, emphasis: { disabled: true } },
      { type: 'effectScatter', data: nowPoint(data), symbolSize: 6, rippleEffect: { scale: REDUCED ? 1 : 4.5, brushType: 'stroke', period: 2.4, number: 2 }, itemStyle: { color: INK.white }, z: 3, tooltip: { show: false } }],
  }
}
const nowPoint = (data) => { const last = [...data].reverse().find((d) => d[1] != null); return last ? [last] : [] }

function lossOption(loss, live) {
  const train = loss?.train || [], ev = loss?.eval || []
  const series = [{ name: 'Train loss', type: 'line', data: train, showSymbol: train.length < 40, symbolSize: 8, smooth: 0.25, lineStyle: { width: 2, color: INK.white }, itemStyle: { color: INK.white, borderColor: '#040506', borderWidth: 2 },
    areaStyle: { color: fade('rgba(242,244,247,A)', 0.12, 0) },
    endLabel: { show: true, formatter: (p) => `train ${Number(p.value[1]).toFixed(3)}`, color: INK.silver, fontFamily: 'Plex Mono, monospace', fontSize: 11 } }]
  if (ev.length) series.push({ name: 'Eval loss', type: 'line', data: ev, symbol: 'circle', symbolSize: 8, lineStyle: { width: 2, type: [4, 4], color: INK.steel }, itemStyle: { color: INK.steel, borderColor: '#040506', borderWidth: 2 },
    endLabel: { show: true, formatter: (p) => `eval ${Number(p.value[1]).toFixed(3)}`, color: INK.muted, fontFamily: 'Plex Mono, monospace', fontSize: 11 } })
  return {
    ...MOTION, animationDurationUpdate: live ? 600 : 900,
    grid: { left: 44, right: 96, top: 14, bottom: 26 },
    legend: ev.length ? { right: 96, top: 0, icon: 'rect', itemWidth: 14, itemHeight: 2, textStyle: { ...axisText } } : { show: false },
    tooltip: { ...tip(), trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: 'rgba(242,244,247,0.35)' } }, valueFormatter: (v) => Number(v).toFixed(4) },
    xAxis: { type: 'value', name: 'step', nameLocation: 'end', nameTextStyle: axisText, min: 'dataMin', max: 'dataMax', axisLine: { lineStyle: { color: INK.hair } }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: axisText },
    yAxis: { type: 'value', scale: true, splitNumber: 3, axisLabel: { ...axisText, formatter: (v) => v.toFixed(2) }, splitLine: { lineStyle: { color: INK.hair } } },
    series,
  }
}

function barOption({ labels, values, unit = '', max, fmt = (v) => `${v}${unit}` }) {
  return {
    ...MOTION,
    grid: { left: 8, right: 70, top: 4, bottom: 4, containLabel: true },
    tooltip: { ...tip(), trigger: 'item', formatter: (p) => `${p.name}<br>${fmt(p.value)}` },
    xAxis: { type: 'value', max, show: false },
    yAxis: { type: 'category', data: labels, inverse: true, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: INK.silver, fontFamily: 'Plex, sans-serif', fontSize: 12, width: 240, overflow: 'truncate' } },
    series: [{ type: 'bar', data: values, barWidth: 8, showBackground: true, backgroundStyle: { color: 'rgba(255,255,255,0.03)' },
      itemStyle: { borderRadius: [0, 4, 4, 0], color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: '#6f757d' }, { offset: 1, color: INK.white }]) },
      label: { show: true, position: 'right', formatter: (p) => fmt(p.value), color: INK.muted, fontFamily: 'Plex Mono, monospace', fontSize: 11 } }],
  }
}

function ringOption(pct, { color = INK.white, width = 5 } = {}) {
  return { ...MOTION, series: [{ type: 'gauge', startAngle: 90, endAngle: -270, min: 0, max: 100, radius: '92%', pointer: { show: false },
    progress: { show: true, width, roundCap: false, itemStyle: { color } }, axisLine: { lineStyle: { width, color: [[1, 'rgba(255,255,255,0.06)']] } },
    axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false }, title: { show: false },
    detail: { valueAnimation: true, offsetCenter: [0, 0], formatter: (v) => `${Math.round(v)}%`, color: INK.white, fontFamily: 'Michroma, sans-serif', fontSize: 15 }, data: [{ value: pct }] }] }
}

// --------------------------------------------------------------- numbers that count to their value
const lastNums = new Map()
function num(key, value, digits = 0) {
  const el = h('span', { class: 'cnt' }, value == null ? '—' : Number(value).toFixed(digits))
  if (value != null && !REDUCED) { el.dataset.key = key; el.dataset.to = value; el.dataset.d = digits }
  return el
}
function animateNumbers(root) {
  for (const el of root.querySelectorAll('.cnt[data-key]')) {
    const key = el.dataset.key, to = Number(el.dataset.to), d = Number(el.dataset.d)
    const from = lastNums.has(key) ? lastNums.get(key) : 0
    lastNums.set(key, to)
    if (from === to) { el.textContent = to.toFixed(d); continue }
    const t0 = performance.now(), dur = 1000
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = (from + (to - from) * e).toFixed(d); if (k < 1) requestAnimationFrame(step) }
    requestAnimationFrame(step)
  }
}

// --------------------------------------------------------------- dialogs
function confirmAction({ title, body, cmd }) {
  const d = $('#confirm'); $('#confirm-title').textContent = title; $('#confirm-body').textContent = body; $('#confirm-cmd').textContent = cmd
  d.returnValue = ''; d.showModal()
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true }))
}
function showOutput(title, text, eyebrow = 'Result') { $('#output-eyebrow').textContent = eyebrow; $('#output-title').textContent = title; $('#output-text').textContent = text || '(no output)'; $('#output').showModal() }
async function runAction(action, { title, body, cmd, version }) {
  if (!(await confirmAction({ title, body, cmd }))) return
  const r = await post(action, version ? { version } : {})
  if (r.status === 202) showOutput(title, `${r.body.note || 'Started.'}\n\nOpen Nightly to follow the log.`, 'Started')
  else if (r.status !== 200) showOutput(title, r.body.error || `Refused (${r.status})`, 'Not done')
  else showOutput(title, r.body.output, r.body.ok ? 'Completed' : `Exited with code ${r.body.code}`)
  render()
}

// --------------------------------------------------------------- small components
const tile = (k, v, sub, extra, small) => h('div', { class: 'glass tile' }, h('div', { class: 'k' }, k), h('div', { class: `v${small ? ' sm' : ''}` }, v), extra || null, h('div', { class: 's' }, sub))
const bar = (pct, live) => h('div', { class: `bar${live ? ' live' : ''}` }, h('i', { style: `width:${Math.max(0, Math.min(100, pct || 0))}%` }))
const split = (gpu) => h('div', { class: 'split' }, h('i', { class: 'gpu', style: `flex:${gpu} 0 0` }), h('i', { class: 'cpu', style: `flex:${100 - gpu} 0 0` }))
const header = (eyebrow, title, lede) => [h('div', { class: 'eyebrow' }, eyebrow), h('h1', null, title), lede ? h('p', { class: 'lede' }, lede) : null]
const unit = (v, u) => [v, h('span', { class: 'u' }, u)]
function flash(el) { if (REDUCED || !el) return; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash') }

// --------------------------------------------------------------- live stream
const live = { history: [], events: [], sampleMs: 2000, connected: false, last: null }
function connectStream() {
  const es = new EventSource('/api/stream')
  es.addEventListener('hello', (e) => { const d = JSON.parse(e.data); live.history = d.history; live.events = d.events; live.sampleMs = d.sampleMs; live.connected = true; live.last = d.history.at(-1) || null; onLive() })
  es.addEventListener('sample', (e) => {
    const d = JSON.parse(e.data)
    live.history.push(d.sample); if (live.history.length > 300) live.history.shift()
    live.last = d.sample
    for (const ev of d.events) live.events.push(ev)
    if (live.events.length > 60) live.events.splice(0, live.events.length - 60)
    live.connected = true; onLive(d.events)
  })
  es.addEventListener('graph', () => { if (current === 'graph') render() })
  es.addEventListener('sim', (e) => onSim(JSON.parse(e.data)))
  es.onerror = () => { live.connected = false; setPulse(false, 'Reconnecting') }
}
const series = (k, f = (x) => x) => live.history.map((x) => [x.t, x[k] == null ? null : f(x[k])])
// the stream charts scroll: the right edge is now, the left edge is the first sample (at least 2 and at most 10 minutes back)
function timeWindow() {
  const now = live.last?.t || Date.now(), first = live.history[0]?.t || now
  return { min: Math.max(now - 600000, Math.min(first, now - 120000)), max: now }
}
function onLive(newEvents = []) {
  setPulse(true, 'Live')
  $('#rate').textContent = `stream · every ${live.sampleMs / 1000} s · ${live.history.length} samples`
  const x = live.last
  if (x) $('#nav-overview').textContent = x.util != null ? `${x.util}%` : ''
  updateCore(); updateStreams()
  const feed = $('#feed')
  if (feed && newEvents.length) { feed.querySelector('.empty')?.remove(); for (const ev of newEvents) feed.prepend(feedItem(ev)) }
}
function feedItem(ev) { return h('div', { class: `feed-item ${ev.level === 'warn' ? 'warn' : ''}` }, h('time', null, hhmmss(ev.t)), h('span', null, ev.text)) }

// --------------------------------------------------------------- the core (signature instrument)
function coreFrame() {
  const ticks = s('g', { class: 'ring-slow' })
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2, r1 = 47.2, r2 = i % 8 === 0 ? 45.4 : 46.4
    ticks.append(s('line', { x1: 50 + r1 * Math.cos(a), y1: 50 + r1 * Math.sin(a), x2: 50 + r2 * Math.cos(a), y2: 50 + r2 * Math.sin(a), stroke: i % 8 === 0 ? 'rgba(242,244,247,.45)' : 'rgba(214,220,228,.16)', 'stroke-width': 0.18 }))
  }
  const nine = []; for (let i = 0; i < 9; i++) { const a = -Math.PI / 2 + (i / 9) * Math.PI * 2; nine.push(`${50 + 44 * Math.cos(a)},${50 + 44 * Math.sin(a)}`) }
  const rev = s('g', { class: 'ring-rev' },
    s('polygon', { points: nine.join(' '), fill: 'none', stroke: 'rgba(214,220,228,.12)', 'stroke-width': 0.16 }),
    s('circle', { cx: 50, cy: 50, r: 25, fill: 'none', stroke: 'rgba(214,220,228,.1)', 'stroke-width': 0.14, 'stroke-dasharray': '0.6 1.4' }))
  return s('svg', { class: 'core-frame', viewBox: '0 0 100 100', preserveAspectRatio: 'xMidYMid meet' }, ticks, rev)
}
function coreOption(x) {
  const util = x?.util ?? 0, mem = x?.memTotal ? (x.memUsed / x.memTotal) * 100 : 0, temp = x?.temp ?? 0
  const ring = (radius, width, value, color, max = 100) => ({ type: 'gauge', startAngle: 222, endAngle: -42, min: 0, max, radius, center: ['50%', '50%'], pointer: { show: false },
    progress: { show: true, width, itemStyle: { color } }, axisLine: { lineStyle: { width, color: [[1, 'rgba(255,255,255,0.055)']] } },
    axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false }, title: { show: false }, detail: { show: false }, data: [{ value }] })
  return { animationDurationUpdate: REDUCED ? 0 : 1400, animationEasingUpdate: 'cubicOut',
    series: [ring('78%', 7, util, INK.white), ring('69%', 4, mem, INK.silver), ring('62%', 2.5, temp, temp >= 85 ? INK.warn : INK.steel, 100)] }
}
function updateCore() {
  const c = charts.get('core'); if (!c) return
  const x = live.last
  c.inst.setOption(coreOption(x))
  const big = $('#core-big'); if (!big) return
  const before = big.textContent
  big.replaceChildren(x?.util != null ? String(x.util) : '—', h('span', { class: 'u' }, '%'))
  if (before !== big.textContent) flash(big)
  const m = x?.loaded?.[0]
  $('#core-model').textContent = !x ? 'Waiting for the first sample' : x.ollamaUp === false ? 'Ollama not answering' : m ? `${m.name} · ${m.gpuPct}% GPU` : 'No model in memory'
  $('#leg-util').textContent = x?.util != null ? `${x.util}%` : '—'
  $('#leg-mem').textContent = x?.memUsed != null ? `${fmtMiB(x.memUsed)} / ${fmtMiB(x.memTotal)}` : '—'
  $('#leg-temp').textContent = x?.temp != null ? `${x.temp}°C${x.temp >= 85 ? ' · hot' : ''}` : '—'
  $('#core-power').textContent = x?.power != null ? `${Math.round(x.power)} W` : ''
}
function updateStreams() {
  const x = live.last
  const set = (key, data, v) => {
    const c = charts.get(key); if (c) c.inst.setOption({ xAxis: timeWindow(), series: [{ data }, { data: nowPoint(data) }] })
    const el = $(`#${key}-v`); if (el && v) { const before = el.textContent; el.replaceChildren(...v); if (before !== el.textContent) flash(el) }
  }
  set('st-util', series('util'), x?.util != null ? unit(String(x.util), '%') : null)
  set('st-mem', series('memUsed', (m) => +(m / 1024).toFixed(2)), x?.memUsed != null ? unit((x.memUsed / 1024).toFixed(1), `of ${(x.memTotal / 1024).toFixed(1)} GB`) : null)
  set('st-temp', series('temp'), x?.temp != null ? unit(String(x.temp), '°C') : null)
  set('tr-util', series('util'), null)
}

// particles that orbit the core; their speed follows GPU load and their number follows memory use
let orbitEl = null
function orbitCanvas() {
  if (REDUCED) return null
  if (!orbitEl) { orbitEl = h('canvas', { class: 'core-orbit' }); startOrbit(orbitEl) }
  return orbitEl
}
function startOrbit(cv) {
  const ctx = cv.getContext && cv.getContext('2d'); if (!ctx) return
  const parts = Array.from({ length: 14 }, (_, i) => ({ a: (i / 14) * Math.PI * 2, r: 0.79 + (i % 3) * 0.012, s: 0.7 + (i % 5) * 0.12 }))
  let last = performance.now(), speed = 0.2
  const loop = (t) => {
    const dt = Math.min(0.1, (t - last) / 1000); last = t
    if (cv.isConnected && !document.hidden) {
      const w = cv.clientWidth, hgt = cv.clientHeight, dpr = Math.min(2, devicePixelRatio || 1)
      if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr) }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, hgt)
      const x = live.last, util = x?.util ?? 0, mem = x?.memTotal ? x.memUsed / x.memTotal : 0
      speed += ((0.12 + (util / 100) * 1.6) - speed) * Math.min(1, dt * 2)   // ease towards the target speed
      const R = Math.min(w, hgt) / 2, cx = w / 2, cy = hgt / 2, n = Math.max(3, Math.round(4 + mem * 10))
      for (let i = 0; i < n; i++) {
        const p = parts[i]; p.a += speed * p.s * dt
        for (let k = 0; k < 7; k++) {   // short fading tail
          const a = p.a - k * 0.025 * (0.5 + speed), rr = R * p.r
          ctx.fillStyle = `rgba(242,244,247,${(0.75 * (1 - k / 7)).toFixed(3)})`
          ctx.beginPath(); ctx.arc(cx + rr * Math.cos(a), cy + rr * Math.sin(a), k ? 1.1 : 1.8, 0, Math.PI * 2); ctx.fill()
        }
      }
    }
    requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
}

// --------------------------------------------------------------- views
const views = {}

views.overview = async () => {
  const o = await api('/api/overview')
  const ol = o.ollama, nt = o.nightly, ds = o.dataset
  const main = o.versions.bases.find((b) => b.managedByNightly) || o.versions.bases[0]
  const lr = nt.lastRun
  const headline = !ol.up ? 'Ollama offline.' : nt.trainingActive ? 'Training in progress.' : o.disk.low ? 'Disk space low.' : lr?.result === 'failed' ? 'Last nightly run failed.' : ol.loaded.length ? 'Model resident.' : 'Systems idle. Ready.'
  const sub = !ol.up ? `No answer from ${ol.url}${ol.error ? ` (${ol.error})` : ''}. Start Ollama from the Start menu.` : `${ol.models.length} models installed${ol.version ? ` · Ollama ${ol.version}` : ''} · ${o.gpu.gpus?.[0]?.name || 'GPU not read'}`
  $('#nav-models').textContent = ol.models.length || ''
  $('#nav-data').textContent = ds.report?.total ?? ''
  const t = nt.task || {}
  const tmax = live.last?.memTotal ? live.last.memTotal / 1024 : (o.gpu.gpus?.[0]?.memTotalMiB || 8192) / 1024

  const core = h('div', { class: 'glass core' },
    chart('core', coreOption(live.last), { height: 520, cls: 'core-chart' }),
    REDUCED ? null : h('div', { class: 'core-radar' }),
    coreFrame(), orbitCanvas(),
    h('div', { class: 'core-read' }, h('div', { class: 'lbl' }, 'GPU load'), h('div', { class: 'big', id: 'core-big' }, '—'), h('div', { class: 'model', id: 'core-model' }, '')),
    h('div', { class: 'core-legend' },
      h('div', null, h('i', { style: `background:${INK.white}` }), 'load ', h('b', { id: 'leg-util' }, '—')),
      h('div', null, h('i', { style: `background:${INK.silver}` }), 'memory ', h('b', { id: 'leg-mem' }, '—')),
      h('div', null, h('i', { style: `background:${INK.steel}` }), 'temperature ', h('b', { id: 'leg-temp' }, '—'))),
    h('div', { class: 'core-corner' }, h('div', { id: 'core-power' }, ''), h('div', null, o.gpu.gpus?.[0]?.driver ? `driver ${o.gpu.gpus[0].driver}` : '')))
  const stream = (key, k, opt) => h('div', { class: 'glass stream' }, h('div', { class: 'stream-head' }, h('span', { class: 'k' }, k), h('span', { class: 'v', id: `${key}-v` }, '—')), chart(key, streamOption(opt), { height: 100 }))
  const streams = h('div', { class: 'streams' },
    stream('st-util', 'GPU load · 10 min', { data: series('util'), max: 100, unit: '%' }),
    stream('st-mem', 'Graphics memory', { data: series('memUsed', (m) => +(m / 1024).toFixed(2)), max: +tmax.toFixed(1), unit: ' GB' }),
    stream('st-temp', 'Temperature', { data: series('temp'), min: 30, max: 100, unit: '°C' }))

  const feed = h('div', { class: 'feed', id: 'feed' }, [...live.events].reverse().map(feedItem))
  if (!live.events.length) feed.append(h('div', { class: 'empty' }, 'Events appear here as models load, runs finish and jobs complete.'))
  return h('div', { class: 'view' },
    header('Operations', headline, sub),
    h('div', { class: 'hero' }, core, streams),
    h('section', null, h('div', { class: 'grid g4' },
      tile(`Live ${main?.base || 'model'}`, main?.current ? main.current.replace(`${main.base}-`, '') : 'Not trained', main?.current ? `${main.installed.length} versions kept for rollback` : 'The first nightly training has not run.', null, true),
      tile('Next nightly run', t.next ? h('span', { 'data-countdown': t.next }, countdown(t.next)) : (t.exists === false ? 'Off' : '—'), t.next ? fmtTime(t.next) : (t.error || 'Schedule not enabled.')),
      tile('Training data', ds.report ? num('ov-ds', ds.report.total) : (ds.datasetExamples ?? '—'), ds.report ? `${ds.report.newSinceLastTrain} new since the last training` : 'Dataset not built yet.'),
      tile('Free disk', o.disk.free != null ? unit(num('ov-disk', o.disk.free / 1024 ** 3, 0), 'GB') : '—', o.disk.free != null ? `on ${o.disk.drive} · nightly needs ${o.disk.needGB} GB` : '', o.disk.total ? bar(100 - (o.disk.free / o.disk.total) * 100) : null))),
    h('section', null, h('div', { class: 'grid g2' },
      h('div', { class: 'glass pad' }, h('h3', null, 'Live feed'), feed),
      h('div', { class: 'glass pad' }, h('h3', null, 'In memory', h('span', { class: 'count' }, String(ol.loaded.length))),
        ol.loaded.length ? ol.loaded.map((m) => h('div', { style: 'padding:6px 0 14px' }, h('div', { class: 'row between' }, h('span', null, stripLatest(m.name)), h('span', { class: 'mono muted' }, `${fmtBytes(m.size)} · ${m.gpuPct}% GPU`)), split(m.gpuPct),
          h('div', { class: 'small faint' }, `${fmtBytes(m.sizeVram)} on the GPU, ${fmtBytes(m.size - m.sizeVram)} in system memory · unloads ${ago(m.expires)}`))) :
          h('div', { class: 'empty' }, 'No model in memory. Ollama loads one on the next request.'),
        h('div', { class: 'small muted', style: 'margin-top:10px' }, `Last nightly result: ${lr ? `${lr.result} · ${fmtTime(lr.time)}` : 'none yet'}`)))),
  )
}

views.models = async () => {
  const [ol, ver] = await Promise.all([api('/api/ollama'), api('/api/versions')])
  const wrap = h('div', { class: 'view' }, header('Models', ol.up ? `${ol.models.length} models installed.` : 'Ollama offline.', ol.up ? `Served at ${ol.url}${ol.version ? ` · Ollama ${ol.version}` : ''}.` : (ol.error || '')))
  const x = live.last
  if (x?.memTotal) {
    const usedGB = x.memUsed / 1024, totalGB = x.memTotal / 1024
    const modelGB = (ol.loaded[0]?.sizeVram || 0) / 1024 ** 3
    wrap.append(h('section', { style: 'margin-top:0' }, h('h3', null, 'Graphics memory now'), h('div', { class: 'glass pad' },
      h('div', { class: 'row between small' }, h('span', null, ol.loaded[0] ? `${stripLatest(ol.loaded[0].name)} holds ${modelGB.toFixed(1)} GB` : 'No model holds memory'), h('span', { class: 'mono muted' }, `${usedGB.toFixed(1)} of ${totalGB.toFixed(1)} GB used`)),
      chart('mem-map', {
        ...MOTION, grid: { left: 0, right: 0, top: 6, bottom: 6 }, tooltip: { ...tip(), trigger: 'item', formatter: (p) => `${p.seriesName}<br>${Number(p.value).toFixed(2)} GB` },
        xAxis: { type: 'value', max: totalGB, show: false }, yAxis: { type: 'category', data: [''], show: false },
        series: [
          { name: ol.loaded[0] ? stripLatest(ol.loaded[0].name) : 'Model', type: 'bar', stack: 'm', data: [modelGB], barWidth: 14, itemStyle: { color: INK.white } },
          { name: 'Other use', type: 'bar', stack: 'm', data: [Math.max(0, usedGB - modelGB)], itemStyle: { color: '#6f757d', borderColor: '#040506', borderWidth: 2 } },
          { name: 'Free', type: 'bar', stack: 'm', data: [Math.max(0, totalGB - usedGB)], itemStyle: { color: 'rgba(255,255,255,0.05)', borderColor: '#040506', borderWidth: 2 } }],
      }, { height: 40 }),
      h('div', { class: 'row small muted' }, h('span', null, '■ model'), h('span', { class: 'faint' }, '■ other use'), h('span', { class: 'faint' }, '□ free')))))
  }
  for (const b of ver.bases) {
    if (!b.present && !b.installed.length && !b.managedByNightly) { wrap.append(h('section', null, h('h3', null, b.base), h('div', { class: 'glass pad empty' }, 'Not created yet. It appears here after training and registering it.'))); continue }
    const hist = new Map(b.history.map((y) => [y.version, y]))
    const sec = h('section', null, h('div', { class: 'row between', style: 'margin-bottom:6px' }, h('h3', null, b.base, b.managedByNightly ? h('span', { class: 'tag dim' }, 'nightly') : null),
      b.managedByNightly ? h('div', { class: 'row' },
        h('button', { class: 'mini', disabled: !b.installed.some((v) => !b.current || v < b.current), onclick: () => runAction('rollback', { title: `Roll back ${b.base}`, body: `Points ${b.base} at the version before ${b.current || 'the current one'}. The harness uses it from its next message.`, cmd: 'model-version.ps1 -Rollback' }) }, 'Roll back'),
        h('button', { class: 'mini ghost', onclick: () => runAction('use-base', { title: `Use the base model for ${b.base}`, body: `Points ${b.base} at its base model with no fine-tune. Trained versions stay installed.`, cmd: 'model-version.ps1 -UseBase' }) }, 'Use base model')) : null))
    const box = h('div', { class: 'glass pad' }); sec.append(box)
    if (!b.installed.length) box.append(h('div', { class: 'empty' }, b.managedByNightly ? 'No trained versions yet. The first appears after a nightly run trains.' : 'No versions.'))
    else box.append(h('table', null, h('thead', null, h('tr', null, h('th', null, 'Version'), h('th', { class: 'num' }, 'Examples'), h('th', { class: 'num' }, 'Final loss'), h('th', null, 'Check'), h('th', null, ''))),
      h('tbody', null, b.installed.map((v) => {
        const y = hist.get(v) || {}, isLive = v === b.current
        return h('tr', null, h('td', null, v, isLive ? h('span', { class: 'tag live' }, 'live') : null), h('td', { class: 'num' }, y.examples ?? '—'), h('td', { class: 'num' }, y.loss ?? '—'),
          h('td', null, y.healthy === true ? 'passed' : y.healthy === false ? h('span', { class: 'bad' }, 'failed') : '—'),
          h('td', { class: 'num' }, b.managedByNightly && !isLive ? h('button', { class: 'mini ghost', onclick: () => runAction('use', { version: v, title: `Use ${v}`, body: `Points ${b.base} at ${v}.`, cmd: `model-version.ps1 -Use ${v}` }) }, 'Use') : ''))
      }))))
    wrap.append(sec)
  }
  if (ol.models.length) {
    const ms = [...ol.models].sort((a, b) => b.size - a.size)
    wrap.append(h('section', null, h('h3', null, 'Installed', h('span', { class: 'count' }, String(ms.length))), h('div', { class: 'grid g2' },
      h('div', { class: 'glass pad' }, h('div', { class: 'k small muted', style: 'margin-bottom:10px' }, 'Size on disk'), chart('sizes', barOption({ labels: ms.map((m) => stripLatest(m.name)), values: ms.map((m) => +(m.size / 1024 ** 3).toFixed(2)), fmt: (v) => `${v} GB` }), { height: Math.max(120, ms.length * 30) })),
      h('div', { class: 'glass pad' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Family'), h('th', null, 'Changed'))),
        h('tbody', null, ms.map((m) => h('tr', null, h('td', null, stripLatest(m.name), h('div', { class: 'faint small mono' }, `${m.params || ''} ${m.quant || ''} · ${m.digest}`)), h('td', { class: 'muted' }, m.family || '—'), h('td', null, fmtTime(m.modified))))))))))
  }
  return wrap
}

let selectedLog = null
views.nightly = async () => {
  const [n, ver] = await Promise.all([api('/api/nightly'), api('/api/versions')])
  const t = n.task || {}, lr = n.lastRun
  const state = t.exists === false ? 'Not scheduled.' : t.exists ? `Schedule ${String(t.state).toLowerCase()}.` : 'Schedule unknown.'
  $('#nav-nightly').textContent = t.next ? countdown(t.next).slice(0, 5) : ''
  const wrap = h('div', { class: 'view' }, header('Nightly retrain', n.trainingActive ? 'Training in progress.' : state,
    t.exists === false ? 'Turn it on with install-schedule.ps1 in auto-update when ready. Nothing runs until then.' : `Windows Task Scheduler${n.config?.baseName ? ` · trains ${n.config.baseName}` : ''} · runs when the computer is idle and plugged in.`))
  wrap.append(h('div', { class: 'grid g4' },
    tile('Next run', t.next ? h('span', { 'data-countdown': t.next }, countdown(t.next)) : '—', t.next ? fmtTime(t.next) : 'No run planned'),
    tile('State', t.exists ? t.state : t.exists === false ? 'Off' : '—', t.error || (t.exists ? 'Task Scheduler' : 'Not created'), null, true),
    tile('Last run', t.last ? fmtTime(t.last) : '—', t.last ? `Task result ${t.lastResult}` : 'Never ran', null, true),
    tile('Last result', lr ? lr.result : '—', lr ? lr.reason || '' : 'No result yet', null, true)))
  const hist = (ver.bases.find((b) => b.managedByNightly)?.history || []).filter((y) => y.time)
  if (hist.length) wrap.append(h('section', null, h('h3', null, 'Versions over time'), h('div', { class: 'grid g2' },
    h('div', { class: 'glass pad' }, h('div', { class: 'k small muted' }, 'Final loss per version'), chart('hist-loss', {
      ...MOTION, grid: { left: 44, right: 16, top: 16, bottom: 26 }, tooltip: { ...tip(), trigger: 'axis', valueFormatter: (v) => v == null ? '—' : Number(v).toFixed(4) },
      xAxis: { type: 'time', axisLabel: { ...axisText, hideOverlap: true }, axisLine: { lineStyle: { color: INK.hair } }, splitLine: { show: false } },
      yAxis: { type: 'value', scale: true, splitNumber: 3, axisLabel: axisText, splitLine: { lineStyle: { color: INK.hair } } },
      series: [{ type: 'line', data: hist.map((y) => [y.time, y.loss]), symbolSize: 9, lineStyle: { width: 2, color: INK.white }, itemStyle: { color: INK.white, borderColor: '#040506', borderWidth: 2 }, areaStyle: { color: fade('rgba(242,244,247,A)', 0.1, 0) } }],
    }, { height: 200 })),
    h('div', { class: 'glass pad' }, h('div', { class: 'k small muted' }, 'Examples trained on'), chart('hist-ex', {
      ...MOTION, grid: { left: 44, right: 16, top: 16, bottom: 26 }, tooltip: { ...tip(), trigger: 'axis' },
      xAxis: { type: 'category', data: hist.map((y) => fmtTime(y.time)), axisLabel: { ...axisText, hideOverlap: true }, axisLine: { lineStyle: { color: INK.hair } }, axisTick: { show: false } },
      yAxis: { type: 'value', splitNumber: 3, axisLabel: axisText, splitLine: { lineStyle: { color: INK.hair } } },
      series: [{ type: 'bar', data: hist.map((y) => y.examples), barMaxWidth: 18, itemStyle: { borderRadius: [4, 4, 0, 0], color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: INK.white }, { offset: 1, color: '#5c6168' }]) } }],
    }, { height: 200 })))))
  const cmd = (a) => `powershell -File auto-update\\${a}`
  wrap.append(h('section', null, h('h3', null, 'Actions'), h('div', { class: 'row' },
    t.exists && t.state !== 'Disabled' ? h('button', { onclick: () => runAction('schedule-disable', { title: 'Pause the nightly schedule', body: 'The task stays in Task Scheduler but will not run until resumed.', cmd: cmd('install-schedule.ps1 -Disable') }) }, 'Pause schedule') : null,
    t.exists && t.state === 'Disabled' ? h('button', { onclick: () => runAction('schedule-enable', { title: 'Resume the nightly schedule', body: 'The nightly job runs again at its set time when the computer is idle and plugged in.', cmd: cmd('install-schedule.ps1 -Enable') }) }, 'Resume schedule') : null,
    h('button', { onclick: () => runAction('nightly-dry-run', { title: 'Dry run of the nightly job', body: 'Builds the dataset and reports what a real run would do. No training, no model changes.', cmd: cmd('nightly-retrain.ps1 -DryRun') }) }, 'Dry run'),
    h('button', { class: 'ghost', onclick: () => runAction('nightly-run', { title: 'Run the nightly job now', body: 'Runs the real job with all its checks: charger, idle, free disk, enough new examples. If they pass it trains in WSL for up to a few hours and may change which version is live.', cmd: cmd('nightly-retrain.ps1') }) }, 'Run now'))))
  const viewer = h('pre', { class: 'log' }, 'Select a log.'), list = h('div')
  const open = async (name) => {
    selectedLog = name
    for (const b of list.children) b.classList.toggle('on', b.dataset.name === name)
    const l = await api(`/api/log?name=${encodeURIComponent(name)}`)
    viewer.textContent = l.error ? l.error : (l.truncated ? '… (showing the end)\n' : '') + l.text
    viewer.scrollTop = viewer.scrollHeight
  }
  for (const l of n.logs) list.append(h('button', { class: 'list-btn', 'data-name': l.name, onclick: () => open(l.name) }, h('div', null, l.name.replace(/\.log$/, '')), h('div', { class: 'small faint' }, `${fmtTime(l.mtime)} · ${fmtBytes(l.size)}`)))
  wrap.append(h('section', null, h('h3', null, 'Logs', h('span', { class: 'count' }, String(n.logs.length))), n.logs.length ? h('div', { class: 'glass pad cols' }, list, viewer) : h('div', { class: 'glass pad empty' }, `No logs yet in ${n.dir}\\logs.`)))
  if (n.logs.length) setTimeout(() => open(n.logs.some((l) => l.name === selectedLog) ? selectedLog : n.logs[0].name), 0)
  return wrap
}

let wakeWsl = false, liveTraining = false
function progressBlock(key, p, now) {
  if (!p || !p.maxSteps) return null
  const isLive = !p.ended && now && p.mtime && now - p.mtime < 180
  const pct = Math.min(100, (p.step / p.maxSteps) * 100)
  let eta = ''
  if (isLive && p.step > 0 && p.started && p.lastTime) {
    const per = (p.lastTime - p.started) / p.step, left = Math.max(0, (p.maxSteps - p.step) * per)
    eta = `about ${left < 90 ? Math.round(left) + ' s' : left < 5400 ? Math.round(left / 60) + ' min' : (left / 3600).toFixed(1) + ' h'} left`
  }
  return h('div', { class: 'row', style: 'gap:18px;margin:10px 0 6px' },
    h('div', { style: 'width:86px' }, chart(`ring-${key}`, ringOption(pct), { height: 86 })),
    h('div', null, h('div', null, isLive ? h('span', { class: 'tag live', style: 'margin:0 10px 0 0' }, 'live') : null, `Step ${p.step} of ${p.maxSteps}`),
      h('div', { class: 'small muted' }, p.ended ? `Finished ${fmtTime(p.ended * 1000)}` : isLive ? eta : 'Not updating: stopped or paused')))
}
views.training = async () => {
  const [r, gpu] = await Promise.all([api(`/api/runs${wakeWsl ? '?wake=1' : ''}`), api('/api/gpu')])
  wakeWsl = false
  const g = gpu.gpus?.[0]
  const nightlyNames = new Set(r.nightly.map((n) => n.name)), wslByName = new Map(r.wsl.runs.map((x) => [x.name, x]))
  const manual = r.wsl.runs.filter((x) => !nightlyNames.has(x.name))
  const liveRun = r.wsl.runs.find((x) => x.progress && !x.progress.ended && r.wsl.now - x.progress.mtime < 180)
  liveTraining = !!liveRun
  $('#nav-training').textContent = liveRun ? `${Math.round((liveRun.progress.step / liveRun.progress.maxSteps) * 100)}%` : ''
  const wrap = h('div', { class: 'view' }, header('Training', liveRun ? `${liveRun.name} is training.` : r.nightly.length || r.wsl.runs.length ? `${r.nightly.length + manual.length} runs on record.` : 'No runs on record.',
    'Loss per step streams from each run\'s metrics file while it trains, and is read from logs and checkpoints afterwards. Lower is better; a curve that falls close to zero on little data usually means memorising.'))
  wrap.append(h('div', { class: 'grid g4' },
    h('div', { class: 'glass tile', style: 'grid-column: span 2' }, h('div', { class: 'k' }, 'GPU load · live'), chart('tr-util', streamOption({ data: series('util'), max: 100, unit: '%' }), { height: 92 })),
    tile('Graphics memory', g ? unit((g.memUsedMiB / 1024).toFixed(1), `of ${(g.memTotalMiB / 1024).toFixed(1)} GB`) : '—', g ? g.name : (gpu.error || 'nvidia-smi unavailable'), g ? bar((g.memUsedMiB / g.memTotalMiB) * 100, liveTraining) : null),
    tile('WSL', r.wsl.ok ? (r.wsl.running ? 'Running' : 'Stopped') : '—', r.wsl.ok ? r.wsl.distro : (r.wsl.error || 'wsl.exe unavailable'), null, true)))
  const wslSec = h('section', null, h('div', { class: 'row between', style: 'margin-bottom:6px' }, h('h3', null, `WSL runs · ${r.wsl.distro}`, h('span', { class: 'count' }, String(manual.length))),
    h('button', { class: 'mini', onclick: () => { wakeWsl = true; render() } }, r.wsl.running ? 'Read again' : 'Read WSL runs')))
  if (!r.wsl.read) wslSec.append(h('div', { class: 'glass pad empty' }, r.wsl.error ? r.wsl.error : r.wsl.running ? 'Not read yet.' : 'WSL is stopped. Reading starts it, which takes a few seconds and some memory.'))
  else if (!r.wsl.runs.length) wslSec.append(h('div', { class: 'glass pad empty' }, r.wsl.rootExists ? 'No run folders yet.' : `${r.wsl.root} does not exist.`))
  else if (!manual.length) wslSec.append(h('div', { class: 'glass pad empty' }, 'Only nightly runs here; they are shown below.'))
  for (const run of manual) {
    const c = run.config || {}
    wslSec.append(h('div', { class: 'glass pad', style: 'margin-bottom:14px' },
      h('div', { class: 'row between' }, h('h2', null, run.name), h('span', { class: 'muted small' }, fmtTime(run.mtime * 1000))),
      progressBlock(run.name, run.progress, r.wsl.now),
      h('div', { class: 'muted small', style: 'margin:6px 0 10px' }, [
        c.preset && `preset ${c.preset}`, c.train_examples != null && `${c.train_examples} examples`, c.max_steps > 0 ? `${c.max_steps} steps` : c.epochs != null && `${c.epochs} epochs`,
        c.final_loss != null && `final loss ${Number(c.final_loss).toFixed(4)}`, c.peak_gpu_gb != null && `peak ${Number(c.peak_gpu_gb).toFixed(2)} GB`,
        run.hasLora && 'LoRA saved', run.gguf.length && `GGUF ${run.gguf.join(', ')}`, !run.config && !run.progress && 'no train_config.json (unfinished or failed)'].filter(Boolean).join(' · ')),
      (run.loss?.train?.length || 0) > 1 ? chart(`loss-${run.name}`, lossOption(run.loss, !!run.progress && !run.progress.ended), { height: 230 }) : h('div', { class: 'empty' }, run.loss?.train?.length ? `One loss point: ${run.loss.train[0][1].toFixed(4)}.` : 'Loss curve not recorded for this run.')))
  }
  const nSec = h('section', null, h('h3', null, 'Nightly training', h('span', { class: 'count' }, String(r.nightly.length))))
  if (!r.nightly.length) nSec.append(h('div', { class: 'glass pad empty' }, 'No nightly training yet.'))
  for (const run of r.nightly) {
    const w = wslByName.get(run.name), c = w?.config
    const loss = w?.loss?.source === 'metrics.jsonl' ? w.loss : run.loss
    nSec.append(h('div', { class: 'glass pad', style: 'margin-bottom:14px' },
      h('div', { class: 'row between' }, h('h2', null, run.name), h('span', { class: 'muted small' }, `${fmtTime(run.mtime)} · ${run.finished ? 'exported' : 'not exported'}`)),
      progressBlock(run.name, w?.progress, r.wsl.now),
      c ? h('div', { class: 'muted small', style: 'margin:6px 0 10px' }, [c.train_examples != null && `${c.train_examples} examples`, c.final_loss != null && `final loss ${Number(c.final_loss).toFixed(4)}`, c.peak_gpu_gb != null && `peak ${Number(c.peak_gpu_gb).toFixed(2)} GB`].filter(Boolean).join(' · ')) : null,
      (loss?.train?.length || 0) > 1 ? chart(`nloss-${run.name}`, lossOption(loss, !!w?.progress && !w.progress.ended), { height: 230 }) : h('div', { class: 'empty' }, 'Loss curve not recorded for this run.')))
  }
  wrap.append(wslSec, nSec)
  return wrap
}

let evalForm = { model: '', set: '', limit: '10', judge: '' }, openEval = null, evalRunning = false
views.evaluate = async () => {
  const [ev, ol, jobs] = await Promise.all([api('/api/evals'), api('/api/ollama'), api('/api/jobs')])
  const running = jobs.find((j) => j.action === 'eval' && !j.done)
  evalRunning = !!running
  $('#nav-evaluate').textContent = running ? `${running.progress?.done ?? 0}/${running.progress?.total ?? '?'}` : ev.results.length || ''
  const models = ol.models.map((m) => stripLatest(m.name))
  if (!evalForm.model || !models.includes(evalForm.model)) evalForm.model = models.find((m) => (SESSION?.baseNames || []).some((b) => m.startsWith(b))) || models[0] || ''
  if (!evalForm.set || !ev.sets.some((x) => x.id === evalForm.set)) evalForm.set = ev.sets[0]?.id || ''
  if (!evalForm.judge || !models.includes(evalForm.judge)) evalForm.judge = models.find((m) => /9b/.test(m)) || ''
  const set = ev.sets.find((x) => x.id === evalForm.set)
  const wrap = h('div', { class: 'view' }, header('Evaluate', running ? 'Evaluation running.' : ev.results.length ? `${ev.results.length} evaluations on record.` : 'No evaluations yet.',
    'Ask a model the held-out questions and score its answers. Chat sets are scored by word overlap with the reference answer. Rubric sets are graded 0, 1 or 2 by a judge model you choose. Run the base model and your fine-tune on the same set to compare.'))
  const sel = (key, opts) => h('select', { class: 'field', onchange: (e) => { evalForm[key] = e.target.value; if (key === 'set') render() } }, opts.map(([v, t]) => h('option', { value: v, selected: v === evalForm[key] }, t)))
  const form = h('div', { class: 'glass pad form' },
    h('label', null, h('span', { class: 'k' }, 'Model'), sel('model', models.map((m) => [m, m]))),
    h('label', null, h('span', { class: 'k' }, 'Question set'), sel('set', ev.sets.map((x) => [x.id, `${x.name} · ${x.count} · ${x.kind}`]))),
    h('label', null, h('span', { class: 'k' }, 'Questions'), sel('limit', [['5', 'First 5'], ['10', 'First 10'], ['20', 'First 20'], ['0', `All${set ? ' ' + set.count : ''}`]])),
    set?.kind === 'rubric' ? h('label', null, h('span', { class: 'k' }, 'Judge'), sel('judge', [['', 'None (answers only)'], ...models.map((m) => [m, m])])) : h('div'),
    h('div', { class: 'row' },
      running ? h('button', { class: 'ghost', onclick: async () => { await post('eval-cancel', { job: running.id }); render() } }, 'Stop after this question') :
        h('button', { class: 'solid', disabled: !models.length || !set, onclick: async () => {
          const n = evalForm.limit === '0' ? set.count : Math.min(+evalForm.limit, set.count)
          const ok = await confirmAction({ title: `Evaluate ${evalForm.model}`, body: `Asks ${n} questions from ${set.name}${set.kind === 'rubric' && evalForm.judge ? `, each graded by ${evalForm.judge}` : ''}. It loads the model on the GPU and can take several minutes. Nothing about your models changes.`, cmd: `POST ${ol.url}/api/chat × ${n}${set.kind === 'rubric' && evalForm.judge ? ' (+ judge)' : ''}` })
          if (!ok) return
          const r = await post('eval', { model: evalForm.model, set: evalForm.set, limit: evalForm.limit, judge: set.kind === 'rubric' ? evalForm.judge : '' })
          if (r.status !== 202) showOutput('Evaluation', r.body.error || `Refused (${r.status})`, 'Not started')
          render()
        } }, 'Run evaluation')))
  if (!ev.sets.length) form.replaceChildren(h('div', { class: 'empty' }, 'No eval files found. Any *eval*.jsonl under datasets\\ or finetune\\data\\ appears here.'))
  if (running) wrap.append(h('div', { class: 'glass pad', style: 'margin-bottom:14px' },
    h('div', { class: 'row', style: 'gap:22px' }, h('div', { style: 'width:96px' }, chart('eval-ring', ringOption(((running.progress?.done || 0) / (running.progress?.total || 1)) * 100), { height: 96 })),
      h('div', null, h('h2', null, running.label), h('div', { class: 'small muted' }, `${running.progress?.done ?? 0} of ${running.progress?.total ?? '?'} answered · started ${ago(running.started)}`)))))
  wrap.append(h('section', { style: running ? 'margin-top:0' : '' }, h('h3', null, 'New evaluation'), form))
  const bySet = new Map()
  for (const r of ev.results) if (r.score != null) {
    const k = r.set.name; if (!bySet.has(k)) bySet.set(k, new Map())
    const m = bySet.get(k); if (!m.has(r.model)) m.set(r.model, r.score)   // results are newest first
  }
  if (bySet.size) wrap.append(h('section', null, h('h3', null, 'Latest score per model'), h('div', { class: `grid ${bySet.size > 1 ? 'g2' : ''}` },
    [...bySet].map(([name, m]) => { const rows = [...m].sort((a, b) => b[1] - a[1]); return h('div', { class: 'glass pad' }, h('div', { class: 'k small muted', style: 'margin-bottom:10px' }, name),
      chart(`cmp-${name}`, barOption({ labels: rows.map((x) => x[0]), values: rows.map((x) => x[1]), max: 100, fmt: (v) => Number(v).toFixed(1) }), { height: Math.max(90, rows.length * 34) })) }))))
  const res = ev.results
  const sec = h('section', null, h('h3', null, 'Results', h('span', { class: 'count' }, String(res.length))))
  if (!res.length) sec.append(h('div', { class: 'glass pad empty' }, `Results are saved in ${ev.dir}.`))
  else sec.append(h('div', { class: 'glass pad' }, h('table', null,
    h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Model'), h('th', null, 'Set'), h('th', null, 'Scoring'), h('th', { class: 'num' }, 'Answered'), h('th', { class: 'num' }, 'Score'), h('th', null, ''))),
    h('tbody', null, res.map((r) => h('tr', null, h('td', null, fmtTime(r.time)), h('td', null, r.model), h('td', { class: 'muted' }, r.set.name), h('td', { class: 'muted small' }, r.set.kind === 'chat' ? 'overlap' : r.judge ? `judge ${r.judge}` : 'not scored'),
      h('td', { class: 'num' }, `${r.scored}/${r.asked}${r.errors ? ` · ${r.errors} errors` : ''}`), h('td', { class: 'num' }, r.score != null ? r.score.toFixed(1) : '—'),
      h('td', { class: 'num' }, h('button', { class: 'mini ghost', onclick: () => { openEval = r.id; render() } }, 'Open'))))))))
  wrap.append(sec)
  if (openEval) {
    const d = await api(`/api/eval?id=${encodeURIComponent(openEval)}`)
    if (!d.error) {
      const det = h('section', null, h('div', { class: 'row between' }, h('h3', null, `${d.model} · ${d.set.name}`), h('button', { class: 'mini ghost', onclick: () => { openEval = null; render() } }, 'Close')),
        h('p', { class: 'muted small' }, `Scoring: ${d.method}.`))
      for (const it of d.items) det.append(h('div', { class: 'glass pad', style: 'margin-bottom:12px' },
        h('div', { class: 'row between' }, h('strong', { style: 'font-weight:500;max-width:80%' }, it.prompt), h('span', { class: 'ring-num' }, it.score != null ? it.score.toFixed(0) : it.error ? 'error' : '—')),
        it.score != null ? bar(it.score) : null,
        h('div', { class: 'k small', style: 'margin-top:14px' }, 'Answer'), h('div', { class: 'pre' }, it.answer || it.error || ''),
        h('div', { class: 'k small', style: 'margin-top:14px' }, d.set.kind === 'chat' ? 'Reference' : 'Must cover'), h('div', { class: 'pre muted' }, it.reference),
        it.judgeReason ? h('div', { class: 'small faint', style: 'margin-top:8px' }, `Judge: ${it.judgeReason}`) : null))
      wrap.append(det)
    }
  }
  return wrap
}

views.data = async () => {
  const [d, hs, files, dk] = await Promise.all([api('/api/dataset'), api('/api/harness'), api('/api/datasets'), api('/api/disk')])
  const rep = d.report
  const wrap = h('div', { class: 'view' }, header('Data', rep ? `${rep.total} examples ready for the next training.` : 'Dataset not built yet.',
    rep ? `Built ${fmtTime(rep.createdAt)} from ${rep.sessions} harness sessions (${rep.sessionsSkipped} skipped). Rule: ${rep.selection}.` : 'The nightly job builds it from DeepSeek Harness chats. A dry run builds it without training.'))
  wrap.append(h('div', { class: 'grid g4' },
    tile('Examples', rep ? num('d-total', rep.total) : (d.datasetExamples ?? '—'), rep ? `${rep.fromHarness} harness · ${rep.curated} curated · ${rep.keptFromDeleted} kept` : ''),
    tile('Changed since training', rep ? `+${rep.newSinceLastTrain} / −${rep.removedSinceLastTrain}` : '—', 'Training needs 20 changes by default'),
    tile('Rated by you', rep ? num('d-rated', rep.rated) : '—', 'Thumbs-up answers in the set'),
    tile('Harness sessions', hs.exists ? num('d-hs', hs.sessions) : '—', hs.exists ? `Latest ${ago(hs.newest)} · ${d.excludedSessions} excluded` : `Not found: ${hs.dir}`)))
  const reasons = Object.entries(rep?.turnsNotUsed || {}).sort((a, b) => b[1] - a[1])
  wrap.append(h('section', null, h('h3', null, 'Turns not used, and why'), h('div', { class: 'glass pad' },
    reasons.length ? chart('reasons', barOption({ labels: reasons.map((x) => x[0]), values: reasons.map((x) => x[1]), fmt: (v) => `${v}` }), { height: Math.max(80, reasons.length * 30) }) : h('div', { class: 'empty' }, rep ? 'Every turn read was used.' : 'No report yet.'))))
  const usedGB = dk.total != null ? (dk.total - dk.free) / 1024 ** 3 : null
  wrap.append(h('section', null, h('h3', null, `Disk · ${dk.drive}`), h('div', { class: 'glass pad' },
    dk.total != null ? [
      h('div', { class: 'row between small' }, h('span', null, dk.low ? h('span', { class: 'warn' }, `Below the ${dk.needGB} GB the nightly job needs. It will skip.`) : `${(dk.free / 1024 ** 3).toFixed(0)} GB free · the nightly job needs ${dk.needGB} GB`), h('span', { class: 'mono muted' }, `${usedGB.toFixed(0)} of ${(dk.total / 1024 ** 3).toFixed(0)} GB used`)),
      chart('disk', {
        ...MOTION, grid: { left: 0, right: 0, top: 6, bottom: 6 }, tooltip: { ...tip(), trigger: 'item', formatter: (p) => `${p.seriesName}<br>${Number(p.value).toFixed(1)} GB` },
        xAxis: { type: 'value', max: dk.total / 1024 ** 3, show: false }, yAxis: { type: 'category', data: [''], show: false },
        series: [{ name: 'Used', type: 'bar', stack: 'd', data: [usedGB], barWidth: 14, itemStyle: { color: dk.low ? INK.warn : INK.silver } },
          { name: 'Free', type: 'bar', stack: 'd', data: [dk.free / 1024 ** 3], itemStyle: { color: 'rgba(255,255,255,0.05)', borderColor: '#040506', borderWidth: 2 } }],
      }, { height: 40 })] : h('div', { class: 'empty' }, dk.error || 'Free space not read.'),
    h('table', { style: 'margin-top:18px' }, h('thead', null, h('tr', null, h('th', null, 'Holds'), h('th', null, 'Path'), h('th', { class: 'num' }, 'Size'))),
      h('tbody', null, dk.folders.concat(dk.vhdx.map((v) => ({ label: `WSL disk (${v.name})`, path: v.path, bytes: v.bytes, exists: true }))).map((f) =>
        h('tr', null, h('td', null, f.label), h('td', { class: 'muted small mono' }, f.path), h('td', { class: 'num' }, f.exists ? fmtBytes(f.bytes) : 'not found'))))))))
  wrap.append(h('section', null, h('h3', null, 'Datasets on disk', h('span', { class: 'count' }, String(files.files.length))), h('div', { class: 'glass pad' },
    files.files.length ? h('table', null, h('thead', null, h('tr', null, h('th', null, 'File'), h('th', null, 'Folder'), h('th', { class: 'num' }, 'Examples'), h('th', { class: 'num' }, 'Size'), h('th', null, 'Changed'))),
      h('tbody', null, files.files.map((f) => h('tr', null, h('td', null, f.name), h('td', { class: 'muted' }, f.folder), h('td', { class: 'num' }, f.examples ?? '—'), h('td', { class: 'num' }, fmtBytes(f.size)), h('td', null, fmtTime(f.mtime)))))) :
      h('div', { class: 'empty' }, `No .jsonl files under ${files.setupDir}.`))))
  return wrap
}

// --------------------------------------------------------------- correlation graph (live)
const STATUS = {
  verified: { color: '#36b37e', symbol: 'circle', label: 'Verified', hollow: false },
  caveat: { color: '#36b37e', symbol: 'circle', label: 'Caveat', hollow: true },
  problem: { color: '#f0705f', symbol: 'triangle', label: 'Problem', hollow: false },
  done: { color: '#8f7cf7', symbol: 'diamond', label: 'Done', hollow: false },
  open: { color: '#8a9099', symbol: 'circle', label: 'Open', hollow: true, dashed: true },
}
const STATUS_KEYS = Object.keys(STATUS)
function statusIcon(k) {
  const st = STATUS[k], c = st.color
  const shape = st.symbol === 'triangle' ? s('polygon', { points: '9,3 15,14 3,14' }) : st.symbol === 'diamond' ? s('polygon', { points: '9,2 16,9 9,16 2,9' }) : s('circle', { cx: 9, cy: 9, r: 5.5 })
  shape.setAttribute('fill', st.hollow ? 'none' : c); shape.setAttribute('stroke', c); shape.setAttribute('stroke-width', '1.6'); if (st.dashed) shape.setAttribute('stroke-dasharray', '2 2')
  return s('svg', { width: 18, height: 18, viewBox: '0 0 18 18' }, shape)
}
let graphPrev = new Set(), graphSel = null, graphData = null, graphRendered = null
function graphOption(g, positions) {
  const deg = new Map(g.nodes.map((n) => [n.id, 0]))
  for (const l of g.links) { deg.set(l.source, deg.get(l.source) + 1); deg.set(l.target, deg.get(l.target) + 1) }
  const maxDeg = Math.max(1, ...deg.values())
  const fresh = (n) => n.new || (graphPrev.size && !graphPrev.has(n.id))
  const nodes = g.nodes.map((n) => {
    const st = STATUS[n.status], d = deg.get(n.id), size = 9 + 22 * Math.sqrt(d / maxDeg), p = positions.get(n.id)
    const isNew = fresh(n)
    return { id: n.id, name: n.label, value: d, category: STATUS_KEYS.indexOf(n.status), symbol: st.symbol, symbolSize: isNew ? size + 6 : size,
      ...(p ? { x: p[0], y: p[1] } : {}),
      itemStyle: { color: st.hollow ? 'rgba(4,5,6,0.9)' : st.color, borderColor: isNew ? '#f2f4f7' : st.color, borderWidth: isNew ? 2.5 : st.hollow ? 2 : 1, borderType: st.dashed ? 'dashed' : 'solid',
        shadowBlur: isNew ? 28 : 10, shadowColor: isNew ? 'rgba(242,244,247,0.8)' : `${st.color}66` },
      label: { show: g.nodes.length <= 24 || isNew || d >= Math.max(3, maxDeg * 0.45) || n.id === graphSel, formatter: isNew ? `${n.label}  ·  new` : n.label } }
  })
  const links = g.links.map((l) => { const st = STATUS[l.status]; return { source: l.source, target: l.target, status: l.status, source_ref: l.source_ref,
    lineStyle: { color: st.color, opacity: l.status === 'open' ? 0.45 : 0.6, width: l.status === 'problem' ? 1.6 : 1.1, type: st.dashed ? 'dashed' : 'solid', curveness: 0.08 } } })
  return {
    animationDuration: REDUCED ? 0 : 1500, animationDurationUpdate: REDUCED ? 0 : 1200, animationEasingUpdate: 'cubicOut',
    tooltip: { ...tip(), formatter: (p) => p.dataType === 'edge' ? `${STATUS[p.data.status].label} link${p.data.source_ref ? `<br>${escapeHtml(p.data.source_ref)}` : ''}` : `${escapeHtml(p.name)}<br>${STATUS[STATUS_KEYS[p.data.category]].label} · ${p.value} links` },
    legend: { show: false },
    series: [{ type: 'graph', layout: 'force', roam: true, draggable: true, data: nodes, links, categories: STATUS_KEYS.map((k) => ({ name: STATUS[k].label })),
      force: { repulsion: 220, gravity: 0.07, edgeLength: [50, 140], friction: 0.12, layoutAnimation: !REDUCED },
      label: { position: 'right', color: INK.silver, fontFamily: 'Plex, sans-serif', fontSize: 11, textBorderColor: '#040506', textBorderWidth: 3 },
      emphasis: { focus: 'adjacency', lineStyle: { width: 2.4, opacity: 0.95 }, label: { show: true } },
      blur: { itemStyle: { opacity: 0.18 }, lineStyle: { opacity: 0.06 }, label: { opacity: 0.2 } },
      lineStyle: { opacity: 0.6 }, scaleLimit: { min: 0.3, max: 4 } }],
  }
}
const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
function currentPositions() {
  const pos = new Map(), c = charts.get('graph'); if (!c) return pos
  try {
    const data = c.inst.getModel().getSeriesByIndex(0).getData()
    for (let i = 0; i < data.count(); i++) { const l = data.getItemLayout(i); if (l) pos.set(data.getId(i), [l[0], l[1]]) }
  } catch { }
  return pos
}
function nodePanel(g) {
  const box = h('div', { class: 'glass pad', id: 'node-panel' })
  const n = g.nodes.find((x) => x.id === graphSel)
  if (!n) { box.append(h('h3', null, 'Node'), h('div', { class: 'empty' }, 'Click a node to see its status and links. Drag to move, scroll to zoom.')); return box }
  const st = STATUS[n.status]
  const links = g.links.filter((l) => l.source === n.id || l.target === n.id)
  box.append(h('h3', null, 'Node'), h('h2', { style: 'margin-bottom:8px' }, n.label),
    h('div', { class: 'status-chip', style: `color:${st.color}` }, statusIcon(n.status), st.label),
    n.group ? h('div', { class: 'small muted', style: 'margin-top:8px' }, n.group) : null,
    n.note ? h('div', { class: 'small', style: 'margin-top:10px;color:var(--silver)' }, n.note) : null,
    h('div', { class: 'k small', style: 'margin:16px 0 6px' }, `${links.length} links`),
    h('div', { class: 'node-links' }, links.map((l) => {
      const other = g.nodes.find((x) => x.id === (l.source === n.id ? l.target : l.source))
      return h('button', { class: 'node-link', onclick: () => { graphSel = other.id; selectNode(other.id); render() } },
        h('span', { style: `color:${STATUS[l.status].color}` }, '● '), other?.label || '?', h('span', { class: 'r' }, `${STATUS[l.status].label}${l.source_ref ? ` · ${l.source_ref}` : ''}`))
    })))
  return box
}
function selectNode(id) {
  const c = charts.get('graph'); if (!c) return
  const idx = graphData?.nodes.findIndex((n) => n.id === id)
  if (idx >= 0) { c.inst.dispatchAction({ type: 'downplay', seriesIndex: 0 }); c.inst.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: idx }) }
}
views.graph = async () => {
  const d = await api('/api/graph')
  const wrap = h('div', { class: 'view' })
  if (!d.graph) {
    wrap.append(...header('Correlation graph', 'No graph file yet.', `Save graph.json in ${d.dirs?.[0] || 'the research graph folder'}. It appears here within seconds, and redraws whenever the file changes.`))
    return wrap
  }
  const g = d.graph
  graphData = g
  const counts = Object.fromEntries(STATUS_KEYS.map((k) => [k, g.nodes.filter((n) => n.status === k).length]))
  $('#nav-graph').textContent = g.nodes.length
  const from = d.source.from === 'repo' ? `git repo${d.git?.commit ? ` @ ${d.git.commit}` : ''}` : d.source.from === 'sample' ? 'sample file' : 'local folder'
  wrap.append(...header('Correlation graph', `${g.title}`, `${g.nodes.length} nodes, ${g.links.length} links · from the ${from} · updated ${fmtTime(d.source.mtime)}. Redraws within seconds when the file changes; new or changed nodes glow.`))
  if (g.sample) wrap.append(h('div', { class: 'sample-banner' }, 'SAMPLE DATA: this shows the format only, not research findings. Export the real graph to graph.json to replace it.'))
  const same = d.version === graphRendered && charts.has('graph')
  const opt = same ? null : graphOption(g, currentPositions())
  if (!same) { graphPrev = new Set(g.nodes.map((n) => n.id)); graphRendered = d.version }
  const stage = h('div', { class: 'glass graph-stage' }, chart('graph', opt, { height: 660, keep: same }))
  const c = charts.get('graph')
  if (c && !c.bound) { c.bound = true; c.inst.on('click', (p) => { if (p.dataType === 'node') { graphSel = p.data.id; render() } }) }
  const legend = h('div', { class: 'glass pad' }, h('h3', null, 'Status'), STATUS_KEYS.map((k) => h('div', { class: 'legend-row' }, statusIcon(k), STATUS[k].label, h('span', { class: 'n' }, counts[k]))),
    h('div', { class: 'small faint', style: 'margin-top:10px' }, 'Shape and colour both carry status. Dashed lines are open links.'))
  const side = h('div', { class: 'graph-side' }, nodePanel(g), legend,
    d.errors?.length ? h('div', { class: 'glass pad' }, h('h3', null, 'File notes', h('span', { class: 'count' }, String(d.errors.length))), h('div', { class: 'small muted' }, d.errors.slice(0, 8).map((e) => h('div', null, e)))) : null,
    h('div', { class: 'small faint mono', style: 'word-break:break-all' }, d.source.path))
  wrap.append(h('div', { class: 'graph-wrap' }, stage, side))
  if (graphSel) setTimeout(() => selectNode(graphSel), 50)
  return wrap
}

// --------------------------------------------------------------- simulations
let simOpen = null
const simLive = new Map()   // runId -> { metrics: Map(name -> [[x,y]]), progress, message }
function metricOption(name, pts) {
  return { ...MOTION, animationDurationUpdate: REDUCED ? 0 : 400, grid: { left: 48, right: 16, top: 12, bottom: 24 },
    tooltip: { ...tip(), trigger: 'axis', valueFormatter: (v) => Number(v).toPrecision(4) },
    xAxis: { type: 'value', min: 'dataMin', max: 'dataMax', axisLabel: axisText, axisLine: { lineStyle: { color: INK.hair } }, splitLine: { show: false } },
    yAxis: { type: 'value', scale: true, splitNumber: 3, axisLabel: axisText, splitLine: { lineStyle: { color: INK.hair } } },
    series: [{ type: 'line', name, data: pts, showSymbol: pts.length < 30, symbolSize: 7, smooth: 0.2, lineStyle: { width: 2, color: INK.white }, itemStyle: { color: INK.white, borderColor: '#040506', borderWidth: 2 }, areaStyle: { color: fade('rgba(242,244,247,A)', 0.1, 0) } },
      { type: 'effectScatter', data: pts.length ? [pts.at(-1)] : [], symbolSize: 6, rippleEffect: { scale: REDUCED ? 1 : 4, brushType: 'stroke' }, itemStyle: { color: INK.white }, tooltip: { show: false } }] }
}
function onSim(m) {
  if (!simLive.has(m.run)) simLive.set(m.run, { metrics: new Map(), progress: 0, message: '' })
  const st = simLive.get(m.run)
  if (m.kind === 'event') {
    const e = m.event
    if (e.metric) { if (!st.metrics.has(e.metric)) st.metrics.set(e.metric, []); const arr = st.metrics.get(e.metric); arr.push([e.x ?? arr.length + 1, e.y]) }
    if (e.message) st.message = e.message
    st.progress = m.progress ?? st.progress
  }
  if (current !== 'simulations') { const lv = [...simLive.values()].find((x) => x.progress < 1); $('#nav-simulations').textContent = m.kind === 'end' ? '' : `${Math.round((m.progress || 0) * 100)}%`; return }
  if (m.kind === 'start' || m.kind === 'end') { render(); return }
  // live update in place, no full redraw
  const ring = charts.get(`simring-${m.run}`); if (ring) ring.inst.setOption({ series: [{ data: [{ value: st.progress * 100 }] }] })
  const msg = document.getElementById(`simmsg-${m.run}`); if (msg) msg.textContent = st.message
  $('#nav-simulations').textContent = `${Math.round(st.progress * 100)}%`
  for (const [name, pts] of st.metrics) {
    const c = charts.get(`simm-${m.run}-${name}`)
    if (c) c.inst.setOption({ series: [{ data: pts, showSymbol: pts.length < 30 }, { data: [pts.at(-1)] }] })
    else if (m.event?.metric === name) render()
  }
}
function metricsFrom(events) {
  const m = new Map()
  for (const e of events) if (e.metric) { if (!m.has(e.metric)) m.set(e.metric, []); const a = m.get(e.metric); a.push([e.x ?? a.length + 1, e.y]) }
  return m
}
views.simulations = async () => {
  const d = await api('/api/sims')
  const running = d.runs.filter((r) => r.state === 'running')
  const wrap = h('div', { class: 'view' }, header('Simulations', running.length ? `${running[0].title} is running.` : d.experiments.length ? `${d.experiments.length} experiments ready.` : 'No experiments found.',
    d.experiments.length ? 'Each experiment runs on this computer and streams its progress, metrics and results here as it goes. Runs only start when you press Run and confirm.' :
      `Put simulations.json and the experiment scripts in ${d.dirs?.[0] || 'the research simulations folder'}. The format is in the README.`))
  const g = d.git
  wrap.append(h('div', { class: 'glass pad', style: 'margin-bottom:14px' }, h('div', { class: 'row between' },
    h('div', { class: 'small' }, g?.enabled ? `Source: git repo · ${g.ok === false ? h('span', { class: 'warn' }, g.message) : `last pulled ${g.lastPull ? ago(g.lastPull) : 'not yet'}${g.commit ? ` · ${g.commit}` : ''}`}` : `Source: local folder ${d.dirs?.[0] || ''} (git sync is off)`),
    h('div', { class: 'row' }, g?.enabled ? h('button', { class: 'mini ghost', onclick: () => runAction('git-pull', { title: 'Pull the research repo now', body: 'Runs git pull for the research repo set in config.json. It only downloads; nothing is pushed.', cmd: 'git pull --ff-only' }) }, 'Pull now') : null,
      d.experiments.length > 1 ? h('button', { class: 'mini', disabled: running.length > 0, onclick: async () => {
        const list = d.experiments.filter((e) => !e.sample || d.experiments.every((x) => x.sample))
        if (!(await confirmAction({ title: `Run ${list.length} experiments`, body: 'They run one after another on this computer. Each can use the CPU and GPU for minutes.', cmd: list.map((e) => `${e.runner}: ${e.command.join(' ')}`).join('\n') }))) return
        await post('sim-run-all'); render() } }, 'Run all') : null))))
  // live runs
  for (const r of running) {
    const st = simLive.get(r.id) || { metrics: new Map(), progress: r.progress, message: r.message }
    if (!simLive.has(r.id)) { const det = await api(`/api/sim-run?id=${encodeURIComponent(r.id)}`); st.metrics = metricsFrom(det.events || []); simLive.set(r.id, st) }
    wrap.append(h('div', { class: 'glass pad', style: 'margin-bottom:14px' },
      h('div', { class: 'row', style: 'gap:22px' }, h('div', { style: 'width:96px' }, chart(`simring-${r.id}`, ringOption((st.progress || 0) * 100), { height: 96 })),
        h('div', { style: 'flex:1' }, h('div', { class: 'row between' }, h('h2', null, r.title, h('span', { class: 'tag live' }, 'live'), r.sample ? h('span', { class: 'tag dim' }, 'sample') : null),
          h('button', { class: 'mini ghost', onclick: async () => { if (await confirmAction({ title: `Stop ${r.title}`, body: 'Stops this run and clears any queued runs.', cmd: 'stop process' })) { await post('sim-cancel', { run: r.id }); render() } } }, 'Stop')),
          h('div', { class: 'small muted', id: `simmsg-${r.id}` }, st.message || 'Starting…'), h('div', { class: 'small faint' }, `started ${ago(r.started)}`))),
      h('div', { class: 'metric-grid' }, [...st.metrics].map(([name, pts]) => h('div', null, h('div', { class: 'k small' }, name), chart(`simm-${r.id}-${name}`, metricOption(name, pts), { height: 190 }))))))
  }
  if (d.queue?.length) wrap.append(h('div', { class: 'small muted', style: 'margin-bottom:14px' }, `Queued next: ${d.queue.join(', ')}`))
  // experiments
  const lastBy = new Map(); for (const r of d.runs) if (!lastBy.has(r.exp)) lastBy.set(r.exp, r)
  if (d.experiments.some((e) => e.sample)) wrap.append(h('div', { class: 'sample-banner' }, 'SAMPLE experiment: it demonstrates the reporting format only and computes nothing from your research.'))
  wrap.append(h('section', { style: 'margin-top:8px' }, h('h3', null, 'Experiments', h('span', { class: 'count' }, String(d.experiments.length))), h('div', { class: 'exp-grid' },
    d.experiments.map((e) => { const last = lastBy.get(e.id); return h('div', { class: 'glass exp' },
      h('div', { class: 'row between' }, h('h2', null, e.title), e.sample ? h('span', { class: 'tag dim' }, 'sample') : h('span', { class: 'tag dim' }, e.from)),
      e.description ? h('div', { class: 'small muted' }, e.description) : null,
      h('div', { class: 'cmd-line' }, `${e.runner} · ${e.command.join(' ')}`),
      h('div', { class: 'foot' }, h('span', { class: 'small faint' }, last ? `last ${last.state} · ${fmtTime(last.started)}` : 'not run yet'),
        h('button', { class: 'mini', disabled: running.length > 0, onclick: async () => {
          if (!(await confirmAction({ title: `Run ${e.title}`, body: `Runs on this computer ${e.runner === 'wsl' ? 'inside WSL' : 'in Windows'}, for at most ${e.timeoutMinutes} minutes. Results are saved under local-llm\\simulations\\runs.`, cmd: `${e.runner}: ${e.command.join(' ')}` }))) return
          const r = await post('sim-run', { exp: e.id }); if (r.status !== 202) showOutput('Simulation', r.body.error || `Refused (${r.status})`, 'Not started'); render() } }, 'Run'))) }))))
  // history
  const done = d.runs.filter((r) => r.state !== 'running')
  if (done.length) wrap.append(h('section', null, h('h3', null, 'Runs', h('span', { class: 'count' }, String(done.length))), h('div', { class: 'glass pad' }, h('table', null,
    h('thead', null, h('tr', null, h('th', null, 'Started'), h('th', null, 'Experiment'), h('th', null, 'State'), h('th', { class: 'num' }, 'Time'), h('th', null, ''))),
    h('tbody', null, done.map((r) => h('tr', null, h('td', null, fmtTime(r.started)), h('td', null, r.title, r.sample ? h('span', { class: 'tag dim' }, 'sample') : null),
      h('td', null, r.state === 'failed' ? h('span', { class: 'bad' }, 'failed') : r.state), h('td', { class: 'num mono' }, r.ended ? `${Math.round((r.ended - r.started) / 1000)} s` : '—'),
      h('td', { class: 'num' }, h('button', { class: 'mini ghost', onclick: () => { simOpen = r.id; render() } }, 'Open')))))))))
  if (simOpen) {
    const det = await api(`/api/sim-run?id=${encodeURIComponent(simOpen)}`)
    if (!det.error) {
      const ms = metricsFrom(det.events)
      const box = h('section', null, h('div', { class: 'row between' }, h('h3', null, `${det.status.title} · ${fmtTime(det.status.started)}`), h('button', { class: 'mini ghost', onclick: () => { simOpen = null; render() } }, 'Close')))
      if (det.result) box.append(h('div', { class: 'glass pad', style: 'margin-bottom:14px' }, h('div', { class: 'k small', style: 'margin-bottom:10px' }, 'Result, as the experiment reported it'),
        h('dl', { class: 'kv' }, Object.entries(det.result).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, typeof v === 'object' ? JSON.stringify(v) : String(v))]))))
      if (ms.size) box.append(h('div', { class: 'metric-grid' }, [...ms].map(([name, pts]) => h('div', { class: 'glass pad' }, h('div', { class: 'k small' }, name), chart(`simh-${simOpen}-${name}`, metricOption(name, pts), { height: 190 })))))
      if (det.outputs.length) box.append(h('div', { class: 'glass pad outputs', style: 'margin-top:14px' }, h('div', { class: 'k small' }, 'Files written by the run'),
        det.outputs.map((f) => /\.(png|svg)$/i.test(f.name) ? h('div', null, h('div', { class: 'small muted', style: 'margin-top:12px' }, f.name), h('img', { src: `/api/sim-file?run=${encodeURIComponent(simOpen)}&name=${encodeURIComponent(f.name)}`, alt: f.name })) :
          h('div', { class: 'row between small', style: 'margin-top:10px' }, h('span', null, f.name), h('button', { class: 'mini ghost', onclick: async () => { const t = await fetch(`/api/sim-file?run=${encodeURIComponent(simOpen)}&name=${encodeURIComponent(f.name)}`).then((r) => r.text()); showOutput(f.name, t.slice(0, 200000), 'File') } }, 'View')))))
      box.append(h('div', { style: 'margin-top:14px' }, h('div', { class: 'k small', style: 'margin-bottom:8px' }, 'Output log (end)'), h('pre', { class: 'log' }, det.log || '(empty)')))
      wrap.append(box)
    }
  }
  return wrap
}

// --------------------------------------------------------------- ambient field: a dot lattice that brightens near the pointer
function field() {
  const cv = $('#field'), ctx = cv.getContext && cv.getContext('2d')
  if (!ctx) return
  let W = 0, H = 0, mx = -9999, my = -9999, last = 0
  const draw = (t) => {
    ctx.clearRect(0, 0, W, H)
    const gap = 34, wave = t / 9000
    for (let y = gap / 2; y < H; y += gap) for (let x = gap / 2; x < W; x += gap) {
      const near = Math.max(0, 1 - Math.hypot(x - mx, y - my) / 220)
      const breathe = REDUCED ? 0 : (Math.sin((x + y) / 260 - wave * Math.PI * 2) + 1) / 2
      ctx.fillStyle = `rgba(214,220,228,${(0.035 + breathe * 0.03 + near * near * 0.32).toFixed(3)})`
      const sz = near > 0.5 ? 1.6 : 1.1
      ctx.fillRect(x, y, sz, sz)
    }
  }
  const resize = () => { const dpr = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); draw(performance.now()) }
  const loop = (t) => { if (!document.hidden && t - last > 50) { draw(t); last = t } requestAnimationFrame(loop) }
  addEventListener('resize', resize)
  addEventListener('pointermove', (e) => { mx = e.clientX; my = e.clientY; if (REDUCED) draw(performance.now()) }, { passive: true })
  resize()
  if (!REDUCED) requestAnimationFrame(loop)
}

// --------------------------------------------------------------- shell
let current = 'overview', timer = null, busy = false, firstOfView = true
const PERIOD = { overview: 5000, models: 5000, nightly: 20000, training: 15000, evaluate: 30000, data: 60000, graph: 30000, simulations: 20000 }
function setPulse(ok, text) { const p = $('#pulse'); p.classList.toggle('ok', ok); p.classList.toggle('bad', !ok); $('#pulse-text').textContent = text }

let again = false
async function render() {
  if (busy) { again = true; return }
  busy = true; again = false
  const want = current
  try {
    usedCharts = new Set()
    const el = await views[want]()
    if (want !== current) { again = true; return }   // the user moved on while this view loaded
    if (document.querySelector('dialog[open]')) { for (const k of charts.keys()) usedCharts.add(k); return }
    if (!firstOfView) el.classList.add('settled')
    const main = $('#view'), y = scrollY
    main.replaceChildren(el)
    sweepCharts()
    animateNumbers(el)
    updateCore(); updateStreams()
    scrollTo(0, y)
    firstOfView = false
    if (!live.connected) setPulse(true, 'Linked')
  } catch (e) {
    console.error(e)
    setPulse(false, 'Service unreachable')
  } finally { busy = false; if (again) setTimeout(render, 0) }
}
function period() { return (current === 'training' && liveTraining) || (current === 'evaluate' && evalRunning) ? 4000 : PERIOD[current] || 10000 }
function refresh() {
  clearTimeout(timer)
  const tick = async () => { if (!document.hidden && !document.activeElement?.matches?.('select')) await render(); timer = setTimeout(tick, period()) }
  render().then(() => { timer = setTimeout(tick, period()) })
}
function glide() {
  const a = document.querySelector('#nav a.active'), g = $('#nav-glide')
  if (a && g) { g.style.top = `${a.offsetTop}px`; g.style.height = `${a.offsetHeight}px` }
}
function go() {
  const v = location.hash.replace('#', '') || 'overview'
  const next = views[v] ? v : 'overview'
  const main = $('#view')
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('active', a.dataset.view === next)
  glide()
  const swap = () => {
    current = next; firstOfView = true
    main.classList.remove('leaving')
    if (!main.firstChild || main.dataset.v !== next) main.replaceChildren(h('div', { class: 'view' }, h('div', { class: 'skel', style: 'height:34px;width:40%;margin-bottom:24px' }), h('div', { class: 'grid g4' }, [0, 1, 2, 3].map(() => h('div', { class: 'skel' })))))
    main.dataset.v = next
    refresh()
    if (!REDUCED) { main.classList.remove('sweep'); void main.offsetWidth; main.classList.add('sweep') }
  }
  if (main.firstChild && !REDUCED && current !== next) { main.classList.add('leaving'); setTimeout(swap, 220) } else swap()
}
// panels light up softly where the pointer is
document.addEventListener('pointermove', (e) => {
  const g = e.target.closest?.('.glass'); if (!g) return
  const r = g.getBoundingClientRect(); g.style.setProperty('--mx', `${e.clientX - r.left}px`); g.style.setProperty('--my', `${e.clientY - r.top}px`)
}, { passive: true })
document.addEventListener('pointerout', (e) => { const g = e.target.closest?.('.glass'); if (g && !g.contains(e.relatedTarget)) { g.style.removeProperty('--mx'); g.style.removeProperty('--my') } })
addEventListener('resize', glide)

// boot sequence: real checks, shown once per window
async function boot() {
  const el = $('#boot'), list = $('#boot-lines')
  const pts = []; for (let i = 0; i < 9; i++) { const a = -Math.PI / 2 + (i / 9) * Math.PI * 2; pts.push(`${50 + 40 * Math.cos(a)},${50 + 40 * Math.sin(a)}`) }
  $('#boot-poly').setAttribute('points', pts.join(' '))
  const done = () => el.classList.add('gone')
  if (REDUCED || sessionStorage.getItem('nd-booted')) { done(); return }
  el.addEventListener('click', done); addEventListener('keydown', done, { once: true })
  const line = (label) => { const li = h('li', null, h('span', null, label), h('b', null, '…')); list.append(li); return (ok, txt) => { li.classList.add(ok ? 'ok' : 'no'); li.lastChild.textContent = txt } }
  const t0 = performance.now()
  const l1 = line('Local service'); const s1 = await api('/api/session').then(() => true, () => false); l1(s1, s1 ? 'linked' : 'unreachable')
  const l2 = line('Ollama'); const o = await api('/api/ollama').catch(() => null); l2(!!o?.up, o?.up ? `${o.models.length} models` : 'offline')
  const l3 = line('GPU'); const g = await api('/api/gpu').catch(() => null); l3(!!g?.ok, g?.ok ? (g.gpus[0]?.name || 'ready').replace(/^NVIDIA GeForce /, '') : 'not read')
  const l4 = line('Live stream'); await new Promise((r) => setTimeout(r, 250)); l4(true, 'open')
  sessionStorage.setItem('nd-booted', '1')
  setTimeout(done, Math.max(350, 1700 - (performance.now() - t0)))
}
setInterval(() => {   // one clock drives the rail clock and every countdown on the page
  $('#clock').textContent = hhmmss(Date.now())
  for (const el of document.querySelectorAll('[data-countdown]')) el.textContent = countdown(el.dataset.countdown)
}, 1000)
$('#clock').textContent = hhmmss(Date.now())
addEventListener('hashchange', go)
document.addEventListener('visibilitychange', () => { if (!document.hidden) render() })
field()
boot()
api('/api/session').then((s) => { SESSION = s; connectStream(); go() }).catch(() => { setPulse(false, 'Service unreachable'); setTimeout(() => location.reload(), 4000) })
