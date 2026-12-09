// Task sets and multi-part tasks: the shared rules (public/sets.js) and the routes. The routes run against the
// local server (server/index.js, started here on a temporary data folder); set DESQ_URL to run them against
// another Desq instead, for example the Worker under `wrangler dev`.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  setTaskOps, cleanParts, applyTaskEdit, newSet, updateSet, taskStatus, effectiveMode, modeChange, checksLocked, recordGrading,
  protectScored, countingScore, bestPractice, examPhase, examEndsAt, gradingWaits, examChecksOff, examResult,
} from '../public/sets.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

test('setTaskOps: add, remove, reorder, insert at an index', () => {
  const s = { id: 's', taskIds: ['a', 'b', 'c'] }
  assert.deepEqual(setTaskOps(s, { add: ['d'] }).set.taskIds, ['a', 'b', 'c', 'd'])
  assert.deepEqual(setTaskOps(s, { add: ['d', 'a'], index: 1 }).set.taskIds, ['a', 'd', 'b', 'c'], 'already-in ids are not added twice')
  const r = setTaskOps(s, { remove: ['b', 'zz'] })
  assert.deepEqual(r.set.taskIds, ['a', 'c'])
  assert.deepEqual(r.removed, ['b'])
  assert.deepEqual(setTaskOps(s, { order: ['c', 'a', 'x'] }).set.taskIds, ['c', 'a', 'b'], 'unknown ids ignored, missing ones kept at the end')
  assert.deepEqual(setTaskOps(s, { add: ['../evil'] }).set.taskIds, ['a', 'b', 'c'], 'bad ids are refused')
})

test('sets: only known fields, exam state cleaned, time limit sane', () => {
  const s = newSet({ title: '  MAA02 sheet ', course: 'MAA02', subject: 'Nope', mode: 'exam', timeLimitMin: '90', taskIds: ['x'], evil: 1 })
  assert.equal(s.title, 'MAA02 sheet')
  assert.equal(s.subject, 'Mathematics (long)')
  assert.equal(s.mode, 'exam')
  assert.equal(s.timeLimitMin, 90)
  assert.deepEqual(s.taskIds, [], 'tasks only join through setTaskOps')
  assert.equal(s.evil, undefined)
  const u = updateSet(s, { timeLimitMin: '', exam: { startedAt: '2026-12-07T10:00:00.000Z', submittedAt: 'soon', allowChecks: 'yes' } })
  assert.equal(u.timeLimitMin, null)
  assert.deepEqual(u.exam, { startedAt: '2026-12-07T10:00:00.000Z', minutes: null, allowChecks: false, submittedAt: null })
})

