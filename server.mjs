#!/usr/bin/env node
// Ninth Dimension ML: a local dashboard for Ollama models, nightly retrain, training runs and data.
// No packages: Node.js 22+ only. Listens on 127.0.0.1 only. Read-only, except the actions under POST /api/action,
// which the page sends only after you confirm them, and which run the existing scripts in auto-update\.
//
//   node server.mjs            start (port from config.json, default 7199)
//   node server.mjs --check    print what it can see, then exit
//
// Settings: config.json next to this file (made by windows\install.ps1 from config.default.json).
// ND_CONFIG=<file> uses another config file (the tests do this).

import { createServer } from 'node:http'
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, statfsSync, openSync, readSync, closeSync, createReadStream, mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { join, dirname, extname, resolve, basename, sep } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const APP_DIR = dirname(fileURLToPath(import.meta.url))
const VERSION = '1.0.0'
const isWin = process.platform === 'win32'

// ------------------------------------------------------------------ config
function loadConfig() {
  const defaults = JSON.parse(readFileSync(join(APP_DIR, 'config.default.json'), 'utf8'))
  const file = process.env.ND_CONFIG || join(APP_DIR, 'config.json')
  let user = {}
  if (existsSync(file)) {
    try { user = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch (e) { console.error(`config.json unreadable: ${e.message}`) }
  }
  const c = { ...defaults, ...user }
  const home = process.env.USERPROFILE || homedir()
  c.setupDir = c.setupDir || resolve(APP_DIR, '..')
  c.autoUpdateDir = c.autoUpdateDir || join(home, 'local-llm', 'auto-update')
  c.dshHome = c.dshHome || process.env.DSH_HOME || join(home, '.dsh')
  c.evalsDir = c.evalsDir || join(home, 'local-llm', 'evals')
  c.ollamaModelsDir = c.ollamaModelsDir || process.env.OLLAMA_MODELS || join(home, '.ollama', 'models')
  c.customModelsDir = c.customModelsDir || join(home, 'local-llm', 'custom-models')
  c.localAppData = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
  // research merges key by key; an empty value in config.json means the default. "repoUrl": "none" turns the repo off.
  const userResearch = Object.fromEntries(Object.entries(user.research || {}).filter(([, v]) => v !== '' && v != null))
  const r = { dir: '', repoUrl: '', repoBranch: '', pullMinutes: 10, graphSubdir: 'graph', simulationsSubdir: 'simulations', ...(defaults.research || {}), ...userResearch }
  if (r.repoUrl === 'none') r.repoUrl = ''
  r.dir = r.dir || join(home, 'local-llm', 'research')
  r.repoDir = join(r.dir, 'repo')
  c.research = r
  c.simRunsDir = c.simRunsDir || join(home, 'local-llm', 'simulations', 'runs')
  c.git = c.git || 'git'
  c.baseNames = Array.isArray(c.baseNames) ? c.baseNames.filter((b) => typeof b === 'string' && b) : []
  c.port = Number(process.env.ND_PORT || c.port || 7199)
  return c
}
const CFG = loadConfig()
const TOKEN = randomBytes(24).toString('hex')

// ------------------------------------------------------------------ helpers
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) } catch { return null } }
const readText = (p) => { try { return readFileSync(p, 'utf8').replace(/^\uFEFF/, '') } catch { return null } }
const statOr = (p) => { try { return statSync(p) } catch { return null } }

const isUtf16 = (b) => b.length > 1 && ((b[0] === 0xff && b[1] === 0xfe) || (b[1] === 0 && b[0] !== 0))

function run(cmd, args, { timeout = 15000, env } = {}) {
  return new Promise((res) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer', env: { ...process.env, WSL_UTF8: '1', ...env } },
      (err, stdout, stderr) => {
        const dec = (b) => {
          if (!b || !b.length) return ''
          // wsl.exe may answer in UTF-16LE
          if (isUtf16(b)) return b.toString('utf16le').replace(/^\uFEFF/, '')
          return b.toString('utf8').replace(/^\uFEFF/, '')
        }
        res({ ok: !err, code: err ? (err.code ?? 1) : 0, out: dec(stdout), err: dec(stderr) || (err && !err.code ? err.message : '') })
      })
  })
}

const cache = new Map()
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.t < ttlMs) return hit.v
  if (hit && hit.p) return hit.p
  const p = fn().then((v) => { cache.set(key, { t: Date.now(), v }); return v }, (e) => { cache.delete(key); throw e })
  cache.set(key, { ...(hit || { t: 0 }), p })
  return p
}

async function ollama(path) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 4000)
  try {
    const r = await fetch(CFG.ollamaUrl.replace(/\/$/, '') + path, { signal: ctl.signal })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return await r.json()
  } finally { clearTimeout(t) }
}

function tailFile(p, maxBytes = 64 * 1024) {
  const st = statOr(p); if (!st) return null
  const len = Math.min(st.size, maxBytes)
  const buf = Buffer.alloc(len)
  const fd = openSync(p, 'r')
  try { readSync(fd, buf, 0, len, st.size - len) } finally { closeSync(fd) }
  let s = buf.toString('utf8')
  if (isUtf16(buf)) s = buf.toString('utf16le')
  return { text: s.replace(/^\uFEFF/, ''), truncated: st.size > maxBytes, size: st.size, mtime: st.mtimeMs }
}

function countLines(p) {
  const st = statOr(p); if (!st || !st.isFile()) return null
  if (st.size > 200 * 1024 * 1024) return null
  const s = readFileSync(p, 'utf8')
  let n = 0; for (const line of s.split('\n')) if (line.trim()) n++
  return n
}

function listDir(p) { try { return readdirSync(p, { withFileTypes: true }) } catch { return [] } }

const LOSS_RE = /['"]loss['"]\s*:\s*['"]?([0-9.eE+-]+)/
const EVAL_RE = /['"]eval_loss['"]\s*:\s*['"]?([0-9.eE+-]+)/
function lossFromText(text) {
  const train = [], evalPts = []
  for (const line of text.split(/\r?\n/)) {
    const e = EVAL_RE.exec(line)
    if (e) { evalPts.push([train.length, Number(e[1])]); continue }
    const m = LOSS_RE.exec(line)
    if (m && Number.isFinite(Number(m[1]))) train.push([train.length + 1, Number(m[1])])
  }
  return { train, eval: evalPts }
}

