// End-to-end test of server.mjs against a mock Ollama, fake nvidia-smi / powershell / wsl commands and
// fixture files in the real formats written by auto-update\ and train.py. Runs on Linux or Windows with Node 22+.
//   node tests/test_server.mjs
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const T = mkdtempSync(join(tmpdir(), 'ndml-'))
const w = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, typeof s === 'string' || Buffer.isBuffer(s) ? s : JSON.stringify(s, null, 2)) }

// ---------------------------------------------------------------- fixtures
const AU = join(T, 'local-llm', 'auto-update')
w(join(AU, 'config.json'), { baseName: 'demo-qwen4b', preset: 'local-4b-qlora' })
w(join(AU, 'current.txt'), '\uFEFFdemo-qwen4b-v20261221-0230\r\n')
w(join(AU, 'history.json'), [
  { version: 'demo-qwen4b-v20261220-0230', time: '2026-12-20T02:58:00', examples: 64, newExamples: 64, rated: 10, loss: 1.2034, healthy: true, promoted: true },
  { version: 'demo-qwen4b-v20261221-0230', time: '2026-12-21T03:01:00', examples: 91, newExamples: 27, rated: 14, loss: 1.0412, healthy: true, promoted: true },
])
w(join(AU, 'last-run.json'), { time: '2026-12-21T03:02:10', result: 'trained', reason: 'promoted', version: 'demo-qwen4b-v20261221-0230', log: 'x' })
w(join(AU, 'data', 'last-report.json'), { createdAt: '2026-12-21T02:31:00Z', sessions: 40, sessionsSkipped: 3, total: 91, fromHarness: 80, keptFromDeleted: 1, curated: 10, rated: 14, newSinceLastTrain: 27, removedSinceLastTrain: 0, selection: 'thumbs-up-or-teacher', turnsNotUsed: { 'used tools': 120, 'local model answer without thumbs up': 33 } })
w(join(AU, 'data', 'dataset.jsonl'), Array.from({ length: 91 }, (_, i) => JSON.stringify({ messages: [{ role: 'user', content: `q${i}` }, { role: 'assistant', content: 'a' }] })).join('\n') + '\n')
w(join(AU, 'curated', 'mine.jsonl'), '{"messages":[]}\n{"messages":[]}\n')
w(join(AU, 'exclude-sessions.txt'), '# comment\nabc\ndef\n')
w(join(AU, 'logs', 'nightly-20261221-0230.log'), '2026-12-21 02:30 start\nTraining demo-qwen4b-v20261221-0230 on 91 examples\n')
// transformers prints logs both as numbers and (newer versions) as strings; cover both, plus an eval line
const trainLog = ['==> 2026-12-21T02:31:00 training demo-qwen4b-v20261221-0230',
  "{'loss': 2.1023, 'grad_norm': 1.2, 'learning_rate': 0.0002, 'epoch': 0.1}",
  "{'loss': '1.8', 'grad_norm': '1.1', 'learning_rate': '0.00018', 'epoch': '0.2'}",
  "{'loss': 1.5512, 'grad_norm': 0.9, 'learning_rate': 0.00016, 'epoch': 0.3}",
  "{'eval_loss': 1.7, 'eval_runtime': 3.1, 'epoch': 1.0}",
  "{'train_runtime': 300.1, 'train_loss': 1.8, 'epoch': 2.0}",
  'GGUF_READY demo-qwen4b-v20261221-0230.Q4_K_M.gguf 2.6G'].join('\r\n')
w(join(AU, 'logs', 'train-demo-qwen4b-v20261221-0230.log'), trainLog)
w(join(AU, 'logs', 'evil.txt'), 'should not be listed')

const DSH = join(T, '.dsh')
for (const id of ['s1', 's2', 's3']) w(join(DSH, 'sessions', id, 'session.v4.jsonl.zstd'), 'x')

