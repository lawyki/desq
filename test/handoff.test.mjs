import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as H from '../public/handoff.js'

test('handoff: only real content is worth moving', () => {
  assert.equal(H.hasContent({ stores: { tasks: [], sets: [] }, prefs: { 'desq-theme': 'dark' }, unsaved: {} }), false)
  assert.equal(H.hasContent({ stores: { tasks: [{ id: 'a' }] } }), true)
  assert.equal(H.hasContent({ stores: { history: [{ taskId: 'a', key: 'k' }] } }), true)
  assert.equal(H.hasContent({ stores: {}, unsaved: { 'desq-unsaved:x': '{}' } }), true)
})

test('handoff: new records come in, identical ones are skipped, the newer copy stays and the other is kept', () => {
  const here = new Map([
    ['same', { id: 'same', title: 'A', updatedAt: '2026-12-01T00:00:00Z' }],
    ['older-here', { id: 'older-here', title: 'old', updatedAt: '2026-12-01T00:00:00Z' }],
    ['newer-here', { id: 'newer-here', title: 'new', updatedAt: '2026-12-08T00:00:00Z' }],
  ])
  const incoming = [
    { id: 'same', title: 'A', updatedAt: '2026-12-01T00:00:00Z' },
    { id: 'older-here', title: 'newer from old address', updatedAt: '2026-12-05T00:00:00Z' },
    { id: 'newer-here', title: 'older from old address', updatedAt: '2026-12-02T00:00:00Z' },
    { id: 'fresh', title: 'only there' },
    null,
    { title: 'no id' },
  ]
  const { put, versions } = H.planStore('tasks', here, incoming)
  assert.deepEqual(put.map((r) => r.id).sort(), ['fresh', 'older-here'])
  // both losing copies are kept as versions: the one replaced here and the one that did not come in
  assert.deepEqual(versions.map((r) => r.title).sort(), ['old', 'older from old address'])
  // other stores: the newer wins too, and nothing is turned into versions
  const sets = H.planStore('sets', new Map([['s', { id: 's', updatedAt: '2026-12-09T00:00:00Z' }]]), [{ id: 's', updatedAt: '2026-12-01T00:00:00Z' }])
  assert.deepEqual(sets, { put: [], versions: [] })
})

test('handoff: a kept copy becomes a version in the app history format', async () => {
  const v = await H.versionOf({ id: 't1', title: 'T', answerHtml: 'x', updatedAt: '2026-12-02T10:00:00.000Z' }, Date.parse('2026-12-09T00:00:00Z'))
  assert.equal(v.taskId, 't1')
  assert.equal(v.via, 'import')
  assert.equal(v.at, '2026-12-02T10:00:00.000Z')
  assert.equal(v.key, '2026-12-02T10-00-00-000Z')
  assert.equal(v.fields.answerHtml, 'x')
  assert.match(v.hash, /^[0-9a-f]+$/)
  // a date in the future is clamped to now
  const f = await H.versionOf({ id: 't2', updatedAt: '2030-01-01T00:00:00Z' }, Date.parse('2026-12-09T00:00:00Z'))
  assert.equal(f.at, '2026-12-09T00:00:00.000Z')
})