function toWslPath(p) {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p)
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}` : p.replace(/\\/g, '/')
}

// ------------------------------------------------------------------ collectors
async function getOllama() {
  return cached('ollama', 3000, async () => {
    const out = { url: CFG.ollamaUrl, up: false, version: null, models: [], loaded: [], error: null }
    try {
      const [ver, tags, ps] = await Promise.all([ollama('/api/version').catch(() => null), ollama('/api/tags'), ollama('/api/ps').catch(() => ({ models: [] }))])
      out.up = true
      out.version = ver?.version ?? null
      out.models = (tags.models || []).map((m) => ({
        name: m.name, size: m.size, modified: m.modified_at, digest: (m.digest || '').slice(0, 12),
        family: m.details?.family ?? null, params: m.details?.parameter_size ?? null, quant: m.details?.quantization_level ?? null,
      })).sort((a, b) => a.name.localeCompare(b.name))
      out.loaded = (ps.models || []).map((m) => {
        const size = m.size || 0, vram = m.size_vram || 0
        const gpuPct = size ? Math.round((vram / size) * 100) : null
        return { name: m.name, size, sizeVram: vram, gpuPct, cpuPct: gpuPct == null ? null : 100 - gpuPct, expires: m.expires_at, context: m.context_length ?? null }
      })
    } catch (e) { out.error = e.name === 'AbortError' ? 'no answer within 4 seconds' : e.message }
    return out
  })
}

async function getGpu() {
  return cached('gpu', 3000, async () => {
    const r = await run(CFG.nvidiaSmi, ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,driver_version', '--format=csv,noheader,nounits'], { timeout: 6000 })
    if (!r.ok) return { ok: false, error: (r.err || 'nvidia-smi did not run').trim().split('\n')[0], gpus: [] }
    const num = (v) => { const n = Number(String(v).trim()); return Number.isFinite(n) ? n : null }
    const gpus = r.out.trim().split(/\r?\n/).filter(Boolean).map((l) => {
      const [name, util, used, total, temp, power, driver] = l.split(',').map((s) => s.trim())
      return { name, util: num(util), memUsedMiB: num(used), memTotalMiB: num(total), tempC: num(temp), powerW: num(power), driver }
    })
    return { ok: true, gpus }
  })
}

function versionsFor(base, installedNames) {
  const dir = CFG.autoUpdateDir
  const cfg = readJson(join(dir, 'config.json')) || {}
  const isAuto = (cfg.baseName || CFG.baseNames[0] || '') === base
  const current = isAuto ? (readText(join(dir, 'current.txt')) || '').split(/\r?\n/)[0].trim() || null : null
  const history = isAuto ? [].concat(readJson(join(dir, 'history.json')) || []) : []
  const installed = installedNames.filter((n) => n === base || n.startsWith(`${base}-v`)).sort().reverse()
  return { base, managedByNightly: isAuto, current, present: installedNames.includes(base), installed: installed.filter((n) => n !== base), history }
}

async function getVersions() {
  const o = await getOllama()
  const names = o.models.map((m) => m.name.replace(/:latest$/, ''))
  const cfg = readJson(join(CFG.autoUpdateDir, 'config.json')) || {}
  const bases = [...new Set([cfg.baseName || CFG.baseNames[0] || '', ...CFG.baseNames])].filter(Boolean)
  return { ollamaUp: o.up, bases: bases.map((b) => versionsFor(b, names)) }
}

function psQuote(s) { return `'${String(s).replace(/'/g, "''")}'` }

async function getTask() {
  return cached('task', 20000, async () => {
    const script = `$ErrorActionPreference='SilentlyContinue'; $t = Get-ScheduledTask -TaskName ${psQuote(CFG.taskName)};` +
      ` if (-not $t) { '{"exists":false}'; exit 0 }; $i = $t | Get-ScheduledTaskInfo;` +
      ` $f = { param($d) if ($d -and $d.Year -gt 2000) { $d.ToString('s') } else { $null } };` +
      ` [pscustomobject]@{ exists = $true; state = "$($t.State)"; next = (& $f $i.NextRunTime); last = (& $f $i.LastRunTime); lastResult = $i.LastTaskResult } | ConvertTo-Json -Compress`
    const r = await run(CFG.powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 })
    if (!r.ok && !r.out) return { exists: null, error: (r.err || 'PowerShell did not run').trim().split('\n')[0] }
    try { return JSON.parse(r.out.trim().split(/\r?\n/).pop()) } catch { return { exists: null, error: 'could not read the scheduled task' } }
  })
}

function listLogs() {
  const dir = join(CFG.autoUpdateDir, 'logs')
  return listDir(dir).filter((d) => d.isFile() && /^(nightly|train)-[\w.:-]+\.log$/.test(d.name))
    .map((d) => { const st = statOr(join(dir, d.name)); return { name: d.name, size: st?.size ?? 0, mtime: st?.mtimeMs ?? 0 } })
    .sort((a, b) => b.mtime - a.mtime)
}

async function getNightly() {
  const dir = CFG.autoUpdateDir
  const task = await getTask()
  const logs = listLogs()
  const newestTrain = logs.find((l) => l.name.startsWith('train-'))
  return {
    dir, dirExists: existsSync(dir),
    task,
    lastRun: readJson(join(dir, 'last-run.json')),
    config: readJson(join(dir, 'config.json')),
    trainingActive: !!(newestTrain && Date.now() - newestTrain.mtime < 120000 && !/GGUF_READY|Traceback|failed/i.test(tailFile(join(dir, 'logs', newestTrain.name), 4096)?.text || '')),
    logs: logs.slice(0, 60),
  }
}

function getLog(name) {
  if (!/^(nightly|train)-[\w.:-]+\.log$/.test(name || '')) return { error: 'not a log name' }
  const p = join(CFG.autoUpdateDir, 'logs', name)
  const t = tailFile(p, 96 * 1024)
  return t ? { name, ...t } : { error: 'not found' }
}

function getDataset() {
  const dir = CFG.autoUpdateDir
  const ds = join(dir, 'data', 'dataset.jsonl')
  const curatedDir = join(dir, 'curated')
  const curated = listDir(curatedDir).filter((d) => d.isFile() && d.name.endsWith('.jsonl'))
    .map((d) => ({ name: d.name, examples: countLines(join(curatedDir, d.name)) }))
  const excl = readText(join(dir, 'exclude-sessions.txt'))
  return {
    report: readJson(join(dir, 'data', 'last-report.json')),
    datasetExamples: countLines(ds),
    datasetMtime: statOr(ds)?.mtimeMs ?? null,
    curated,
    excludedSessions: excl ? excl.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).length : 0,
  }
}

function getHarness() {
  const dir = join(CFG.dshHome, 'sessions')
  const st = statOr(dir)
  if (!st) return { dir, exists: false, sessions: 0 }
  let newest = 0, n = 0
  for (const d of listDir(dir)) {
    if (!d.isDirectory()) continue
    n++
    const s = statOr(join(dir, d.name))
    if (s && s.mtimeMs > newest) newest = s.mtimeMs
  }
  return { dir, exists: true, sessions: n, newest: newest || null }
}