const SETUP = join(T, 'setup')
const SYS = 'You are the research assistant.'
const conv = (q, a) => JSON.stringify({ messages: [{ role: 'system', content: SYS }, { role: 'user', content: q }, { role: 'assistant', content: a }] })
w(join(SETUP, 'datasets', 'demo_set', 'demo_train.jsonl'), [conv('a', 'b'), conv('c', 'd'), conv('e', 'f')].join('\n') + '\n')
w(join(SETUP, 'datasets', 'demo_set', 'demo_eval.jsonl'), [conv('What does the meter read?', 'A steady value that needs direct checking'), conv('Second?', 'alpha beta gamma')].join('\n') + '\n')
w(join(SETUP, 'datasets', 'demo_set', 'demo_eval_questions.jsonl'), [
  JSON.stringify({ question: 'Is it a fixed rule?', grounded_answer_must_cover: 'No: a rule of thumb.' }),
  JSON.stringify({ question: 'Explain it.', grounded_answer_must_cover: 'Step by step.' })].join('\n') + '\n')
const LAD = join(T, 'AppData', 'Local')
w(join(LAD, 'Packages', 'CanonicalGroupLimited.Ubuntu24.04LTS_79rhkp1fndgsc', 'LocalState', 'ext4.vhdx'), Buffer.alloc(4096))
const OMODELS = join(T, '.ollama', 'models')
w(join(OMODELS, 'blobs', 'sha256-aaa'), Buffer.alloc(2048)); w(join(OMODELS, 'manifests', 'x'), '{}')
w(join(SETUP, 'datasets', 'demo_set', 'build', 'extracted_intermediate.jsonl'), '{"skip":1}\n')
w(join(SETUP, 'finetune', 'data', 'sample.jsonl'), '{"a":1}\n')
const scriptsLog = join(T, 'ps-calls.log')
for (const s of ['model-version.ps1', 'install-schedule.ps1', 'nightly-retrain.ps1']) w(join(SETUP, 'auto-update', s), '# fake')

