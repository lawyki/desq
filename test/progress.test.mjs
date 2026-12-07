// The progress page numbers (public/progress.js) and the topic grouping's clean-up (server/topics.mjs).
import test from 'node:test'
import assert from 'node:assert/strict'
import { progressDoc, progressModel, topicItems } from '../public/progress.js'
import { cleanTopics, mockTopics, topicsKey, groupIssues } from '../server/topics.mjs'

const g = (points, max, at, issues = []) => ({ id: 'g' + at, at, result: { points, max_points: max, issues } })
const task = (id, extra) => ({ id, title: id, maxPoints: 12, gradings: [], ...extra })
const sets = [
  { id: 's1', title: 'MAA06 session', course: 'MAA06', mode: 'practice' },
  { id: 's2', title: 'Uni analysis', course: 'MAT-1', tier: 'purple', mode: 'practice' },
  { id: 's3', title: 'Mock exam', course: 'MAA06', mode: 'exam', exam: { startedAt: '2026-12-01' } },
]

test('progress: averages, scored and drill apart, purple apart, hidden exams', () => {
  const docs = [
    task('drill-a', { setId: 's1', gradings: [g(6, 12, '2026-12-01'), g(9, 12, '2026-12-02', [{ type: 'justification', severity: 'major', explanation: 'No sign table.' }])] }),
    task('scored-b', { setId: 's1', gradingMode: 'scored', officialGrade: { points: 3, max_points: 12, at: '2026-12-03', gradingId: 'x' }, gradings: [g(3, 12, '2026-12-03'), g(12, 12, '2026-12-04')] }),
    task('purple-c', { setId: 's2', gradings: [g(12, 12, '2026-12-05')] }),
    task('exam-d', { setId: 's3', gradings: [g(1, 12, '2026-12-06')] }),
    task('loose-e', {}),
  ].map(progressDoc)
  const m = progressModel(docs, sets)
  const o = m.overall
  assert.equal(o.total, 5)
  assert.equal(o.done, 3) // the hidden exam task does not count yet
  assert.equal(o.avg, 50) // drill-a 75%, scored-b official 25%
  assert.equal(o.scoredAvg, 25)
  assert.equal(o.scoredCount, 1)
  assert.equal(o.drillAvg, 75)
  assert.equal(o.purpleAvg, 100)
  assert.equal(o.purpleCount, 1)
  assert.equal(o.trend.length, 5) // every grading but the hidden exam's
  assert.deepEqual(m.groups.map((x) => x.course), ['MAA06', 'MAT-1', 'Not in a set'])
  const maa = m.groups[0]
  assert.equal(maa.sets.find((s) => s.id === 's3').hidden, true)
  assert.equal(maa.sets.find((s) => s.id === 's1').avg, 50)
  // issues come from each task's latest grading
  assert.equal(m.issues.length, 1)
  assert.equal(m.byType[0].label, 'Justification')
  assert.deepEqual(topicItems(m.issues)[0], { n: 1, id: 'drill-a', task: 'drill-a', type: 'justification', severity: 'major', text: 'No sign table.' })
})

test('topics: only real comment numbers, each once, biggest first; a cache key per language', async () => {
  const items = [1, 2, 3, 4].map((n) => ({ n, id: 't' + (n % 2), task: 'x', type: n < 3 ? 'calculation' : 'units', severity: 'minor', text: 'c' + n }))
  const t = cleanTopics([{ topic: 'Units', advice: 'Write units.', items: [3, 4, 99] }, { topic: 'Signs', advice: 'Check signs.', items: [1, 2, 3] }, { topic: '', items: [1] }], items)
  assert.deepEqual(t.map((x) => [x.topic, x.count]), [['Units', 2], ['Signs', 2]])
  assert.deepEqual(mockTopics(items).map((x) => x.count), [2, 2])
  assert.notEqual(await topicsKey(items, 'en'), await topicsKey(items, 'fi'))
  // one call, through the given fetch
  let sent = null
  const fetchImpl = async (url, opts) => {
    sent = JSON.parse(opts.body)
    return { ok: true, json: async () => ({ content: [{ type: 'tool_use', name: 'submit_topics', input: { topics: [{ topic: 'Etumerkit', advice: 'Tarkista.', items: [1, 2] }] } }] }) }
  }
  const out = await groupIssues(items, { lang: 'fi', apiKey: 'k', fetchImpl })
  assert.equal(out[0].topic, 'Etumerkit')
  assert.match(sent.system, /Finnish/)
  assert.equal(sent.tool_choice.name, 'submit_topics')
})
