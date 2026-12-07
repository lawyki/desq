// Print / PDF (B7): the printed document of a task or a set, with answers, grading, or as an exam paper.
import test from 'node:test'
import assert from 'node:assert/strict'
import { printDocument, gradingToPrint, statementOf } from '../public/print.js'

const g = (id, points, extra = {}) => ({ id, at: '2026-12-01T10:00:00Z', model: 'mock', result: { points, max_points: 12, verdict: `Verdict ${id}`, criteria: [{ criterion: 'Derivative', awarded: 2, possible: 2, comment: 'ok' }], issues: [], improvements: [{ priority: 'points', tip: 'Justify with $f\'(x)$' }] }, ...extra })
const t1 = { id: 'a', title: 'Extreme values', subject: 'Mathematics (long)', source: 'K2025 5', maxPoints: 12, promptHtml: '<p>Find the extremes of <img src="/math.svg?latex=x%5E3"></p>', promptHtmlFi: '<p>Etsi ääriarvot</p>', answerHtml: '<p>My answer</p>', gradings: [g('g1', 4), g('g2', 10)] }
const t2 = { id: 'b', title: 'Parts task', maxPoints: 9, promptHtml: '<p>Intro</p>', parts: [{ id: 'p1', label: 'a', maxPoints: 4, promptHtml: '<p>Part a</p>', answerHtml: '<p>Answer a</p>' }, { id: 'p2', label: 'b', maxPoints: 5, promptHtml: '', promptHtmlFi: '<p>Osa b</p>', answerHtml: '' }], gradings: [] }
const set = { id: 's', title: 'MAA06 mock', course: 'MAA06', subject: 'Mathematics (long)', mode: 'exam', timeLimitMin: 60, taskIds: ['a', 'b'] }

test('statement language with a fallback to the other one', () => {
  assert.match(statementOf(t1, 'fi'), /Etsi/)
  assert.match(statementOf(t1, 'en'), /Find/)
  assert.match(statementOf(t2.parts[1], 'en'), /Osa b/)
})

test('one task with its answer: title, points, statement, answer, no grading unless asked', () => {
  const html = printDocument({ tasks: [t1] })
  assert.match(html, /<h2>Extreme values<span class="pr-pts">12 p<\/span><\/h2>/)
  assert.match(html, /K2025 5/)
  assert.match(html, /math\.svg\?latex=x%5E3/, 'formulas stay SVG images')
  assert.match(html, /My answer/)
  assert.doesNotMatch(html, /Grading/)
  assert.doesNotMatch(html, /pr-head/, 'one task has no document header')
})

test('grading: the official one of a scored task, otherwise the latest', () => {
  assert.equal(gradingToPrint(t1).entry.id, 'g2')
  const scored = { ...t1, officialGrade: { gradingId: 'g1', points: 4 } }
  assert.equal(gradingToPrint(scored).entry.id, 'g1')
  assert.equal(gradingToPrint(scored).official, true)
  const html = printDocument({ tasks: [scored] }, { withGrading: true })
  assert.match(html, /Grading: 4 \/ 12 · official/)
  assert.match(html, /How to improve/)
  assert.match(html, /Derivative/)
  assert.match(printDocument({ tasks: [t2] }, { withGrading: true }), /Not graded yet/)
  assert.match(printDocument({ tasks: [t1] }, { withGrading: true, gradingHidden: true }), /Hidden until the exam is submitted/)
  assert.doesNotMatch(printDocument({ tasks: [t1] }, { withGrading: true, gradingHidden: true }), /Verdict/)
})

test('a set: header with course, points and time, numbered tasks, parts with their own points and answers', () => {
  const html = printDocument({ set, tasks: [t1, t2] })
  assert.match(html, /<h1>MAA06 mock<\/h1>/)
  assert.match(html, /MAA06 · Mathematics \(long\) · 2 tasks · 21 points · time 60 min/)
  assert.match(html, /<span class="pr-n">1\.<\/span> Extreme values/)
  assert.match(html, /<span class="pr-n">2\.<\/span> Parts task<span class="pr-pts">9 p<\/span>/)
  assert.match(html, /a\)<span class="pr-pts">4 p<\/span>/)
  assert.match(html, /Answer a/)
  assert.match(html, /No answer yet/, 'an empty part answer says so')
})

test('exam paper: statements and points, a name line, no answers, no grading, no sources', () => {
  const html = printDocument({ set, tasks: [t1, t2] }, { paper: true, withGrading: true })
  assert.match(html, /pr-doc paper/)
  assert.match(html, /pr-name/)
  assert.match(html, /Find the extremes/)
  assert.match(html, /Part a/)
  assert.doesNotMatch(html, /My answer|Answer a|pr-answer|Grading|K2025/)
})

test('text is escaped; no em dashes', () => {
  const html = printDocument({ tasks: [{ ...t1, title: '<b>x</b> & y' }] }, { withGrading: true })
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt; &amp; y/)
  assert.doesNotMatch(printDocument({ set, tasks: [t1, t2] }, { withGrading: true }), /—/)
})