// research samples shipped in the setup folder, a local research folder and a git repo
import { cpSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
cpSync(existsSync(join(APP, 'examples')) ? join(APP, 'examples') : join(APP, '..', 'research'), join(SETUP, 'research'), { recursive: true })
const RLOCAL = join(T, 'research-local')
const BARE = join(T, 'bare.git'), WORK = join(T, 'work')
execFileSync('git', ['init', '-q', '--bare', BARE]); execFileSync('git', ['init', '-q', WORK])
w(join(WORK, 'graph', 'graph.json'), { title: 'Repo graph', nodes: [{ id: 'a', label: 'A', status: 'verified' }, { id: 'b', label: 'B', status: 'problem' }, { id: 'c', label: 'C', status: 'weird' }], links: [{ source: 'a', target: 'b', status: 'caveat', source_ref: 'sec 1' }, { source: 'a', target: 'zz' }] })
const gitc = (...a) => execFileSync('git', ['-C', WORK, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a])
gitc('add', '.'); gitc('commit', '-qm', 'one'); gitc('push', '-q', BARE, 'HEAD:main')
const RUNS = join(T, 'wsl-root', 'finetune', 'runs')
w(join(RUNS, 'test-run', 'train_config.json'), { preset: 'local-4b-qlora', train_examples: 25, epochs: 1, max_steps: 30, final_loss: 1.9, peak_gpu_gb: 5.1 })
mkdirSync(join(RUNS, 'test-run', 'lora'), { recursive: true })
const nowS = Date.now() / 1000
w(join(RUNS, 'demo-ft-4b', 'metrics.jsonl'), [
  { event: 'start', max_steps: 340, time: nowS - 100 }, { step: 1, max_steps: 340, loss: 2.4, learning_rate: 0.0002, time: nowS - 90 },
  { step: 2, max_steps: 340, loss: 2.1, time: nowS - 80 }, { step: 10, max_steps: 340, loss: 1.7, time: nowS - 10 },
  { step: 10, max_steps: 340, eval_loss: 1.9, time: nowS - 5 }].map((x) => JSON.stringify(x)).join('\n') + '\n')
w(join(RUNS, 'manual-run', 'checkpoints', 'checkpoint-4', 'trainer_state.json'), { log_history: [{ step: 1, loss: 2.0 }, { step: 2, loss: 1.6 }] })
w(join(RUNS, 'manual-run', 'checkpoints', 'checkpoint-8', 'trainer_state.json'), { log_history: [{ step: 1, loss: 2.0 }, { step: 2, loss: 1.6 }, { step: 4, loss: 1.3 }, { step: 4, eval_loss: 1.5 }] })

// ---------------------------------------------------------------- fake commands
const BIN = join(T, 'bin'); mkdirSync(BIN)
const isWin = process.platform === 'win32'
function fake(name, js) {
  const p = join(BIN, `${name}.mjs`)
  writeFileSync(p, js)
  if (isWin) { writeFileSync(join(BIN, `${name}.cmd`), `@node "${p}" %*\r\n`); return join(BIN, `${name}.cmd`) }
  const sh = join(BIN, name); writeFileSync(sh, `#!/bin/sh\nexec node "${p}" "$@"\n`); chmodSync(sh, 0o755); return sh
}
const nvsmi = fake('nvidia-smi', `console.log('NVIDIA GeForce RTX 4070, 37, 6656, 8188, 61, 54.20, 610.91')`)
const ps = fake('powershell', `
import { appendFileSync } from 'node:fs'
const a = process.argv.slice(2)
appendFileSync(${JSON.stringify(scriptsLog)}, JSON.stringify(a) + '\\n')
if (a.includes('-Command')) { console.log(JSON.stringify({ exists: true, state: 'Ready', next: '2026-12-22T02:30:00', last: '2026-12-21T02:30:00', lastResult: 0 })) }
else { const f = a[a.indexOf('-File') + 1]; console.log('ran ' + f.split(/[\\\\/]/).pop() + ' ' + a.slice(a.indexOf('-File') + 2).join(' ')) }
`)
const wsl = fake('wsl', `
import { spawnSync } from 'node:child_process'
const a = process.argv.slice(2)
if (a[0] === '-l') { process.stdout.write(Buffer.from('\\uFEFFUbuntu-24.04\\r\\n', 'utf16le')); process.exit(0) }
const i = a.indexOf('--'); const r = spawnSync(a[i + 1], a.slice(i + 2), { stdio: 'inherit' }); process.exit(r.status ?? 1)
`)

// ---------------------------------------------------------------- mock Ollama
const GB = 1024 ** 3
const chatCalls = []
const ollama = createServer((req, res) => {
  const j = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
  if (req.url === '/api/version') return j({ version: '0.40.24' })
  if (req.url === '/api/tags') return j({ models: [
    { name: 'qwen3.5-9b-16k:latest', size: 6.6 * GB, modified_at: '2026-12-19T10:00:00Z', digest: 'abcdef1234567890', details: { family: 'qwen35', parameter_size: '9.7B', quantization_level: 'Q4_K_M' } },
    { name: 'demo-qwen4b:latest', size: 2.6 * GB, modified_at: '2026-12-21T03:00:00Z', digest: '111', details: {} },
    { name: 'demo-qwen4b-v20261220-0230:latest', size: 2.6 * GB, modified_at: '2026-12-20T03:00:00Z', digest: '222', details: {} },
    { name: 'demo-qwen4b-v20261221-0230:latest', size: 2.6 * GB, modified_at: '2026-12-21T03:00:00Z', digest: '333', details: {} },
  ] })
  if (req.url === '/api/chat' && req.method === 'POST') {
    let b = ''; req.on('data', (c) => { b += c }); req.on('end', () => {
      const q = JSON.parse(b); chatCalls.push(q)
      if (q.format === 'json') return j({ message: { content: '{"score": 2, "reason": "covers it"}' }, total_duration: 1e9, eval_count: 9 })
      const user = q.messages.filter((m) => m.role === 'user').at(-1).content
      return j({ message: { content: user === 'What does the meter read?' ? '<think>hm</think>A steady value needing checking' : 'something else' }, total_duration: 2e9, eval_count: 20 })
    }); return
  }
  if (req.url === '/api/ps') return j({ models: [{ name: 'qwen3.5-9b-16k:latest', size: 6.5 * GB, size_vram: 6.5 * GB * 0.85, expires_at: '2026-12-21T10:05:00Z', context_length: 16384 }] })
  res.writeHead(404); res.end()
})
await new Promise((r) => ollama.listen(0, '127.0.0.1', r))
const OPORT = ollama.address().port

// ---------------------------------------------------------------- start server
const PORT = 17000 + Math.floor(Math.random() * 2000)
const cfgFile = join(T, 'config.json')
w(cfgFile, { port: PORT, ollamaUrl: `http://127.0.0.1:${OPORT}`, setupDir: SETUP, autoUpdateDir: AU, dshHome: DSH, finetuneDir: join(T, 'wsl-root', 'finetune'),
  powershell: ps, wsl, nvidiaSmi: nvsmi, idleExitMinutes: 0, baseNames: ['demo-qwen4b', 'demo-ft-4b'], evalsDir: join(T, 'evals'), ollamaModelsDir: OMODELS, customModelsDir: join(T, 'custom'),
  research: { dir: RLOCAL, repoUrl: `file://${BARE}`, repoBranch: 'main', pullMinutes: 60 }, simRunsDir: join(T, 'simruns') })
const srv = spawn(process.execPath, [join(APP, 'server.mjs')], { env: { ...process.env, ND_CONFIG: cfgFile, USERPROFILE: T, LOCALAPPDATA: LAD, ND_SAMPLE_MS: '300' }, stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((res, rej) => { srv.stdout.on('data', (d) => { if (String(d).includes('Ninth Dimension ML')) res() }); srv.on('exit', (c) => rej(new Error(`server exited ${c}`))) })
const base = `http://127.0.0.1:${PORT}`
const get = async (p, headers) => { const r = await fetch(base + p, { headers }); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() } }

let passed = 0
async function test(name, fn) { try { await fn(); passed++; console.log(`ok   ${name}`) } catch (e) { console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); process.exitCode = 1 } }

try {
  await test('static page and assets', async () => {
    const r = await get('/'); assert.equal(r.status, 200); assert.match(r.body, /Ninth Dimension ML/)
    for (const p of ['/app.js', '/app.css', '/icon.svg', '/manifest.webmanifest', '/icon-192.png']) assert.equal((await get(p)).status, 200, p)
  })
  await test('bundled libraries and fonts are served', async () => {
    for (const p of ['/vendor/echarts.min.js', '/vendor/fonts/michroma-latin-400-normal.woff2', '/vendor/fonts/ibm-plex-sans-latin-400-normal.woff2', '/vendor/fonts/ibm-plex-mono-latin-400-normal.woff2'])
      assert.equal((await fetch(base + p)).status, 200, p)
    const csp = (await fetch(base + '/')).headers.get('content-security-policy'); assert.match(csp, /font-src 'self'/); assert.doesNotMatch(csp, /unsafe/)
  })
  await test('live stream: hello with history, then samples with GPU and loaded model', async () => {
    const ctl = new AbortController()
    const r = await fetch(base + '/api/stream', { signal: ctl.signal })
    assert.match(r.headers.get('content-type'), /text\/event-stream/)
    const reader = r.body.getReader(); let buf = ''
    const t0 = Date.now()
    while (!(buf.includes('event: hello') && (buf.match(/event: sample/g) || []).length >= 2) && Date.now() - t0 < 5000) buf += new TextDecoder().decode((await reader.read()).value)
    ctl.abort()
    const hello = JSON.parse(buf.split('event: hello\ndata: ')[1].split('\n')[0]); assert.ok(Array.isArray(hello.history)); assert.equal(hello.sampleMs, 300)
    const sample = JSON.parse(buf.split('event: sample\ndata: ')[1].split('\n')[0]).sample
    assert.equal(sample.util, 37); assert.equal(sample.memTotal, 8188); assert.equal(sample.loaded[0].name, 'qwen3.5-9b-16k'); assert.equal(sample.loaded[0].gpuPct, 85)
  })
  await test('path traversal refused', async () => {
    assert.equal((await get('/../server.mjs')).status, 404)
    assert.equal((await get('/%2e%2e/config.default.json')).status, 404)
  })
  await test('wrong Host header refused (DNS rebinding)', async () => {
    const r = await new Promise((res) => {
      import('node:http').then(({ request }) => {
        const q = request({ host: '127.0.0.1', port: PORT, path: '/api/session', headers: { Host: 'evil.example:80' } }, (x) => res(x.statusCode)); q.end()
      })
    })
    assert.equal(r, 421)
  })
  await test('ollama: models, loaded, GPU/CPU split', async () => {
    const { body: o } = await get('/api/ollama')
    assert.equal(o.up, true); assert.equal(o.version, '0.40.24'); assert.equal(o.models.length, 4)
    assert.equal(o.loaded[0].gpuPct, 85); assert.equal(o.loaded[0].cpuPct, 15); assert.equal(o.loaded[0].context, 16384)
  })
  await test('gpu from nvidia-smi', async () => {
    const { body: g } = await get('/api/gpu')
    assert.equal(g.ok, true); assert.equal(g.gpus[0].memTotalMiB, 8188); assert.equal(g.gpus[0].util, 37); assert.equal(g.gpus[0].driver, '610.91')
  })
  await test('versions: current (BOM + CRLF), installed, history', async () => {
    const { body: v } = await get('/api/versions')
    const b = v.bases.find((x) => x.base === 'demo-qwen4b')
    assert.equal(b.current, 'demo-qwen4b-v20261221-0230'); assert.deepEqual(b.installed, ['demo-qwen4b-v20261221-0230', 'demo-qwen4b-v20261220-0230'])
    assert.equal(b.history.length, 2); assert.equal(b.managedByNightly, true)
    const ft = v.bases.find((x) => x.base === 'demo-ft-4b'); assert.equal(ft.present, false)
  })
  await test('nightly: task, last run, logs (only log names)', async () => {
    const { body: n } = await get('/api/nightly')
    assert.equal(n.task.state, 'Ready'); assert.equal(n.lastRun.result, 'trained')
    assert.deepEqual(n.logs.map((l) => l.name).sort(), ['nightly-20261221-0230.log', 'train-demo-qwen4b-v20261221-0230.log'])
  })
  await test('log viewer: whitelisted names only', async () => {
    assert.match((await get('/api/log?name=nightly-20261221-0230.log')).body.text, /start/)
    assert.ok((await get('/api/log?name=evil.txt')).body.error)
    assert.ok((await get('/api/log?name=..%5C..%5Cconfig.json')).body.error)
  })
  await test('dataset report, counts, curated, exclusions', async () => {
    const { body: d } = await get('/api/dataset')
    assert.equal(d.report.total, 91); assert.equal(d.datasetExamples, 91); assert.equal(d.curated[0].examples, 2); assert.equal(d.excludedSessions, 2)
  })
  await test('harness sessions', async () => { const { body: h } = await get('/api/harness'); assert.equal(h.sessions, 3) })
  await test('datasets on disk (skips build/)', async () => {
    const { body: f } = await get('/api/datasets')
    const names = f.files.map((x) => x.name)
    assert.ok(names.includes('demo_train.jsonl')); assert.ok(names.includes('sample.jsonl')); assert.ok(!names.includes('extracted_intermediate.jsonl'))
    assert.equal(f.files.find((x) => x.name === 'demo_train.jsonl').examples, 3)
  })
  await test('training: nightly log loss curve (numbers and strings) + WSL runs via probe', async () => {
    const { body: r } = await get('/api/runs')
    const n = r.nightly[0]
    assert.deepEqual(n.loss.train.map((p) => p[1]), [2.1023, 1.8, 1.5512]); assert.equal(n.loss.eval.length, 1); assert.equal(n.finished, true)
    assert.equal(r.wsl.running, true); assert.equal(r.wsl.read, true)
    const manual = r.wsl.runs.find((x) => x.name === 'manual-run')
    assert.deepEqual(manual.loss.train, [[1, 2.0], [2, 1.6], [4, 1.3]]); assert.deepEqual(manual.loss.eval, [[4, 1.5]])
    const tr = r.wsl.runs.find((x) => x.name === 'test-run'); assert.equal(tr.config.final_loss, 1.9); assert.equal(tr.hasLora, true); assert.equal(tr.loss, null)
  })
  await test('overview bundles everything', async () => {
    const { body: o } = await get('/api/overview')
    assert.equal(o.ollama.up, true); assert.equal(o.nightly.task.exists, true); assert.equal(o.harness.sessions, 3); assert.equal(o.dataset.report.total, 91)
  })
  await test('actions need the session token and same origin', async () => {
    const r1 = await fetch(base + '/api/action', { method: 'POST', body: JSON.stringify({ action: 'rollback' }) }); assert.equal(r1.status, 403)
    const { body: s } = await get('/api/session')
    const r2 = await fetch(base + '/api/action', { method: 'POST', headers: { 'X-ND-Token': s.token, Origin: 'http://evil.example' }, body: JSON.stringify({ action: 'rollback' }) }); assert.equal(r2.status, 403)
    assert.equal((await get('/api/action')).status, 405)
  })
  await test('rollback / use / schedule run the existing scripts', async () => {
    const { body: s } = await get('/api/session')
    const call = (b) => fetch(base + '/api/action', { method: 'POST', headers: { 'X-ND-Token': s.token, 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() }))
    let r = await call({ action: 'rollback' }); assert.equal(r.status, 200); assert.match(r.body.output, /ran model-version\.ps1 -Rollback/)
    r = await call({ action: 'use', version: 'demo-qwen4b-v20261220-0230' }); assert.match(r.body.output, /-Use demo-qwen4b-v20261220-0230/)
    r = await call({ action: 'use', version: 'x; Remove-Item C:\\' }); assert.equal(r.status, 400)
    r = await call({ action: 'use', version: 'demo-qwen4b-v19990101-0000' }); assert.equal(r.status, 400)
    r = await call({ action: 'schedule-disable' }); assert.match(r.body.output, /install-schedule\.ps1 -Disable/)
    r = await call({ action: 'nightly-dry-run' }); assert.match(r.body.output, /nightly-retrain\.ps1 -DryRun/)
    r = await call({ action: 'nightly-run' }); assert.equal(r.status, 202)
    r = await call({ action: 'format-c' }); assert.equal(r.status, 400)
  })
  await test('live metrics: curve and progress from metrics.jsonl', async () => {
    const { body: r } = await get('/api/runs')
    const run = r.wsl.runs.find((x) => x.name === 'demo-ft-4b')
    assert.deepEqual(run.loss.train, [[1, 2.4], [2, 2.1], [10, 1.7]]); assert.deepEqual(run.loss.eval, [[10, 1.9]]); assert.equal(run.loss.source, 'metrics.jsonl')
    assert.equal(run.progress.step, 10); assert.equal(run.progress.maxSteps, 340); assert.equal(run.progress.ended, null)
    assert.ok(r.wsl.now - run.progress.mtime < 180)
  })
  await test('disk: free space, Ollama folder, WSL disk', async () => {
    const { body: d } = await get('/api/disk')
    assert.ok(d.free > 0 && d.total >= d.free); assert.equal(d.needGB, 20)
    assert.equal(d.folders[0].label, 'Ollama models'); assert.equal(d.folders[0].bytes, 2050); assert.equal(d.folders[0].files, 2)
    assert.equal(d.vhdx.length, 1); assert.equal(d.vhdx[0].bytes, 4096); assert.match(d.vhdx[0].name, /Ubuntu24\.04/)
    const { body: o } = await get('/api/overview'); assert.ok(o.disk.free > 0)
  })
  await test('eval sets are found and typed', async () => {
    const { body: e } = await get('/api/evals')
    const kinds = Object.fromEntries(e.sets.map((x) => [x.name, [x.kind, x.count]]))
    assert.deepEqual(kinds['demo_eval.jsonl'], ['chat', 2]); assert.deepEqual(kinds['demo_eval_questions.jsonl'], ['rubric', 2])
    assert.ok(!e.sets[0].path, 'paths not exposed'); assert.equal(e.results.length, 0)
  })
  await test('evaluation runs, scores, saves, and refuses bad input', async () => {
    const { body: s } = await get('/api/session')
    const call = (b) => fetch(base + '/api/action', { method: 'POST', headers: { 'X-ND-Token': s.token, 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() }))
    const { body: e } = await get('/api/evals')
    const chatSet = e.sets.find((x) => x.kind === 'chat'), rub = e.sets.find((x) => x.kind === 'rubric')
    assert.equal((await call({ action: 'eval', model: 'nope', set: chatSet.id })).status, 400)
    assert.equal((await call({ action: 'eval', model: 'qwen3.5-9b-16k', set: 'bogus' })).status, 400)
    let r = await call({ action: 'eval', model: 'demo-qwen4b', set: chatSet.id, limit: 0 }); assert.equal(r.status, 202)
    const waitJob = async (id) => { for (let i = 0; i < 50; i++) { const { body: j } = await get('/api/jobs'); const x = j.find((k) => k.id === id); if (x?.done) return x; await new Promise((q) => setTimeout(q, 100)) } throw new Error('job never finished') }
    let job = await waitJob(r.body.job); assert.equal(job.result.ok, true)
    let det = (await get(`/api/eval?id=${job.result.id}`)).body
    assert.equal(det.asked, 2); assert.equal(det.items[0].answer, 'A steady value needing checking')
    assert.ok(det.items[0].score > 50 && det.items[0].score < 100, `F1 ${det.items[0].score}`); assert.equal(det.items[1].score, 0)
    r = await call({ action: 'eval', model: 'demo-qwen4b', set: rub.id, limit: 1, judge: 'qwen3.5-9b-16k' }); job = await waitJob(r.body.job)
    det = (await get(`/api/eval?id=${job.result.id}`)).body
    assert.equal(det.asked, 1); assert.equal(det.items[0].score, 100); assert.equal(det.items[0].judgeReason, 'covers it'); assert.equal(det.score, 100)
    const asked = chatCalls.find((c) => c.messages.some((m) => m.content === 'Is it a fixed rule?'))
    assert.equal(asked.messages[0].content, SYS, 'rubric questions get the training system prompt'); assert.equal(asked.think, false); assert.equal(asked.options.temperature, 0)
    assert.equal((await get('/api/evals')).body.results.length, 2)
    assert.ok((await get('/api/eval?id=..%2F..%2Fx')).body.error)
  })
  const session = (await get('/api/session')).body
  const act = (b) => fetch(base + '/api/action', { method: 'POST', headers: { 'X-ND-Token': session.token, 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() }))
  const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((q) => setTimeout(q, 150)) } }
  await test('git source: repo is cloned and its graph wins over local and sample', async () => {
    const src = await until(async () => { const b = (await get('/api/sources')).body; return b.git.commit ? b : null })
    assert.equal(src.git.ok, true); assert.equal(src.git.enabled, true)
    const { body: g } = await get('/api/graph')
    assert.equal(g.source.from, 'repo'); assert.equal(g.graph.title, 'Repo graph'); assert.equal(g.graph.sample, false)
    assert.deepEqual(g.graph.nodes.map((n) => n.status), ['verified', 'problem', 'open'])
    assert.equal(g.graph.links.length, 1); assert.equal(g.graph.links[0].source_ref, 'sec 1')
    assert.ok(g.errors.some((e) => /unknown status/.test(e)) && g.errors.some((e) => /unknown node/.test(e)))
  })
  await test('git pull picks up a new commit; the stream announces the graph change', async () => {
    const ctl = new AbortController(); const r = await fetch(base + '/api/stream', { signal: ctl.signal }); const rd = r.body.getReader(); let buf = ''
    const pump = (async () => { try { for (;;) { const { value, done } = await rd.read(); if (done) break; buf += new TextDecoder().decode(value) } } catch { } })()
    await new Promise((q) => setTimeout(q, 900))
    w(join(WORK, 'graph', 'graph.json'), { title: 'Repo graph 2', nodes: [{ id: 'a', label: 'A', status: 'done' }, { id: 'd', label: 'D', status: 'open', new: true }], links: [{ source: 'a', target: 'd', status: 'open' }] })
    gitc('commit', '-qam', 'two'); gitc('push', '-q', BARE, 'HEAD:main')
    const p = await act({ action: 'git-pull' }); assert.equal(p.status, 200); assert.equal(p.body.ok, true)
    await until(async () => buf.includes('event: graph'), 5000)
    ctl.abort(); await pump
    const { body: g } = await get('/api/graph'); assert.equal(g.graph.title, 'Repo graph 2'); assert.equal(g.graph.nodes[1].new, true)
  })
  await test('without a repo file, the newest local graph wins over the sample', async () => {
    w(join(RLOCAL, 'graph', 'mine.json'), { title: 'Local graph', nodes: [{ id: 'x', status: 'verified' }], links: [] })
    rmSync(join(T, 'research-local', 'repo', 'graph', 'graph.json'))
    const { body: g } = await get('/api/graph'); assert.equal(g.source.from, 'local'); assert.equal(g.graph.title, 'Local graph')
    rmSync(join(RLOCAL, 'graph', 'mine.json'))
    const { body: s2 } = await get('/api/graph'); assert.equal(s2.source.from, 'sample'); assert.equal(s2.graph.sample, true); assert.match(s2.graph.title, /SAMPLE/)
  })
  await test('simulations: sample manifest found; a run streams progress, metrics, result and a file', async () => {
    const { body: d } = await get('/api/sims')
    const e = d.experiments.find((x) => x.id === 'sample-demo'); assert.ok(e); assert.equal(e.sample, true); assert.equal(e.runner, 'wsl'); assert.ok(!e.dir)
    assert.equal((await act({ action: 'sim-run', exp: 'nope' })).status, 400)
    const r = await act({ action: 'sim-run', exp: 'sample-demo' }); assert.equal(r.status, 202)
    const run = await until(async () => (await get('/api/sims')).body.runs.find((x) => x.exp === 'sample-demo' && x.state !== 'running'), 30000)
    assert.equal(run.state, 'done', `state ${run.state}`)
    const { body: det } = await get(`/api/sim-run?id=${run.id}`)
    assert.equal(det.result['steps'], 40); assert.ok(det.events.filter((x) => x.metric === 'damped wave').length === 40); assert.ok(det.events.some((x) => x.progress === 1))
    assert.deepEqual(det.outputs.map((o) => o.name), ['sample_wave.csv'])
    const f = await fetch(`${base}/api/sim-file?run=${run.id}&name=sample_wave.csv`); assert.equal(f.status, 200); assert.match(await f.text(), /^step,value/)
    assert.equal((await fetch(`${base}/api/sim-file?run=${run.id}&name=..%2F..%2Fstatus.json`)).status, 404)
    assert.equal((await fetch(`${base}/api/sim-file?run=${run.id}&name=evil.exe`)).status, 404)
  })
  await test('simulations: a run can be cancelled', async () => {
    const r = await act({ action: 'sim-run', exp: 'sample-demo' }); assert.equal(r.status, 202)
    const running = await until(async () => (await get('/api/sims')).body.runs.find((x) => x.state === 'running'))
    await act({ action: 'sim-cancel', run: running.id })
    const fin = await until(async () => (await get('/api/sims')).body.runs.find((x) => x.id === running.id && x.state !== 'running'))
    assert.equal(fin.state, 'cancelled')
  })
  if (!process.env.ND_KEEP) await test('Ollama down is reported, not a crash', async () => {
    ollama.close(); ollama.closeAllConnections?.()
    await new Promise((r) => setTimeout(r, 3500))
    const { body: o } = await get('/api/ollama'); assert.equal(o.up, false); assert.ok(o.error)
    const { body: ov } = await get('/api/overview'); assert.equal(ov.ollama.up, false)
  })
} finally {
  if (process.env.ND_KEEP) { console.log(`KEEP ${base}`); await new Promise(() => {}) }
  srv.kill()
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`)
}