function getDatasets() {
  const roots = [join(CFG.setupDir, 'datasets'), join(CFG.setupDir, 'finetune', 'data'), join(CFG.autoUpdateDir, 'data'), join(CFG.autoUpdateDir, 'curated')]
  const files = []
  const walk = (d, depth) => {
    for (const e of listDir(d)) {
      const p = join(d, e.name)
      if (e.isDirectory() && depth < 3 && !['sources', 'build', 'node_modules', '.git'].includes(e.name)) walk(p, depth + 1)
      else if (e.isFile() && extname(e.name) === '.jsonl') {
        const st = statOr(p)
        files.push({ path: p, name: e.name, folder: basename(d), examples: countLines(p), size: st?.size ?? 0, mtime: st?.mtimeMs ?? 0 })
      }
    }
  }
  for (const r of roots) walk(r, 0)
  return { setupDir: CFG.setupDir, files }
}

async function wslRunning() {
  const r = await run(CFG.wsl, ['-l', '--running', '-q'], { timeout: 8000 })
  if (!r.ok) return { ok: false, running: false, error: (r.err || r.out || 'wsl.exe did not run').trim().split('\n')[0] }
  const names = r.out.replace(/\0/g, '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  return { ok: true, running: names.includes(CFG.distro), names }
}

async function getRuns(wake) {
  const nightly = listLogs().filter((l) => l.name.startsWith('train-')).slice(0, 12).map((l) => {
    const t = tailFile(join(CFG.autoUpdateDir, 'logs', l.name), 4 * 1024 * 1024)
    const name = l.name.replace(/^train-/, '').replace(/\.log$/, '')
    return { name, source: 'nightly log', mtime: l.mtime, loss: t ? { ...lossFromText(t.text), source: l.name } : null, finished: t ? /GGUF_READY/.test(t.text) : false }
  })
  const state = await cached('wsl-state', 10000, wslRunning)
  let wsl = { distro: CFG.distro, ...state, read: false, runs: [] }
  if (state.ok && (state.running || wake)) {
    const probe = toWslPath(join(APP_DIR, 'lib', 'runs_probe.py'))
    const r = await run(CFG.wsl, ['-d', CFG.distro, '-u', CFG.wslUser, '--', 'python3', probe, `${CFG.finetuneDir.replace(/\/$/, '')}/runs`], { timeout: 60000 })
    if (r.ok) {
      try { const j = JSON.parse(r.out); wsl = { ...wsl, read: true, root: j.root, rootExists: j.exists, now: j.now, runs: j.runs.sort((a, b) => b.mtime - a.mtime) } }
      catch { wsl.error = 'unexpected answer from WSL' }
    } else wsl.error = (r.err || r.out || 'reading WSL failed').trim().split('\n')[0]
    cache.delete('wsl-state')
  }
  return { nightly, wsl }
}

// ------------------------------------------------------------------ disk
function dirSize(p, depth = 0) {
  let total = 0, files = 0
  for (const e of listDir(p)) {
    const q = join(p, e.name)
    if (e.isDirectory() && depth < 8) { const r = dirSize(q, depth + 1); total += r.bytes; files += r.files }
    else if (e.isFile()) { total += statOr(q)?.size ?? 0; files++ }
  }
  return { bytes: total, files }
}

function findVhdx() {
  const out = []
  const pkgs = join(CFG.localAppData, 'Packages')
  for (const e of listDir(pkgs)) if (e.isDirectory() && /ubuntu/i.test(e.name)) {
    const f = join(pkgs, e.name, 'LocalState', 'ext4.vhdx'); const st = statOr(f)
    if (st) out.push({ name: e.name.replace(/^CanonicalGroupLimited\./, '').replace(/_.*$/, ''), path: f, bytes: st.size })
  }
  const wslDir = join(CFG.localAppData, 'wsl')
  for (const e of listDir(wslDir)) if (e.isDirectory()) {
    const f = join(wslDir, e.name, 'ext4.vhdx'); const st = statOr(f)
    if (st) out.push({ name: `WSL disk ${e.name.slice(0, 9)}`, path: f, bytes: st.size })
  }
  return out
}

async function getDisk() {
  return cached('disk', 60000, async () => {
    const home = process.env.USERPROFILE || homedir()
    const need = Number((readJson(join(CFG.autoUpdateDir, 'config.json')) || {}).minFreeDiskGB ?? 20)
    let free = null, total = null, error = null
    try { const f = statfsSync(home); free = f.bavail * f.bsize; total = f.blocks * f.bsize } catch (e) { error = e.message }
    const folders = [
      { label: 'Ollama models', path: CFG.ollamaModelsDir },
      { label: 'Trained models (copies for Ollama)', path: CFG.customModelsDir },
      { label: 'Nightly data and logs', path: CFG.autoUpdateDir },
      { label: 'Setup folder', path: CFG.setupDir },
    ].map((f) => ({ ...f, exists: existsSync(f.path), ...(existsSync(f.path) ? dirSize(f.path) : { bytes: 0, files: 0 }) }))
    const vhdx = findVhdx()
    return { drive: /^[A-Za-z]:/.test(home) ? home.slice(0, 2) : home, free, total, error, needGB: need, low: free != null && free < need * 1024 ** 3, folders, vhdx }
  })
}

// ------------------------------------------------------------------ evaluation
// Two kinds of eval file are recognised under the setup folder (any *eval*.jsonl):
//   chat:    {"messages":[...,{"role":"assistant","content": reference}]}  -> scored by word overlap (F1) with the reference
//   rubric:  {"question": "...", "grounded_answer_must_cover": "..."}       -> scored 0-2 by a judge model you pick
function readJsonl(p) {
  const t = readText(p); if (!t) return []
  const rows = []
  for (const line of t.split(/\r?\n/)) { if (!line.trim()) continue; try { rows.push(JSON.parse(line)) } catch { } }
  return rows
}

function evalSets() {
  const sets = []
  const walk = (d, depth) => {
    for (const e of listDir(d)) {
      const p = join(d, e.name)
      if (e.isDirectory() && depth < 3 && !['sources', 'build', 'node_modules', '.git'].includes(e.name)) walk(p, depth + 1)
      else if (e.isFile() && /eval.*\.jsonl$/i.test(e.name)) {
        const rows = readJsonl(p)
        const kind = rows[0]?.messages ? 'chat' : rows[0]?.question && rows[0]?.grounded_answer_must_cover ? 'rubric' : null
        if (kind) sets.push({ id: Buffer.from(p).toString('base64url'), name: e.name, folder: basename(d), path: p, kind, count: rows.length })
      }
    }
  }
  walk(join(CFG.setupDir, 'datasets'), 0)
  walk(join(CFG.setupDir, 'finetune', 'data'), 0)
  return sets
}

// the system prompt the model was trained with: first system message in a sibling training file
function siblingSystemPrompt(setPath) {
  for (const e of listDir(dirname(setPath))) {
    if (!e.isFile() || !e.name.endsWith('.jsonl') || /eval/i.test(e.name)) continue
    const first = (readText(join(dirname(setPath), e.name)) || '').split(/\r?\n/, 1)[0]
    try { const sys = JSON.parse(first).messages?.find((m) => m.role === 'system'); if (sys) return sys.content } catch { }
  }
  return null
}

const words = (s) => String(s || '').toLowerCase().replace(/<think>[\s\S]*?<\/think>/g, ' ').match(/[\p{L}\p{N}]+/gu) || []
function f1(answer, reference) {
  const a = words(answer), r = words(reference)
  if (!a.length || !r.length) return 0
  const counts = new Map(); for (const w of r) counts.set(w, (counts.get(w) || 0) + 1)
  let common = 0; for (const w of a) { const c = counts.get(w); if (c) { common++; counts.set(w, c - 1) } }
  if (!common) return 0
  const p = common / a.length, rc = common / r.length
  return (2 * p * rc) / (p + rc)
}

async function chat(model, messages, { json = false, maxTokens = 600 } = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10 * 60000)
  try {
    const r = await fetch(CFG.ollamaUrl.replace(/\/$/, '') + '/api/chat', {
      method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, stream: false, think: false, ...(json ? { format: 'json' } : {}), options: { temperature: 0, num_predict: maxTokens } }),
    })
    if (!r.ok) throw new Error(`Ollama ${r.status}: ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    return { text: (j.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(), seconds: (j.total_duration || 0) / 1e9, tokens: j.eval_count ?? null }
  } finally { clearTimeout(t) }
}

const JUDGE_PROMPT = 'You grade answers for factual coverage. Reply with JSON only: {"score": 0, 1 or 2, "reason": "one short sentence"}. ' +
  '2 = covers all required points and adds nothing contradicting them; 1 = covers some points or hedges them; 0 = misses them, contradicts them or invents facts.'

async function runEval(job, { model, setId, limit, judge }) {
  const set = evalSets().find((s) => s.id === setId)
  const rows = readJsonl(set.path).slice(0, limit > 0 ? limit : undefined)
  const system = set.kind === 'rubric' ? siblingSystemPrompt(set.path) : null
  const items = []
  job.progress = { done: 0, total: rows.length }
  for (const row of rows) {
    if (job.cancel) break
    let prompt, reference, msgs
    if (set.kind === 'chat') {
      const lastA = row.messages.map((m) => m.role).lastIndexOf('assistant')
      msgs = row.messages.slice(0, lastA); reference = row.messages[lastA]?.content || ''
      prompt = [...msgs].reverse().find((m) => m.role === 'user')?.content || ''
    } else {
      prompt = row.question; reference = row.grounded_answer_must_cover
      msgs = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }]
    }
    const item = { prompt, reference }
    try {
      const a = await chat(model, msgs)
      Object.assign(item, { answer: a.text, seconds: Math.round(a.seconds * 10) / 10, tokens: a.tokens })
      if (set.kind === 'chat') item.score = Math.round(f1(a.text, reference) * 1000) / 10
      else if (judge) {
        const g = await chat(judge, [{ role: 'system', content: JUDGE_PROMPT },
          { role: 'user', content: `Question:\n${prompt}\n\nRequired points:\n${reference}\n\nAnswer to grade:\n${a.text}` }], { json: true, maxTokens: 200 })
        let parsed = null; try { parsed = JSON.parse(g.text) } catch { }
        const sc = Number(parsed?.score)
        if ([0, 1, 2].includes(sc)) { item.score = sc * 50; item.judgeReason = String(parsed.reason || '').slice(0, 300) }
        else item.error = 'judge gave no usable score'
      }
    } catch (e) { item.error = e.name === 'AbortError' ? 'timed out' : e.message }
    items.push(item)
    job.progress.done++
  }
  const scored = items.filter((i) => typeof i.score === 'number')
  const result = {
    id: `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${model.replace(/[^\w.-]+/g, '_')}-${set.name.replace(/\.jsonl$/, '')}`,
    time: new Date().toISOString(), model, set: { name: set.name, folder: set.folder, kind: set.kind, total: set.count },
    judge: set.kind === 'rubric' ? judge || null : null,
    method: set.kind === 'chat' ? 'word overlap with the reference answer (F1, 0-100)' : judge ? `judge model ${judge}, 0/50/100 per answer` : 'answers only, not scored',
    asked: items.length, scored: scored.length, cancelled: !!job.cancel,
    score: scored.length ? Math.round((scored.reduce((s, i) => s + i.score, 0) / scored.length) * 10) / 10 : null,
    errors: items.filter((i) => i.error).length, items,
  }
  mkdirSync(CFG.evalsDir, { recursive: true })
  writeFileSync(join(CFG.evalsDir, `${result.id}.json`), JSON.stringify(result, null, 2))
  return result
}

function listEvals() {
  return listDir(CFG.evalsDir).filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => {
    const r = readJson(join(CFG.evalsDir, e.name)); if (!r) return null
    const { items, ...summary } = r; return summary
  }).filter(Boolean).sort((a, b) => String(b.time).localeCompare(String(a.time)))
}

function getEval(id) {
  if (!/^[\w.-]+$/.test(id || '')) return { error: 'bad id' }
  return readJson(join(CFG.evalsDir, `${id}.json`)) || { error: 'not found' }
}

// ------------------------------------------------------------------ research sources: local folder, optional git repo
// Where the graph and the experiments come from, in this order:
//   1. the git repo in config.json research.repoUrl (cloned to <research.dir>\repo, pulled every pullMinutes), if set
//   2. the local folder <research.dir> (default %USERPROFILE%\local-llm\research)
//   3. the SAMPLE folder: <app>\examples if it exists, else <setup folder>\research. Samples only show the formats
const gitState = { enabled: false, gitFound: null, lastPull: null, ok: null, message: '', commit: null, busy: false }
function researchRoots() {
  const R = CFG.research, roots = []
  if (R.repoUrl) roots.push({ from: 'repo', dir: R.repoDir })
  roots.push({ from: 'local', dir: R.dir }, { from: 'sample', dir: existsSync(join(APP_DIR, 'examples')) ? join(APP_DIR, 'examples') : join(CFG.setupDir, 'research') })
  return roots
}
async function gitSync(reason = 'timer') {
  const R = CFG.research
  gitState.enabled = !!R.repoUrl
  if (!R.repoUrl || gitState.busy) return gitState
  if (!/^(https:\/\/|git@|file:\/\/)[\w.@:/~-]+$/.test(R.repoUrl)) { Object.assign(gitState, { ok: false, message: 'research.repoUrl must be an https://, git@ or file:// address' }); return gitState }
  gitState.busy = true
  try {
    const v = await run(CFG.git, ['--version'], { timeout: 8000 })
    gitState.gitFound = v.ok
    if (!v.ok) { Object.assign(gitState, { ok: false, message: 'git is not installed or not on PATH; using the local folder' }); return gitState }
    // never prompt from the background: sign in once by cloning by hand (README, Research sources)
    const env = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
    let r
    if (!existsSync(join(R.repoDir, '.git'))) {
      mkdirSync(R.dir, { recursive: true })
      r = await run(CFG.git, ['clone', '--depth', '1', ...(R.repoBranch ? ['--branch', R.repoBranch] : []), R.repoUrl, R.repoDir], { timeout: 180000, env })
    } else r = await run(CFG.git, ['-C', R.repoDir, 'pull', '--ff-only'], { timeout: 120000, env })
    const head = await run(CFG.git, ['-C', R.repoDir, 'rev-parse', '--short', 'HEAD'], { timeout: 8000 })
    const commit = head.ok ? head.out.trim() : null
    if (commit && gitState.commit && commit !== gitState.commit) addEvent('git', `Research repo updated to ${commit}`)
    Object.assign(gitState, { lastPull: Date.now(), ok: r.ok, commit, message: (r.ok ? (r.out || 'up to date') : (r.err || r.out || 'git failed')).trim().split('\n').slice(-2).join(' ').slice(0, 300), reason })
  } finally { gitState.busy = false }
  return gitState
}
if (CFG.research.repoUrl) {
  gitSync('start')
  setInterval(() => gitSync('timer'), Math.max(1, Number(CFG.research.pullMinutes) || 10) * 60000).unref()
}

// ------------------------------------------------------------------ correlation graph
// Format (graph.json): { "title", "version", "sample", "nodes": [{ id, label, status, group, new }], "links": [{ source, target, status, source_ref }] }
// status is one of verified | caveat | problem | done | open. The newest non-sample *.json in a graph folder wins.
const GRAPH_STATUSES = ['verified', 'caveat', 'problem', 'done', 'open']
function findGraphFile() {
  const found = []
  for (const r of researchRoots()) {
    const d = join(r.dir, CFG.research.graphSubdir)
    for (const e of listDir(d)) if (e.isFile() && e.name.toLowerCase().endsWith('.json')) {
      const p = join(d, e.name), st = statOr(p); if (!st) continue
      found.push({ path: p, name: e.name, from: r.from, mtime: st.mtimeMs, size: st.size, sample: /\.sample\.json$/i.test(e.name) || r.from === 'sample' })
    }
  }
  const real = found.filter((f) => !f.sample).sort((a, b) => b.mtime - a.mtime)
  return real[0] || found.sort((a, b) => b.mtime - a.mtime)[0] || null
}
function graphVersion() { const f = findGraphFile(); return f ? `${f.path}|${f.mtime}|${f.size}` : null }
function getGraph() {
  const f = findGraphFile()
  if (!f) return { source: null, graph: null, errors: [], dirs: researchRoots().map((r) => join(r.dir, CFG.research.graphSubdir)) }
  const raw = readJson(f.path)
  const errors = []
  if (!raw) return { source: f, graph: null, errors: ['the file is not valid JSON'], version: graphVersion() }
  const nodesIn = Array.isArray(raw.nodes) ? raw.nodes : [], linksIn = Array.isArray(raw.links) ? raw.links : Array.isArray(raw.edges) ? raw.edges : []
  const ids = new Set(), nodes = []
  for (const n of nodesIn) {
    const id = n && (n.id ?? n.name); if (id == null || ids.has(String(id))) { errors.push(`node skipped: ${id == null ? 'no id' : `duplicate id ${id}`}`); continue }
    ids.add(String(id))
    let status = String(n.status || 'open').toLowerCase(); if (!GRAPH_STATUSES.includes(status)) { errors.push(`node ${id}: unknown status "${n.status}", shown as open`); status = 'open' }
    nodes.push({ id: String(id), label: String(n.label ?? id).slice(0, 200), status, group: n.group != null ? String(n.group).slice(0, 80) : '', new: !!n.new, note: n.note != null ? String(n.note).slice(0, 1000) : '' })
  }
  const links = []
  for (const l of linksIn) {
    const a = String(l?.source ?? ''), b = String(l?.target ?? '')
    if (!ids.has(a) || !ids.has(b)) { errors.push(`link ${a} → ${b} skipped: unknown node`); continue }
    let status = String(l.status || 'open').toLowerCase(); if (!GRAPH_STATUSES.includes(status)) status = 'open'
    links.push({ source: a, target: b, status, source_ref: l.source_ref != null ? String(l.source_ref).slice(0, 300) : '', label: l.label != null ? String(l.label).slice(0, 120) : '' })
  }
  return { source: f, version: graphVersion(), graph: { title: String(raw.title || f.name).slice(0, 200), graphVersion: raw.version ?? null, sample: !!raw.sample || f.sample, nodes, links }, errors: errors.slice(0, 50), git: gitState }
}

// ------------------------------------------------------------------ simulations
// Each simulations folder holds simulations.json:
//   { "title", "sample", "experiments": [{ "id", "title", "description", "runner": "wsl"|"windows", "command": ["python3", "e1.py"], "cwd": ".", "timeoutMinutes": 30 }] }
// An experiment reports by printing lines that start with "ND " followed by JSON:
//   ND {"progress": 0.4, "message": "..."}   ND {"metric": "error", "x": 12, "y": 0.13}   ND {"result": {"key": value}}
// Files it writes to $ND_OUT (png, svg, csv, json, txt) are listed and shown with the run.
function simManifests() {
  const out = [], seen = new Set()
  for (const r of researchRoots()) {
    const d = join(r.dir, CFG.research.simulationsSubdir), m = readJson(join(d, 'simulations.json'))
    if (!m || !Array.isArray(m.experiments)) continue
    for (const e of m.experiments) {
      const id = String(e?.id || '')
      if (!/^[\w.-]{1,60}$/.test(id) || seen.has(id) || !Array.isArray(e.command) || !e.command.length || !e.command.every((x) => typeof x === 'string')) continue
      seen.add(id)
      out.push({ id, title: String(e.title || id).slice(0, 160), description: String(e.description || '').slice(0, 600), runner: e.runner === 'windows' ? 'windows' : 'wsl',
        command: e.command.map((x) => x.slice(0, 400)), cwd: String(e.cwd || '.'), timeoutMinutes: Math.min(24 * 60, Math.max(1, Number(e.timeoutMinutes) || 30)),
        dir: d, from: r.from, sample: !!m.sample || r.from === 'sample' })
    }
  }
  return out
}
const simRuns = new Map()   // runId -> live state
const shq = (x) => `'${String(x).replace(/'/g, `'\\''`)}'`
function listSimRuns() {
  return listDir(CFG.simRunsDir).filter((e) => e.isDirectory()).map((e) => {
    const st = readJson(join(CFG.simRunsDir, e.name, 'status.json')); if (!st) return null
    const live = simRuns.get(e.name); return live ? { ...st, ...live.status } : st
  }).filter(Boolean).sort((a, b) => b.started - a.started).slice(0, 60)
}
function simEmit(runId, payload) {
  const msg = `event: sim\ndata: ${JSON.stringify({ run: runId, ...payload })}\n\n`
  for (const res of streams) res.write(msg)
}
function startSim(exp) {
  const runId = `${exp.id}-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`
  const dir = join(CFG.simRunsDir, runId), outDir = join(dir, 'out')
  mkdirSync(outDir, { recursive: true })
  const status = { id: runId, exp: exp.id, title: exp.title, sample: exp.sample, from: exp.from, runner: exp.runner, command: exp.command, started: Date.now(), ended: null, state: 'running', code: null, progress: 0, message: '' }
  const save = () => writeFileSync(join(dir, 'status.json'), JSON.stringify(status, null, 2))
  save()
  const cwd = resolve(exp.dir, exp.cwd)
  let child
  const env = { ...process.env, ND_OUT: outDir, ND_RUN_ID: runId, PYTHONUNBUFFERED: '1' }
  if (exp.runner === 'wsl') {
    const script = `cd ${shq(toWslPath(cwd))} && ND_OUT=${shq(toWslPath(outDir))} ND_RUN_ID=${shq(runId)} PYTHONUNBUFFERED=1 exec ${exp.command.map(shq).join(' ')}`
    child = spawn(CFG.wsl, ['-d', CFG.distro, '-u', CFG.wslUser, '--', 'bash', '-lc', script], { windowsHide: true, env })
  } else child = spawn(exp.command[0], exp.command.slice(1), { cwd, windowsHide: true, env })
  const live = { child, status, timer: null }
  simRuns.set(runId, live)
  addEvent('sim', `Simulation ${exp.title} started`)
  simEmit(runId, { kind: 'start', status })
  let buf = ''
  const onData = (chunk, stream) => {
    const text = chunk.toString('utf8')
    appendFileSync(join(dir, 'stdout.log'), stream === 'err' ? text.replace(/^/gm, '! ') : text)
    if (stream === 'err') return
    buf += text
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1)
      if (!line.startsWith('ND ')) continue
      let ev; try { ev = JSON.parse(line.slice(3)) } catch { continue }
      if (!ev || typeof ev !== 'object') continue
      const rec = { t: Date.now() }
      if (typeof ev.progress === 'number') { status.progress = Math.max(0, Math.min(1, ev.progress)); rec.progress = status.progress }
      if (typeof ev.message === 'string') { status.message = ev.message.slice(0, 300); rec.message = status.message }
      if (typeof ev.metric === 'string' && Number.isFinite(Number(ev.y))) Object.assign(rec, { metric: ev.metric.slice(0, 60), x: Number.isFinite(Number(ev.x)) ? Number(ev.x) : null, y: Number(ev.y) })
      if (ev.result && typeof ev.result === 'object') { rec.result = ev.result; writeFileSync(join(dir, 'result.json'), JSON.stringify(ev.result, null, 2)) }
      appendFileSync(join(dir, 'events.jsonl'), JSON.stringify(rec) + '\n')
      simEmit(runId, { kind: 'event', event: rec, progress: status.progress })
    }
  }
  child.stdout.on('data', (c) => onData(c, 'out'))
  child.stderr.on('data', (c) => onData(c, 'err'))
  live.timer = setTimeout(() => { status.message = 'stopped: time limit reached'; child.kill() }, exp.timeoutMinutes * 60000)
  const finish = (code) => {
    if (status.ended) return
    clearTimeout(live.timer)
    status.ended = Date.now(); status.code = code
    status.state = live.cancelled ? 'cancelled' : code === 0 ? 'done' : 'failed'
    if (status.state === 'done') status.progress = 1
    save(); simRuns.delete(runId)
    addEvent('sim', `Simulation ${exp.title} ${status.state}`, status.state === 'failed' ? 'warn' : 'info')
    simEmit(runId, { kind: 'end', status })
    nextQueued()
  }
  child.on('error', (e) => { appendFileSync(join(dir, 'stdout.log'), `! could not start: ${e.message}\n`); finish(-1) })
  child.on('close', (code) => finish(code))
  return runId
}
const simQueue = []
function nextQueued() { if (!simRuns.size && simQueue.length) startSim(simQueue.shift()) }
function getSimRun(id) {
  if (!/^[\w.-]+$/.test(id || '')) return { error: 'bad id' }
  const dir = join(CFG.simRunsDir, id)
  const st = readJson(join(dir, 'status.json')); if (!st) return { error: 'not found' }
  const live = simRuns.get(id)
  const events = (readText(join(dir, 'events.jsonl')) || '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  const outputs = listDir(join(dir, 'out')).filter((e) => e.isFile() && /\.(png|svg|csv|json|txt)$/i.test(e.name)).map((e) => ({ name: e.name, size: statOr(join(dir, 'out', e.name))?.size ?? 0 }))
  return { status: live ? { ...st, ...live.status } : st, events, result: readJson(join(dir, 'result.json')), outputs, log: tailFile(join(dir, 'stdout.log'), 24 * 1024)?.text || '' }
}
const SIM_MIME = { '.png': 'image/png', '.svg': 'image/svg+xml', '.csv': 'text/plain; charset=utf-8', '.json': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8' }
function simFile(run, name) {
  if (!/^[\w.-]+$/.test(run || '') || !/^[\w. -]+\.(png|svg|csv|json|txt)$/i.test(name || '')) return null
  const p = join(CFG.simRunsDir, run, 'out', name)
  return statOr(p)?.isFile() ? p : null
}

// ------------------------------------------------------------------ actions (confirmed in the page)
const AU = () => join(CFG.setupDir, 'auto-update')
const ACTIONS = {
  rollback: { script: 'model-version.ps1', args: () => ['-Rollback'], label: 'Roll back to the previous version' },
  use: { script: 'model-version.ps1', args: (a) => ['-Use', a.version], label: 'Point the model at a version', needsVersion: true },
  'use-base': { script: 'model-version.ps1', args: () => ['-UseBase'], label: 'Point the model at its base model' },
  'schedule-enable': { script: 'install-schedule.ps1', args: () => ['-Enable'], label: 'Resume the nightly schedule' },
  'schedule-disable': { script: 'install-schedule.ps1', args: () => ['-Disable'], label: 'Pause the nightly schedule' },
  'nightly-dry-run': { script: 'nightly-retrain.ps1', args: () => ['-DryRun'], label: 'Dry run of the nightly job', timeout: 10 * 60000 },
  'nightly-run': { script: 'nightly-retrain.ps1', args: () => [], label: 'Run the nightly job now (with its checks)', timeout: 6 * 3600000, background: true },
}
const jobs = new Map()

async function doAction(body) {
  if (body?.action === 'eval') return startEval(body)
  if (body?.action === 'sim-run' || body?.action === 'sim-run-all') {
    const exps = simManifests()
    const pick = body.action === 'sim-run-all' ? exps.filter((e) => !e.sample || exps.every((x) => x.sample)) : exps.filter((e) => e.id === String(body.exp || ''))
    if (!pick.length) return { status: 400, body: { error: 'no such experiment' } }
    for (const e of pick) { if (simRuns.size) simQueue.push(e); else startSim(e) }
    return { status: 202, body: { queued: pick.map((e) => e.id), note: pick.length > 1 ? `${pick.length} experiments run one after another.` : 'Started.' } }
  }
  if (body?.action === 'sim-cancel') {
    simQueue.length = 0
    const live = simRuns.get(String(body.run || ''))
    if (live) { live.cancelled = true; live.child.kill() }
    return { status: 200, body: { ok: !!live } }
  }
  if (body?.action === 'git-pull') {
    if (!CFG.research.repoUrl) return { status: 400, body: { error: 'No repo is set. Add research.repoUrl to config.json.' } }
    const g = await gitSync('manual'); return { status: 200, body: { ok: g.ok, output: `${g.message}${g.commit ? `\ncommit ${g.commit}` : ''}` } }
  }
  if (body?.action === 'eval-cancel') { const j = jobs.get(String(body.job || '')); if (j && !j.done) j.cancel = true; return { status: 200, body: { ok: !!j } } }
  const a = ACTIONS[body?.action]
  if (!a) return { status: 400, body: { error: 'unknown action' } }
  if (a.needsVersion) {
    const v = String(body.version || '')
    const names = (await getOllama()).models.map((m) => m.name.replace(/:latest$/, ''))
    if (!/^[\w.:-]+$/.test(v) || !names.includes(v)) return { status: 400, body: { error: 'that version is not installed' } }
  }
  const script = join(AU(), a.script)
  if (!existsSync(script)) return { status: 404, body: { error: `${a.script} not found in ${AU()}` } }
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...a.args(body)]
  cache.clear()
  if (a.background) {
    const id = randomBytes(6).toString('hex')
    const job = { id, action: body.action, label: a.label, started: Date.now(), done: false, result: null }
    jobs.set(id, job)
    run(CFG.powershell, args, { timeout: a.timeout }).then((r) => { job.done = true; job.result = { ok: r.ok, code: r.code, out: (r.out + r.err).slice(-20000) }; cache.clear() })
    return { status: 202, body: { job: id, label: a.label, note: 'Started. Progress is in the newest nightly log.' } }
  }
  const r = await run(CFG.powershell, args, { timeout: a.timeout || 120000 })
  cache.clear()
  return { status: 200, body: { ok: r.ok, code: r.code, label: a.label, output: (r.out + (r.err ? `\n${r.err}` : '')).trim().slice(-20000) } }
}

async function startEval(body) {
  const names = (await getOllama()).models.map((m) => m.name.replace(/:latest$/, ''))
  const model = String(body.model || ''), judge = body.judge ? String(body.judge) : null
  if (!names.includes(model)) return { status: 400, body: { error: 'that model is not installed' } }
  if (judge && !names.includes(judge)) return { status: 400, body: { error: 'the judge model is not installed' } }
  const set = evalSets().find((x) => x.id === body.set)
  if (!set) return { status: 400, body: { error: 'unknown eval set' } }
  if ([...jobs.values()].some((j) => j.action === 'eval' && !j.done)) return { status: 409, body: { error: 'an evaluation is already running' } }
  const limit = Math.max(0, Math.min(1000, parseInt(body.limit, 10) || 0))
  const id = randomBytes(6).toString('hex')
  const job = { id, action: 'eval', label: `Evaluate ${model} on ${set.name}`, started: Date.now(), done: false, result: null, progress: { done: 0, total: limit || set.count } }
  jobs.set(id, job)
  runEval(job, { model, setId: set.id, limit, judge: set.kind === 'rubric' ? judge : null })
    .then((r) => { job.done = true; job.result = { ok: true, id: r.id, score: r.score } })
    .catch((e) => { job.done = true; job.result = { ok: false, error: e.message } })
  return { status: 202, body: { job: id, label: job.label } }
}

// ------------------------------------------------------------------ live stream (server-sent events)
// While a window is open, sample the GPU and Ollama every 2 seconds, keep the last 10 minutes, and push each
// sample to the page. Also note events (model loaded or unloaded, nightly result, jobs) for the live feed.
const SAMPLE_MS = Number(process.env.ND_SAMPLE_MS || 2000)
const history = [], events = [], streams = new Set()
let sampling = null, lastNightlyMtime = null, lastLoaded = null, hotSince = null, lastGraphVersion
function addEvent(kind, text, level = 'info') {
  const e = { t: Date.now(), kind, text, level }
  events.push(e); if (events.length > 80) events.shift()
  return e
}
async function sampleOnce() {
  cache.delete('gpu'); cache.delete('ollama')
  const [g, o] = await Promise.all([getGpu(), getOllama()])
  const gpu = g.gpus?.[0] || null
  const loaded = o.loaded.map((m) => ({ name: m.name.replace(/:latest$/, ''), gpuPct: m.gpuPct, size: m.size, sizeVram: m.sizeVram }))
  const fresh = []
  const names = new Set(loaded.map((m) => m.name))
  if (lastLoaded) {
    for (const n of names) if (!lastLoaded.has(n)) fresh.push(addEvent('model', `${n} loaded into memory`))
    for (const n of lastLoaded) if (!names.has(n)) fresh.push(addEvent('model', `${n} released from memory`))
  }
  lastLoaded = names
  if (lastLoaded && o.up === false && !events.some((e) => e.kind === 'ollama' && Date.now() - e.t < 60000)) fresh.push(addEvent('ollama', 'Ollama not answering', 'warn'))
  if (gpu?.tempC != null) {
    if (gpu.tempC >= 87) { if (!hotSince) { hotSince = Date.now(); fresh.push(addEvent('gpu', `GPU at ${gpu.tempC}°C`, 'warn')) } }
    else if (gpu.tempC < 80) hotSince = null
  }
  const st = statOr(join(CFG.autoUpdateDir, 'last-run.json'))
  if (st && lastNightlyMtime !== null && st.mtimeMs !== lastNightlyMtime) {
    const lr = readJson(join(CFG.autoUpdateDir, 'last-run.json'))
    if (lr) fresh.push(addEvent('nightly', `Nightly run ${lr.result}${lr.reason ? `: ${lr.reason}` : ''}`, lr.result === 'failed' ? 'warn' : 'info'))
  }
  if (st) lastNightlyMtime = st.mtimeMs; else if (lastNightlyMtime === null) lastNightlyMtime = 0
  for (const j of jobs.values()) if (j.done && !j.announced) {
    j.announced = true
    fresh.push(addEvent('job', j.result?.ok === false ? `${j.label} failed` : `${j.label} finished${j.result?.score != null ? `, score ${j.result.score}` : ''}`, j.result?.ok === false ? 'warn' : 'info'))
  }
  const gv = graphVersion()
  if (gv !== lastGraphVersion) {
    if (lastGraphVersion !== undefined) { fresh.push(addEvent('graph', 'Correlation graph updated')); for (const res of streams) res.write(`event: graph\ndata: ${JSON.stringify({ version: gv })}\n\n`) }
    lastGraphVersion = gv
  }
  const sample = { t: Date.now(), util: gpu?.util ?? null, memUsed: gpu?.memUsedMiB ?? null, memTotal: gpu?.memTotalMiB ?? null, temp: gpu?.tempC ?? null, power: gpu?.powerW ?? null, ollamaUp: o.up, loaded }
  history.push(sample); while (history.length > 600000 / SAMPLE_MS) history.shift()
  const msg = `event: sample\ndata: ${JSON.stringify({ sample, events: fresh })}\n\n`
  for (const res of streams) res.write(msg)
}
function startSampling() {
  if (sampling) return
  const tick = async () => {
    try { await sampleOnce() } catch (e) { console.error('sample failed:', e.message) }
    sampling = streams.size ? setTimeout(tick, SAMPLE_MS) : null
  }
  sampling = setTimeout(tick, 0)
}
function openStream(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff' })
  res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ history, events: events.slice(-30), sampleMs: SAMPLE_MS })}\n\n`)
  streams.add(res)
  const ping = setInterval(() => { lastHit = Date.now(); res.write(': keep-alive\n\n') }, 15000)
  req.on('close', () => { clearInterval(ping); streams.delete(res) })
  startSampling()
}

// ------------------------------------------------------------------ http
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' }
const PUBLIC = join(APP_DIR, 'public')
let lastHit = Date.now()

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers })
  res.end(data)
}

function hostOk(req) {
  const h = (req.headers.host || '').toLowerCase()
  return h === `127.0.0.1:${CFG.port}` || h === `localhost:${CFG.port}`
}

async function readBody(req) {
  let s = ''
  for await (const chunk of req) { s += chunk; if (s.length > 10000) throw new Error('too large') }
  return s ? JSON.parse(s) : {}
}

const routes = {
  '/api/ping': async () => ({ app: 'ninth-dimension-ml', version: VERSION }),
  '/api/session': async () => ({ token: TOKEN, version: VERSION, setupDir: CFG.setupDir, autoUpdateDir: CFG.autoUpdateDir, distro: CFG.distro, baseNames: CFG.baseNames, actions: Object.fromEntries(Object.entries(ACTIONS).map(([k, v]) => [k, v.label])) }),
  '/api/ollama': getOllama,
  '/api/gpu': getGpu,
  '/api/versions': getVersions,
  '/api/nightly': getNightly,
  '/api/dataset': async () => getDataset(),
  '/api/harness': async () => getHarness(),
  '/api/datasets': async () => getDatasets(),
  '/api/runs': async (q) => getRuns(q.get('wake') === '1'),
  '/api/log': async (q) => getLog(q.get('name')),
  '/api/jobs': async () => [...jobs.values()].sort((a, b) => b.started - a.started).slice(0, 10),
  '/api/disk': getDisk,
  '/api/evals': async () => ({ sets: evalSets().map(({ path, ...x }) => x), results: listEvals(), dir: CFG.evalsDir }),
  '/api/eval': async (q) => getEval(q.get('id')),
  '/api/graph': async () => getGraph(),
  '/api/sources': async () => ({ roots: researchRoots(), git: gitState, research: { dir: CFG.research.dir, repoUrl: CFG.research.repoUrl, pullMinutes: CFG.research.pullMinutes } }),
  '/api/sims': async () => ({ experiments: simManifests().map(({ dir, ...e }) => e), runs: listSimRuns(), queue: simQueue.map((e) => e.id), dirs: researchRoots().map((r) => join(r.dir, CFG.research.simulationsSubdir)), git: gitState }),
  '/api/sim-run': async (q) => getSimRun(q.get('id')),
  '/api/overview': async () => {
    const [ol, gpu, ver, nightly, disk] = await Promise.all([getOllama(), getGpu(), getVersions(), getNightly(), getDisk()])
    return { ollama: ol, gpu, versions: ver, disk: { drive: disk.drive, free: disk.free, total: disk.total, low: disk.low, needGB: disk.needGB }, nightly: { task: nightly.task, lastRun: nightly.lastRun, trainingActive: nightly.trainingActive, dirExists: nightly.dirExists }, dataset: getDataset(), harness: getHarness() }
  },
}

const server = createServer(async (req, res) => {
  lastHit = Date.now()
  if (!hostOk(req)) return send(res, 421, { error: 'wrong host' })
  const url = new URL(req.url, `http://${req.headers.host}`)
  try {
    if (url.pathname === '/api/stream') return openStream(req, res)
    if (url.pathname === '/api/sim-file') {
      const f = simFile(url.searchParams.get('run'), url.searchParams.get('name'))
      if (!f) return send(res, 404, { error: 'not found' })
      res.writeHead(200, { 'Content-Type': SIM_MIME[extname(f).toLowerCase()], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Content-Disposition': 'inline' })
      return createReadStream(f).pipe(res)
    }
    if (url.pathname === '/api/action') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST only' })
      const origin = req.headers.origin
      if (req.headers['x-nd-token'] !== TOKEN || (origin && origin !== `http://${req.headers.host}`)) return send(res, 403, { error: 'refused' })
      const r = await doAction(await readBody(req))
      return send(res, r.status, r.body)
    }
    if (url.pathname.startsWith('/api/')) {
      const fn = routes[url.pathname]
      if (!fn) return send(res, 404, { error: 'no such endpoint' })
      if (req.method !== 'GET') return send(res, 405, { error: 'GET only' })
      return send(res, 200, await fn(url.searchParams))
    }
    // static
    let p = decodeURIComponent(url.pathname)
    if (p === '/') p = '/index.html'
    const file = resolve(PUBLIC, '.' + p)
    if (!file.startsWith(PUBLIC + sep) || !statOr(file)?.isFile()) return send(res, 404, { error: 'not found' })
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'" })
    createReadStream(file).pipe(res)
  } catch (e) {
    send(res, 500, { error: e.message })
  }
})