test('exam mode: phases, the time limit, what is locked while it runs, the result page', () => {
  const at = '2026-12-07T10:00:00.000Z'
  const t0 = Date.parse(at)
  let s = newSet({ title: 'Mock exam', mode: 'exam', timeLimitMin: 90 })
  assert.equal(examPhase(s), 'ready')
  assert.equal(examPhase(newSet({ title: 'Sheet' })), 'none')
  assert.ok(gradingWaits(s), 'nothing is graded before the exam is submitted')
  assert.ok(examChecksOff(s))
  s = updateSet(s, { exam: { startedAt: at, minutes: s.timeLimitMin, allowChecks: true } })
  assert.equal(examEndsAt(s), t0 + 90 * 60000)
  assert.equal(examPhase(s, t0 + 60000), 'running')
  assert.equal(examPhase(s, t0 + 91 * 60000), 'timeup')
  assert.equal(examChecksOff(s), false, 'step checks when the exam was started with them')
  // while it runs, mode, time limit and tier stay; cancelling (exam: null) frees them
  const kept = updateSet(s, { mode: 'practice', timeLimitMin: 600, tier: 'purple' })
  assert.deepEqual([kept.mode, kept.timeLimitMin, kept.tier], ['exam', 90, undefined])
  assert.equal(updateSet(s, { exam: null, mode: 'practice' }).mode, 'practice')
  // submitted: stays as it was, and grading opens
  s = updateSet(s, { exam: { ...s.exam, submittedAt: '2026-12-07T11:20:00.000Z' } })
  assert.equal(examPhase(s), 'submitted')
  assert.equal(gradingWaits(s), false)
  assert.deepEqual(updateSet(s, { exam: null }).exam, s.exam, 'a submitted exam cannot be cleared')
  assert.equal(updateSet(s, { exam: { startedAt: at, submittedAt: null } }).exam.submittedAt, s.exam.submittedAt)

  // the result: points per task, total, strongest and weakest with the graders' words, kinds of mistakes
  const graded = (id, title, points, max, extra) => ({
    id, title, maxPoints: max, officialGrade: { points, max_points: max, gradingId: 'g' + id },
    gradings: [{ id: 'x' }, { id: 'g' + id, result: { points, max_points: max, strengths: ['Clear ' + title], criteria: [], issues: [], ...extra } }],
  })
  const tasks = [
    graded('1', 'Cubic', 12, 12),
    graded('2', 'Vectors', 4, 12, { criteria: [{ criterion: 'Dot product', awarded: 0, possible: 4 }, { criterion: 'Angle', awarded: 2, possible: 3 }], issues: [{ type: 'calculation', severity: 'major', explanation: 'Wrong sign' }, { type: 'justification', severity: 'minor' }] }),
    graded('3', 'Probability', 9, 12, { issues: [{ type: 'justification', severity: 'major', explanation: 'No reason given' }] }),
    { id: '4', title: 'Not graded', maxPoints: 12, gradings: [] },
  ]
  const r = examResult(tasks)
  assert.deepEqual([r.points, r.max, r.pct, r.graded, r.total], [25, 48, 52, 3, 4])
  assert.deepEqual(r.rows.map((x) => [x.n, x.points, x.max]), [[1, 12, 12], [2, 4, 12], [3, 9, 12], [4, null, 12]])
  assert.deepEqual(r.strongest.map((x) => [x.title, x.note]), [['Cubic', 'Clear Cubic']])
  assert.deepEqual(r.weakest.map((x) => [x.title, x.note]), [['Vectors', 'Dot product (0/4)']])
  assert.deepEqual(r.issues.map((x) => [x.label, x.major, x.minor]), [['Justification', 1, 1], ['Calculation', 1, 0]])
  assert.equal(r.rows[0].result, undefined, 'the rows carry no grading text')
})

test('parts: merged by id, server-side fields kept, maxPoints is the sum', () => {
  const stored = [{ id: 'p1', label: 'a', maxPoints: 4, promptHtml: 'A', answerHtml: 'old', lastCheck: { results: [1] }, promptFiSourceHash: 'h1', promptFiHash: 'h2' }]
  const parts = cleanParts([{ id: 'p1', answerHtml: 'new', lastCheck: 'forged' }, { label: 'b', maxPoints: 8 }], stored)
  assert.equal(parts[0].answerHtml, 'new')
  assert.equal(parts[0].promptHtml, 'A', 'fields left out are kept')
  assert.deepEqual(parts[0].lastCheck, { results: [1] }, 'the step check is the server\'s own')
  assert.equal(parts[0].promptFiSourceHash, 'h1')
  assert.equal(parts[1].label, 'b')
  assert.ok(parts[1].id)
  const t = applyTaskEdit({ maxPoints: 12, parts: stored }, { parts: [{ id: 'p1', maxPoints: 5 }, { label: 'b', maxPoints: 7 }, { label: 'c', maxPoints: 3 }] }, ['parts'])
  assert.equal(t.maxPoints, 15)
  const t2 = applyTaskEdit(t, { parts: [] }, ['parts'])
  assert.equal(t2.parts, undefined, 'removing every part makes it a one-part task again')
  // the last /api/import of a task shows in the list rows (Today's activity); a task never imported has none
  assert.equal(taskStatus({ importedAt: '2026-12-09T17:58:00.000Z' }).importedAt, '2026-12-09T17:58:00.000Z')
  assert.equal(taskStatus({}).importedAt, undefined)
  const st = taskStatus({ answerHtml: '<br>', parts: [{ answerHtml: 'x' }] })
  assert.deepEqual([st.answered, st.checked, st.partCount, st.gradingMode], [true, false, 1, undefined])
})

