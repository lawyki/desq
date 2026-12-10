// The grader accepts only a complete grade from the model (server/grader.js): an answer with fields missing or
// garbled is asked for again and never stored as "0 points".
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { gradeProblem, repair, normalise } = createRequire(import.meta.url)('../server/grader.js')
const parts = [{ label: 'a', maxPoints: 3 }, { label: 'b', maxPoints: 3 }]
const full = () => ({
  points: 5, max_points: 6, verdict: 'Both final answers are correct.',
  final_answer: { stated: true, correct: true, comment: 'a) none; b) x = -2' },
  criteria: [{ criterion: 'a)', awarded: 2, possible: 3, comment: '' }, { criterion: 'b)', awarded: 3, possible: 3, comment: '' }],
  issues: [], strengths: [], to_full_points: '', improvements: [], quality: 85,
  parts: [{ label: 'a', points: 2, max_points: 3, comments: '' }, { label: 'b', points: 3, max_points: 3, comments: '' }],
})

test('a complete grade passes, with and without parts', () => {
  assert.equal(gradeProblem(full(), parts), '')
  const { parts: _, ...plain } = full()
  assert.equal(gradeProblem(plain, null), '')
  assert.equal(normalise(full(), 6, parts).points, 5)
})

test('the garbled answer that was once stored as 0/6 is refused', () => {
  // what the model sent on 10 Dec 2026: the verdict, then the rest lost inside a broken final_answer
  const broken = { points: 5, max_points: 6, verdict: 'Both final answers are correct. ... one point is deducted.', final_answer: '\n<parameter name="stated">true', correct: true, comment: 'a) no real solution; b) x = -2' }
  assert.equal(gradeProblem(repair(broken), parts), 'final_answer missing')
})

test('every missing piece is named', () => {
  const without = (k) => { const g = full(); delete g[k]; return g }
  assert.equal(gradeProblem(without('points'), parts), 'points missing')
  assert.equal(gradeProblem(without('verdict'), parts), 'verdict missing')
  assert.equal(gradeProblem(without('criteria'), parts), 'criteria missing')
  assert.equal(gradeProblem(without('improvements'), parts), 'improvements missing')
  assert.equal(gradeProblem(without('parts'), parts), 'points per part missing')
  assert.equal(gradeProblem({ ...full(), parts: [full().parts[0]] }, parts), 'points per part missing')
  assert.equal(gradeProblem({ ...full(), parts: [{ label: 'a' }, { label: 'b', points: 3 }] }, parts), 'a part without points')
  assert.equal(gradeProblem(null, null), 'not an object')
  assert.equal(repair('text'), null)
})

test('a field sent as JSON text is read back into its value', () => {
  const g = full()
  const asText = { ...g, parts: JSON.stringify(g.parts), criteria: JSON.stringify(g.criteria), final_answer: JSON.stringify(g.final_answer) }
  assert.notEqual(gradeProblem(asText, parts), '')
  const fixed = repair(asText)
  assert.equal(gradeProblem(fixed, parts), '')
  assert.equal(normalise(fixed, 6, parts).points, 5)
})
