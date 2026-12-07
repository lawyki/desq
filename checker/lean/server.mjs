// The Lean checker of Desq (part C): one warm Lean REPL with Mathlib already imported, behind a tiny HTTP server.
// It runs in its own container (LeanCompute in cloud/worker.js, image from checker/lean/Dockerfile) or, for the local
// server, anywhere Lean and the REPL are installed (LEAN_URL in server/index.js points at it).
//
//   GET  /health             -> { ready, starting, importMs, runs, rssMb, lean, mathlib }   (also starts Lean if asleep)
//   POST /check { source, theorem? }
//        -> { ok, timeout?, messages: [{ line, col, endLine, endCol, severity, text }], sorries, axioms, ms }
//
// `source` is Lean code without imports (Mathlib is already loaded). With `theorem`, the checker also asks which
// axioms that theorem depends on: a proof is only "ok" when it has no errors, no sorry, and uses no axioms beyond
// the three standard ones. One check at a time; a check that runs past the time limit restarts Lean.
import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'

const PORT = Number(process.env.PORT || 8080)
const HOST = process.env.HOST || '0.0.0.0'
// LEAN_HOME is the layout the Dockerfile makes: bin/repl, lib/<package>/ (compiled modules), toolchain/ (Lean's own).
// Without it, LEAN_REPL, LEAN_PATH and LEAN_SYSROOT must be set by hand.
const HOME = process.env.LEAN_HOME || ''
const REPL = process.env.LEAN_REPL || (HOME ? `${HOME}/bin/repl` : '/opt/lean/bin/repl')
const LEAN_ENV = { ...process.env }
if (HOME) {
  const libs = fs.readdirSync(`${HOME}/lib`).map((d) => `${HOME}/lib/${d}`)
  LEAN_ENV.LEAN_PATH ||= [...libs, `${HOME}/toolchain/lib/lean`].join(':')
  LEAN_ENV.LEAN_SYSROOT ||= `${HOME}/toolchain`
}
const readFile = (f) => {
  try {
    return fs.readFileSync(f, 'utf8').trim()
  } catch {
    return ''
  }
}
const TIMEOUT_MS = Number(process.env.LEAN_TIMEOUT_MS || 60000)
const IMPORT_TIMEOUT_MS = Number(process.env.LEAN_IMPORT_TIMEOUT_MS || 15 * 60000)
const MAX_RSS_MB = Number(process.env.LEAN_MAX_RSS_MB || 9216) // after a check, start afresh above this
const KILL_RSS_MB = Number(process.env.LEAN_KILL_RSS_MB || 11008) // during a check, stop it above this (the instance has 12 GB)
const MAX_RUNS = Number(process.env.LEAN_MAX_RUNS || 150) // every check keeps an environment in memory: start afresh now and then
const MAX_SOURCE = 64 * 1024
const STANDARD_AXIOMS = ['propext', 'Classical.choice', 'Quot.sound']
// "Lean (version 4.36.0, x86_64-unknown-linux-gnu, ...)" and Mathlib's commit, written by the Dockerfile
const VERSIONS = {
  lean: process.env.LEAN_VERSION || (/version ([^,\s]+)/.exec(readFile(`${HOME}/LEAN_VERSION`)) || [])[1] || '',
  mathlib: process.env.MATHLIB_REV || readFile(`${HOME}/MATHLIB_REV`).slice(0, 12),
}

let repl = null

function start() {
  const proc = spawn(REPL, [], { stdio: ['pipe', 'pipe', 'pipe'], env: LEAN_ENV })
  const r = { proc, buf: '', pending: null, runs: 0, startedAt: Date.now(), importMs: null, dead: false }
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (d) => {
    r.buf += d
    drain(r)
  })
  proc.stderr.on('data', (d) => process.stderr.write(d))
  proc.on('exit', (code, signal) => {
    r.dead = true
    if (r.pending) r.pending.reject(new Error(`Lean stopped (${signal || code})`))
    r.pending = null
    if (repl === r) repl = null
  })
  proc.stdin.on('error', () => {})
  r.ready = withTimeout(send(r, { cmd: 'import Mathlib' }), IMPORT_TIMEOUT_MS, 'loading Mathlib').then((res) => {
    if (res.env !== 0 || (res.messages || []).some((m) => m.severity === 'error')) throw new Error('Mathlib did not load: ' + JSON.stringify(res).slice(0, 300))
    r.importMs = Date.now() - r.startedAt
    console.log(`Lean ready: Mathlib loaded in ${Math.round(r.importMs / 1000)} s`)
    return r
  })
  r.ready.catch((e) => {
    console.error(e.message)
    stop(r)
  })
  repl = r
  return r
}

function stop(r) {
  if (!r) return
  r.dead = true
  if (repl === r) repl = null
  try {
    r.proc.kill('SIGKILL')
  } catch {}
}

// the REPL answers each command with one JSON object followed by a blank line (strings never hold a raw newline)
function drain(r) {
  const i = r.buf.indexOf('\n\n')
  if (i < 0 || !r.pending) return
  const text = r.buf.slice(0, i)
  r.buf = r.buf.slice(i + 2)
  const p = r.pending
  r.pending = null
  try {
    p.resolve(JSON.parse(text))
  } catch (e) {
    p.reject(new Error('Unreadable answer from Lean: ' + text.slice(0, 200)))
  }
}