test('scored tasks: the first grading is official and locks; drill -> scored only before any grading', () => {
  const g = (points) => ({ model: 'm', result: { points, max_points: 12 } })
  const t = { id: 't', gradingMode: 'scored', answerHtml: 'first', gradings: [] }
  const e1 = recordGrading(t, g(7), null)
  assert.equal(e1.official, true)
  assert.deepEqual([t.officialGrade.points, t.officialGrade.answerHtml, t.officialGrade.gradingId], [7, 'first', e1.id])
  t.answerHtml = 'better'
  const e2 = recordGrading(t, { ...g(12), lang: 'fi' }, null)
  assert.equal(e2.official, undefined, 'later gradings are practice')
  assert.equal(e2.lang, 'fi')
  assert.equal(t.officialGrade.points, 7, 'the official score stays')
  assert.deepEqual(countingScore(t), { points: 7, max: 12, official: true })
  assert.deepEqual(bestPractice(t), { points: 12, max: 12 })

  assert.equal(modeChange({ gradings: [{}] }, 'scored').ok, false, 'a drilled task cannot become scored')
  assert.equal(modeChange({ gradings: [] }, 'scored').mode, 'scored')
  assert.equal(modeChange({ gradingMode: 'scored', gradings: [{}] }, 'drill').mode, 'drill')
  const drilled = applyTaskEdit({ gradings: [{}] }, { gradingMode: 'scored' }, ['gradingMode'])
  assert.notEqual(drilled.gradingMode, 'scored')

  // exam sets count as scored, purple sets are always drill
  assert.equal(effectiveMode({}, { mode: 'exam' }), 'scored')
  assert.equal(effectiveMode({ gradingMode: 'scored' }, { tier: 'purple' }), 'drill')
  assert.equal(newSet({ tier: 'purple', mode: 'exam' }).mode, 'practice', 'a purple set is never an exam')
  assert.equal(newSet({ tier: 'gold' }).tier, undefined)

  // step checks wait for the official grading (cloud), unless the task or the exam allows them
  assert.equal(checksLocked({ gradingMode: 'scored' }, null), true)
  assert.equal(checksLocked({ gradingMode: 'scored', allowStepCheck: true }, null), false)
  assert.equal(checksLocked({ gradingMode: 'scored', officialGrade: { points: 1 } }, null), false)
  assert.equal(checksLocked({}, { mode: 'exam', exam: { allowChecks: true } }), false)
  assert.equal(checksLocked({}, null), false)

  // an import can't change or clear the official grade, nor drop its grading
  const incoming = protectScored(t, { id: 't', gradingMode: 'scored', officialGrade: { points: 12 }, gradings: [] })
  assert.equal(incoming.officialGrade.points, 7)
  assert.equal(incoming.gradings[0].id, e1.id)
  assert.equal(protectScored({ gradings: [{}] }, { gradingMode: 'scored', officialGrade: { points: 3 } }).officialGrade, undefined)
})

