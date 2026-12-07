#!/usr/bin/env node
// Runs the Lean test set (tasks.mjs) against a running Lean checker (checker/lean/server.mjs or its image):
//   node checker/lean-tests/run.mjs [LEAN_URL]      (default: $LEAN_URL or http://localhost:8080)
//   npm run test:lean -- http://localhost:8080
// Each task goes through the same rules as a real check (answer form, safety, byte-identical statement, the Lean
// file, mapping Lean's messages to the student's steps). Correct answers must be proved with every step ✓; each
// planted error must be rejected at exactly its step. Exit code 1 if any task does not do what it should.
import * as L from '../../public/lean.js'
import { TASKS } from './tasks.mjs'

const base = String(process.argv[2] || process.env.LEAN_URL || 'http://localhost:8080').replace(/\/+$/, '')
const only = process.argv[3] ? new Set(process.argv[3].split(',')) : null
const verbose = process.env.VERBOSE === '1'

async function ready() {
  const until = Date.now() + 15 * 60 * 1000
  let said = false
  while (Date.now() < until) {
    try {
      const h = await (await fetch(base + '/health')).json()
      if (h.ready) return h
    } catch {}
    if (!said) console.log(`waiting for Lean at ${base} ...`)
    said = true
    await new Promise((r) => setTimeout(r, 3000))
  }
  throw new Error(`Lean at ${base} did not become ready`)
}

// what a real check does before Lean: returns { problems, statement, source, map }
export function prepare(task) {
  const problems = []
  let statement = task.statement
  if (task.answer != null) {
    problems.push(...L.answerProblems(task.answer).map((p) => `answer: ${p}`))
    statement = L.statementWithAnswer(task.statement, task.answer)
  } else if (task.statement.includes(L.PLACEHOLDER)) problems.push('no answer for a statement with ANSWER')
  const { source, map } = L.assemble({ statement, lines: task.lines })
  problems.push(...L.safetyProblems(source).map((p) => `safety (line ${p.line}): ${p.text}`))
  if (!L.statementIntact(source, statement)) problems.push('the statement is not intact')
  return { problems, statement, source, map }
}

const MARK = { ok: '✓', help: '✓*', fail: '✗', none: '?' }

export function judge(task, r) {
  const st = r.results.map((x) => x.status)
  const e = task.expect
  const concl = r.findings.some((f) => f.kind === 'conclusion')
  const extra = r.findings.filter((f) => f.kind !== 'conclusion')
  if (extra.length) return `unexpected finding: ${extra[0].text}${extra[0].message ? ` (${extra[0].message.split('\n')[0]})` : ''}`
  if (e.proved) {
    if (!r.proved) return 'expected a proof, Lean did not accept it'
    if (st.some((s) => s !== 'ok')) return `expected every step ✓, got ${st.map((s) => MARK[s]).join(' ')}`
    return ''
  }
  if (r.proved) return 'Lean accepted an answer with a planted error'
  if (e.failAt) {
    const bad = st.map((s, i) => (i + 1 === e.failAt ? s !== 'fail' : s !== 'ok')).some(Boolean)
    if (bad) return `expected ✗ at step ${e.failAt} only, got ${st.map((s) => MARK[s]).join(' ')}`
    if (concl) return 'the conclusion was rejected too'
    return ''
  }
  if (e.conclusion) {
    if (st.some((s) => s !== 'ok')) return `expected every step ✓, got ${st.map((s) => MARK[s]).join(' ')}`
    if (!concl) return 'expected the conclusion to be rejected'
    return ''
  }
  return 'no expectation'
}

async function main() {
  const h = await ready()
  console.log(`Lean ${h.lean}, Mathlib ${h.mathlib} at ${base}\n`)
  let failed = 0
  const t0 = Date.now()
  for (const task of TASKS) {
    if (only && !only.has(task.id)) continue
    const { problems, source, map } = prepare(task)
    if (problems.length) {
      failed++
      console.log(`✗ ${task.id}: ${problems.join('; ')}`)
      continue
    }
    const res = await fetch(base + '/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: L.withPreamble(source), theorem: L.THEOREM }) })
    const check = await res.json()
    if (!res.ok) {
      failed++
      console.log(`✗ ${task.id}: checker answered ${res.status} ${check.error || ''}`)
      continue
    }
    const steps = task.steps.map((latex, i) => ({ n: i + 1, latex }))
    const r = L.mapResults({ steps, map, check, lines: task.lines })
    const why = judge(task, r)
    const marks = r.results.map((x) => MARK[x.status]).join(' ')
    const want = task.expect.proved ? 'proved' : task.expect.failAt ? `✗ at step ${task.expect.failAt}` : 'conclusion rejected'
    console.log(`${why ? '✗' : '✓'} ${task.id.padEnd(20)} ${marks.padEnd(12)} ${want.padEnd(20)} ${String(check.ms ?? '').padStart(6)} ms${why ? `\n    ${why}` : ''}`)
    if (why || verbose) {
      for (const m of check.messages || []) if (m.severity === 'error') console.log(`    line ${m.line - L.preambleLines()}: ${m.text.split('\n').slice(0, 6).join(' | ')}`)
      if (verbose) console.log(source.split('\n').map((l, i) => `    ${String(i + 1).padStart(3)}  ${l}`).join('\n'))
    }
    if (why) failed++
  }
  const n = only ? TASKS.filter((t) => only.has(t.id)).length : TASKS.length
  console.log(`\n${n - failed}/${n} passed in ${Math.round((Date.now() - t0) / 1000)} s`)
  process.exitCode = failed ? 1 : 0
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
