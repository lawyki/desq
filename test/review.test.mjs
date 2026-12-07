// The Review queue (public/sets.js reviewQueue) and the copy rules: a copy is always drill.
import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewQueue, effectiveMode, modeChange, creationFields, recordGrading } from '../public/sets.js'

const NOW = Date.parse('2026-12-07T12:00:00Z')
const ago = (d) => new Date(NOW - d * 864e5).toISOString()
const row = (id, extra) => ({ id, title: id, maxPoints: 12, lastScore: null, gradedAt: null, createdAt: ago(30), ...extra })

test('review: under 75% or graded more than 14 days ago; lowest score first, then the oldest', () => {
  const rows = [
    row('good-fresh', { lastScore: 11, gradedAt: ago(2) }),
    row('good-old', { lastScore: 12, gradedAt: ago(20) }),
    row('low-new', { lastScore: 6, gradedAt: ago(1) }),
    row('low-older', { lastScore: 6, gradedAt: ago(5) }),
    row('lowest', { lastScore: 2, gradedAt: ago(3) }),
    row('never', {}),
    row('edge', { lastScore: 9, gradedAt: ago(14) }), // exactly 75% and 14 days: not yet
  ]
  const q = reviewQueue(rows, { now: NOW })
  assert.deepEqual(q.map((x) => x.task.id), ['lowest', 'low-older', 'low-new', 'good-old'])
  assert.equal(q.find((x) => x.task.id === 'good-old').old, true)
  assert.equal(q.find((x) => x.task.id === 'lowest').low, true)
  // hidden scores (an exam not submitted yet) stay out
  assert.deepEqual(reviewQueue(rows, { now: NOW, hidden: (t) => t.id === 'lowest' }).map((x) => x.task.id), ['low-older', 'low-new', 'good-old'])
})

test('review: a task and its copies are one family; the newest graded attempt decides', () => {
  const orig = row('orig', { lastScore: 4, gradedAt: ago(10), createdAt: ago(40) })
  // a copy made after the grading and not graded yet: the retry has started
  const started = row('copy1', { copyOf: 'orig', createdAt: ago(1) })
  let q = reviewQueue([orig, started], { now: NOW })
  assert.equal(q.length, 1)
  assert.equal(q[0].started.id, 'copy1')
  // the copy graded well: the family leaves the queue
  q = reviewQueue([orig, { ...started, lastScore: 11, gradedAt: ago(0.5) }], { now: NOW })
  assert.equal(q.length, 0)
  // the copy graded badly: the family is back, with the copy as the attempt, and two attempts counted
  q = reviewQueue([orig, { ...started, lastScore: 5, gradedAt: ago(0.5) }], { now: NOW })
  assert.equal(q[0].task.id, 'copy1')
  assert.equal(q[0].attempts, 2)
  assert.equal(q[0].started, null)
})

test('copies: always drill, never an official score', () => {
  const t = { id: 'c', gradings: [] }
  creationFields(t, { copyOf: 'orig', gradingMode: 'scored' })
  assert.equal(t.copyOf, 'orig')
  assert.equal(t.gradingMode, undefined)
  assert.equal(effectiveMode(t, { mode: 'exam' }), 'drill')
  assert.equal(modeChange(t, 'scored').ok, false)
  recordGrading(t, { result: { points: 3, max_points: 12 } }, { mode: 'exam' })
  assert.equal(t.officialGrade, undefined)
  const s = { id: 's', gradings: [] }
  creationFields(s, { gradingMode: 'scored' })
  assert.equal(s.gradingMode, 'scored')
})