// ---------------------------------------------------------------- routes
let base = process.env.DESQ_URL || ''
let server = null
let dataDir = null
before(async () => {
  if (base) return
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desq-sets-'))
  const port = 5600 + Math.floor(Math.random() * 300)
  server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, BASE_PATH: '', ANTHROPIC_API_KEY: '', GRADER_MOCK: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes('running') && resolve())
    server.on('exit', (c) => reject(new Error('server exited ' + c)))
  })
  base = `http://localhost:${port}`
})
after(() => {
  server?.kill()
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }) // the temporary test folder made above
})
const call = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const data = await r.json().catch(() => null)
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(data)}`)
  return data
}

test('routes: sets keep task.setId in step, deletes go to the trash, export and import carry sets', async () => {
  const mk = (title) => call('POST', '/api/tasks', { title, subject: 'Mathematics (long)' })
  const [t1, t2, t3, t4] = [await mk('One'), await mk('Two'), await mk('Three'), await mk('Four')]
  const s1 = await call('POST', '/api/sets', { title: 'MAA02 sheet', course: 'MAA02', taskIds: [t1.id, t2.id, t3.id] })
  assert.deepEqual(s1.taskIds, [t1.id, t2.id, t3.id])
  assert.equal((await call('GET', `/api/tasks/${t2.id}`)).setId, s1.id)
  const list = await call('GET', '/api/tasks')
  assert.equal(list.find((t) => t.id === t1.id).setId, s1.id, 'the sidebar list knows the set')
  assert.equal(list.find((t) => t.id === t4.id).setId, undefined)

  // reorder, and a new task made inside the set at an index
  assert.deepEqual((await call('POST', `/api/sets/${s1.id}/tasks`, { order: [t3.id, t1.id] })).taskIds, [t3.id, t1.id, t2.id])
  const t5 = await call('POST', '/api/tasks', { title: 'Five', setId: s1.id, index: 1 })
  assert.equal(t5.setId, s1.id)
  assert.deepEqual((await call('GET', `/api/sets/${s1.id}`)).taskIds, [t3.id, t5.id, t1.id, t2.id])

  // a task moved to another set leaves the first one
  const s2 = await call('POST', '/api/sets', { title: 'Mock exam', mode: 'exam', timeLimitMin: 60 })
  await call('POST', `/api/sets/${s2.id}/tasks`, { add: [t1.id, t4.id] })
  assert.deepEqual((await call('GET', `/api/sets/${s1.id}`)).taskIds, [t3.id, t5.id, t2.id])
  assert.equal((await call('GET', `/api/tasks/${t1.id}`)).setId, s2.id)

  // removing makes a task ungrouped; deleting a task takes it out of its set
  await call('POST', `/api/sets/${s1.id}/tasks`, { remove: [t3.id] })
  assert.equal((await call('GET', `/api/tasks/${t3.id}`)).setId, undefined)
  await call('DELETE', `/api/tasks/${t5.id}`)
  assert.deepEqual((await call('GET', `/api/sets/${s1.id}`)).taskIds, [t2.id])

  // editing a set changes only its own fields
  const ed = await call('PUT', `/api/sets/${s2.id}`, { title: 'Mock exam 1', taskIds: [], exam: { startedAt: '2026-12-07T10:00:00.000Z', allowChecks: true } })
  assert.equal(ed.title, 'Mock exam 1')
  assert.deepEqual(ed.taskIds, [t1.id, t4.id])
  assert.equal(ed.exam.allowChecks, true)

  // deleting a set: to the trash, its tasks stay (ungrouped)
  await call('DELETE', `/api/sets/${s2.id}`)
  assert.equal((await call('GET', `/api/tasks/${t1.id}`)).setId, undefined)
  assert.ok(!(await call('GET', '/api/sets')).some((s) => s.id === s2.id))
  if (dataDir) assert.ok(fs.existsSync(path.join(dataDir, 'trash', 'sets', `${s2.id}.json`)))

  // parts through the task routes
  const pt = await call('POST', '/api/tasks', { title: 'Parts', parts: [{ label: 'a', maxPoints: 4 }, { label: 'b', maxPoints: 8 }] })
  assert.equal(pt.maxPoints, 12)
  const got = await call('GET', `/api/tasks/${pt.id}`)
  await call('PUT', `/api/tasks/${pt.id}`, { parts: [{ ...got.parts[0], answerHtml: 'x = 2' }, got.parts[1], { label: 'c', maxPoints: 3 }] })
  const got2 = await call('GET', `/api/tasks/${pt.id}`)
  assert.equal(got2.maxPoints, 15)
  assert.equal(got2.parts[0].id, got.parts[0].id)
  assert.equal(got2.parts[0].answerHtml, 'x = 2')

  // export carries the sets; import with a set object (a course chat) makes the set and fills it in order
  const dump = await call('GET', '/api/export')
  assert.ok(dump.sets.some((s) => s.id === s1.id))
  const r = await call('POST', '/api/import', {
    set: { title: 'MAA05 chat session', course: 'MAA05' },
    tasks: [{ id: '2026-12-07-aaa001', title: 'Chat task 1' }, { id: '2026-12-07-aaa002', title: 'Chat task 2', parts: [{ label: 'a', maxPoints: 2 }, { label: 'b', maxPoints: 4 }] }],
  })
  const chatSet = await call('GET', `/api/sets/${r.set.id}`)
  assert.deepEqual(chatSet.taskIds, ['2026-12-07-aaa001', '2026-12-07-aaa002'])
  assert.equal(chatSet.course, 'MAA05')
  assert.equal((await call('GET', '/api/tasks/2026-12-07-aaa002')).maxPoints, 6)
  // and with setId: into an existing set
  await call('POST', '/api/import', { setId: s1.id, tasks: [{ id: '2026-12-07-aaa003', title: 'Chat task 3' }] })
  assert.deepEqual((await call('GET', `/api/sets/${s1.id}`)).taskIds, [t2.id, '2026-12-07-aaa003'])

  // purple sets: tier kept, always practice
  const ps = await call('POST', '/api/import', { set: { title: 'Real analysis', tier: 'purple', mode: 'exam' }, tasks: [] })
  const purple = await call('GET', `/api/sets/${ps.set.id}`)
  assert.deepEqual([purple.tier, purple.mode], ['purple', 'practice'])
})

// The cloud version (the Worker; DESQ_CLOUD=1 with DESQ_URL) holds scored tasks' step checks back until the
// official grading; the local server does not.
const CLOUD = process.env.DESQ_CLOUD === '1'
const math = (...ls) => ls.flatMap((l, i) => [...(i ? [{ kind: 'br' }] : []), { kind: 'math', value: l }])

test('grading: points per part, step checks per part, feedback language', async () => {
  const t = await call('POST', '/api/tasks', { title: 'Three parts', parts: [{ label: 'a', maxPoints: 2 }, { label: 'b', maxPoints: 4 }, { label: 'c', maxPoints: 6 }] })
  const ids = t.parts.map((p) => p.id)
  const chk = await call('POST', `/api/tasks/${t.id}/check`, { partId: ids[1], items: math('x+1=2', 'x=1') })
  assert.equal(chk.results.length, 2)
  const after = await call('GET', `/api/tasks/${t.id}`)
  assert.equal(after.parts[1].lastCheck.results.length, 2, 'the check is stored on its part')
  assert.equal(after.lastCheck, null)
  const g = await call('POST', `/api/tasks/${t.id}/grade`, {
    items: [], promptItems: [{ kind: 'text', value: 'Intro' }], lang: 'fi',
    parts: ids.map((id, i) => ({ id, items: math(`x=${i}`), promptItems: [{ kind: 'text', value: 'Part ' + i }] })),
  })
  assert.deepEqual(g.result.parts.map((p) => [p.label, p.max_points]), [['a', 2], ['b', 4], ['c', 6]])
  assert.equal(g.result.points, g.result.parts.reduce((a, p) => a + p.points, 0), 'the total is the sum of the parts')
  assert.equal(g.result.max_points, 12)
  assert.equal(g.lang, 'fi')
  assert.match(g.result.verdict, /Testiarviointi/, 'Finnish feedback when FI is on')
  assert.equal(g.after.officialGrade, null, 'a drill task has no official grade')
  const stored = await call('GET', `/api/tasks/${t.id}`)
  assert.equal(stored.gradings.length, 1)
  assert.equal(stored.gradings[0].partSnapshots.length, 3)
  assert.equal(stored.gradings[0].after, undefined)
})

test('scored tasks over the routes: the official grade locks', async () => {
  const t = await call('POST', '/api/tasks', { title: 'YO task', maxPoints: 12, gradingMode: 'scored' })
  assert.equal(t.gradingMode, 'scored')
  await call('PUT', `/api/tasks/${t.id}`, { answerHtml: 'first try' })
  // step checks: held back in the cloud until the official grading, open on the local server
  const r = await fetch(base + `/api/tasks/${t.id}/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: math('x+1=2', 'x=1') }) })
  assert.equal(r.status, CLOUD ? 403 : 200)
  const g1 = await call('POST', `/api/tasks/${t.id}/grade`, { items: math('x+1=2', 'x=1'), promptItems: [] })
  assert.equal(g1.official, true)
  assert.equal(g1.after.officialGrade.points, 9)
  if (CLOUD) assert.equal(g1.after.lastCheck.results.length, 2, 'the grading made the step check itself')
  await call('PUT', `/api/tasks/${t.id}`, { answerHtml: 'second try' })
  const g2 = await call('POST', `/api/tasks/${t.id}/grade`, { items: [], promptItems: [] })
  assert.equal(g2.official, undefined, 'the second grading is practice')
  let got = await call('GET', `/api/tasks/${t.id}`)
  assert.deepEqual([got.officialGrade.points, got.officialGrade.answerHtml, got.officialGrade.gradingId], [9, 'first try', g1.id])
  // PUT can't touch it, import can't change or clear it
  await call('PUT', `/api/tasks/${t.id}`, { officialGrade: null, gradings: [] })
  await call('POST', '/api/import', { tasks: [{ ...got, officialGrade: { points: 12 }, gradings: [] }] })
  got = await call('GET', `/api/tasks/${t.id}`)
  assert.equal(got.officialGrade.points, 9)
  assert.ok(got.gradings.some((x) => x.id === g1.id), 'the official grading stays in the history')
  assert.equal((await call('GET', '/api/tasks')).find((x) => x.id === t.id).lastScore, 9, 'the list shows the official score')
  // scored -> drill is allowed and the official grade stays; drill -> scored after gradings is refused
  const toDrill = await call('PUT', `/api/tasks/${t.id}`, { gradingMode: 'drill' })
  assert.equal(toDrill.gradingMode, 'drill')
  const back = await call('PUT', `/api/tasks/${t.id}`, { gradingMode: 'scored' })
  assert.equal(back.gradingMode, 'drill')
  assert.ok(back.refused)
  assert.equal((await call('GET', `/api/tasks/${t.id}`)).officialGrade.points, 9)
})