if (process.argv.includes('--check')) {
  const [o, g, n, h, d] = await Promise.all([getOllama(), getGpu(), getNightly(), Promise.resolve(getHarness()), Promise.resolve(getDatasets())])
  console.log(JSON.stringify({ config: { ...CFG }, ollama: { up: o.up, version: o.version, models: o.models.length, loaded: o.loaded, error: o.error }, gpu: g, nightly: { task: n.task, lastRun: n.lastRun, logs: n.logs.length }, harness: h, datasets: d.files.length }, null, 2))
  process.exit(0)
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.error(`Port ${CFG.port} is in use. Ninth Dimension ML may already be running: http://127.0.0.1:${CFG.port}`); process.exit(2) }
  throw e
})
server.listen(CFG.port, '127.0.0.1', () => console.log(`Ninth Dimension ML ${VERSION} on http://127.0.0.1:${CFG.port}`))

// quit by itself once the window has been closed for a while (the page polls while it is open)
const idleMin = Number(CFG.idleExitMinutes) || 0
if (idleMin > 0) setInterval(() => {
  const busy = [...jobs.values()].some((j) => !j.done) || simRuns.size > 0
  if (!busy && !streams.size && Date.now() - lastHit > idleMin * 60000) { console.log('Idle, exiting.'); process.exit(0) }
}, 30000).unref()