function send(r, obj) {
  return new Promise((resolve, reject) => {
    if (r.dead) return reject(new Error('Lean is not running'))
    r.pending = { resolve, reject }
    r.proc.stdin.write(JSON.stringify(obj) + '\n\n')
  })
}

function withTimeout(promise, ms, what) {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`Lean took longer than ${Math.round(ms / 1000)} s (${what})`), { timeout: true })), ms)
    }),
  ])
}

function rssMb(r) {
  try {
    const m = /VmRSS:\s+(\d+) kB/.exec(fs.readFileSync(`/proc/${r.proc.pid}/status`, 'utf8'))
    return m ? Math.round(Number(m[1]) / 1024) : null
  } catch {
    return null
  }
}

export function readMessages(res) {
  return (res.messages || []).map((m) => ({
    line: m.pos?.line ?? null,
    col: m.pos?.column ?? null,
    endLine: m.endPos?.line ?? null,
    endCol: m.endPos?.column ?? null,
    severity: m.severity,
    text: String(m.data || ''),
  }))
}

// "'desq_task' depends on axioms: [propext, Classical.choice, Quot.sound]" or "... does not depend on any axioms"
export function readAxioms(messages, theorem) {
  for (const m of messages) {
    if (m.severity !== 'info' || !m.text.includes(`'${theorem}'`)) continue
    if (/does not depend on any axioms/.test(m.text)) return []
    const a = /depends on axioms: \[([^\]]*)\]/.exec(m.text)
    if (a) return a[1].split(',').map((s) => s.trim()).filter(Boolean)
  }
  return null
}

let queue = Promise.resolve()
function check(body) {
  const run = queue.then(() => runCheck(body))
  queue = run.catch(() => {})
  return run
}

async function runCheck({ source, theorem }) {
  const t0 = Date.now()
  let r = repl && !repl.dead ? repl : start()
  await r.ready
  const named = typeof theorem === 'string' && /^[A-Za-z_][A-Za-z0-9_.']*$/.test(theorem)
  const cmd = named ? `${source}\n\n#print axioms ${theorem}\n` : source
  let res, memory = false
  // the memory limit: a check that makes Lean grow past MAX_RSS_MB is stopped like one that runs too long
  const watch = setInterval(() => {
    const mb = rssMb(r)
    if (mb && mb > KILL_RSS_MB) {
      memory = true
      stop(r)
    }
  }, 500)
  try {
    res = await withTimeout(send(r, { cmd, env: 0 }), TIMEOUT_MS, 'checking')
  } catch (e) {
    stop(r) // a runaway tactic: start a fresh Lean for the next check
    start()
    const error = memory ? `Lean used more than ${Math.round(KILL_RSS_MB / 1024)} GB of memory` : e.message
    return { ok: false, timeout: Boolean(e.timeout), memory, error, messages: [], sorries: 0, axioms: null, ms: Date.now() - t0 }
  } finally {
    clearInterval(watch)
  }
  r.runs++
  const messages = readMessages(res)
  const axioms = named ? readAxioms(messages, theorem) : null
  const sorries = (res.sorries || []).length
  const errors = messages.filter((m) => m.severity === 'error').length
  const axiomsOk = !named || (Array.isArray(axioms) && axioms.every((a) => STANDARD_AXIOMS.includes(a)))
  const rss = rssMb(r)
  if (r.runs >= MAX_RUNS || (rss && rss > MAX_RSS_MB)) {
    // answer first, then start afresh
    setTimeout(() => {
      if (repl === r) {
        stop(r)
        start()
      }
    }, 0)
  }
  return { ok: errors === 0 && sorries === 0 && axiomsOk, messages: named ? messages.filter((m) => !(m.severity === 'info' && m.text.includes(`'${theorem}'`) && /axioms/.test(m.text))) : messages, sorries, axioms, ms: Date.now() - t0 }
}

const reply = (res, status, data) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(data))
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') {
      const r = repl && !repl.dead ? repl : start()
      return reply(res, 200, { ready: r.importMs != null, starting: r.importMs == null, importMs: r.importMs, runs: r.runs, rssMb: rssMb(r), ...VERSIONS })
    }
    if (req.method === 'POST' && req.url === '/check') {
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > MAX_SOURCE * 2) return reply(res, 413, { error: 'Too long.' })
      }
      const body = JSON.parse(raw || '{}')
      if (typeof body.source !== 'string' || !body.source.trim()) return reply(res, 400, { error: 'No source.' })
      if (body.source.length > MAX_SOURCE) return reply(res, 413, { error: 'The Lean file is too long.' })
      if (/^\s*import\b/m.test(body.source)) return reply(res, 400, { error: 'No imports: Mathlib is already loaded.' })
      return reply(res, 200, { ...(await check(body)), ...VERSIONS })
    }
    reply(res, 404, { error: 'Not found' })
  } catch (e) {
    reply(res, 500, { error: e.message })
  }
})

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  start() // load Mathlib right away, so the first check does not wait for it
  server.listen(PORT, HOST, () => console.log(`Lean checker on ${HOST}:${PORT}`))
  // In the container this is process 1, which ignores SIGTERM unless it says otherwise: without this the platform's
  // "stop after 10 minutes asleep" never stops it, and the 4-vCPU instance runs around the clock
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      console.log(`${sig}: stopping Lean and exiting`)
      stop(repl)
      server.close()
      process.exit(0)
    })
  }
}