test('exam sets make their tasks scored and grade them after submitting; purple sets keep them drill', async () => {
  const a = await call('POST', '/api/tasks', { title: 'Exam task' })
  const b = await call('POST', '/api/tasks', { title: 'Purple task', gradingMode: 'scored' })
  const ex = await call('POST', '/api/sets', { title: 'Mock exam', mode: 'exam', taskIds: [a.id] })
  await call('POST', '/api/sets', { title: 'Topology', tier: 'purple', taskIds: [b.id] })
  const tryGrade = () => fetch(base + `/api/tasks/${a.id}/grade`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [], promptItems: [] }) })
  assert.equal((await tryGrade()).status, 403, 'not before the exam starts')
  const startedAt = new Date().toISOString()
  await call('PUT', `/api/sets/${ex.id}`, { exam: { startedAt, minutes: 360 } })
  const r = await tryGrade()
  assert.equal(r.status, 403, 'not while it runs')
  assert.match((await r.json()).error, /graded when you submit the exam/)
  // during the exam the mode stays exam
  assert.equal((await call('PUT', `/api/sets/${ex.id}`, { mode: 'practice' })).mode, 'exam')
  if (CLOUD) {
    const c = await fetch(base + `/api/tasks/${a.id}/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: math('x=1') }) })
    assert.equal(c.status, 403, 'step checks are off during the exam unless it allows them')
  }
  const sub = await call('PUT', `/api/sets/${ex.id}`, { exam: { startedAt, minutes: 360, submittedAt: new Date().toISOString() } })
  assert.ok(sub.exam.submittedAt)
  assert.equal((await call('PUT', `/api/sets/${ex.id}`, { exam: null })).exam.submittedAt, sub.exam.submittedAt, 'a submitted exam stays')
  assert.equal((await call('POST', `/api/tasks/${a.id}/grade`, { items: [], promptItems: [] })).official, true)
  const gb = await call('POST', `/api/tasks/${b.id}/grade`, { items: [], promptItems: [] })
  assert.equal(gb.official, undefined)
  assert.equal(gb.after.mode, 'drill')
})
