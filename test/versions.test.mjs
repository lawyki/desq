// Version history rules (public/versions.js): what a save writes, merging saves while typing, pruning, the word diff.
import test from 'node:test'
import assert from 'node:assert/strict'
import { planSave, pruneKeys, diffWords, changedText, fieldsOf, versionKey, keyToIso, KEY_RE, MERGE_MS, KEEP } from '../public/versions.js'

const task = (extra = {}) => ({ id: 't1', title: 'Cubic', subject: 'Mathematics (long)', source: '', maxPoints: 6, promptHtml: 'Find the extremes.', promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', updatedAt: '2026-12-07T09:00:00.000Z', gradings: [{ x: 1 }], ...extra })
const T0 = Date.parse('2026-12-07T10:00:00.000Z')

test('versions: the first save keeps the task as it was, then the new state', async () => {
  const prev = task()
  const next = task({ answerHtml: 'x = 1' })
  const { writes, merge } = await planSave({ latest: null, prev, task: next, via: 'edit', now: T0 })
  assert.equal(merge, false)
  assert.deepEqual(writes.map((w) => w.via), ['earlier', 'edit'])
  assert.equal(writes[0].at, '2026-12-07T09:00:00.000Z')
  assert.equal(writes[0].fields.answerHtml, '')
  assert.equal(writes[1].fields.answerHtml, 'x = 1')
  assert.ok(KEY_RE.test(writes[1].key) && keyToIso(writes[1].key) === writes[1].at)
  // gradings and other bookkeeping are not part of a version
  assert.equal('gradings' in writes[1].fields, false)
})

test('versions: saves while typing go into one version for 5 minutes; a Drive edit or a restore never merges', async () => {
  const first = await planSave({ latest: null, prev: null, task: task({ answerHtml: 'a' }), now: T0 })
  const latest = { ...first.writes.at(-1) }
  const typed = await planSave({ latest, task: task({ answerHtml: 'ab' }), now: T0 + 60_000 })
  assert.equal(typed.merge, true)
  assert.equal(typed.writes[0].key, latest.key)
  assert.equal(typed.writes[0].at, latest.at)
  assert.equal(typed.writes[0].savedAt, new Date(T0 + 60_000).toISOString())
  const later = await planSave({ latest, task: task({ answerHtml: 'abc' }), now: T0 + MERGE_MS + 1 })
  assert.equal(later.merge, false)
  assert.notEqual(later.writes[0].key, latest.key)
  const drive = await planSave({ latest, task: task({ answerHtml: 'from drive' }), via: 'drive', now: T0 + 1000 })
  assert.equal(drive.merge, false)
  assert.equal(drive.writes[0].via, 'drive')
  const restore = await planSave({ latest, task: task({ answerHtml: 'old' }), via: 'restore', now: T0 + 1000 })
  assert.equal(restore.merge, false)
  // nothing changed in the editable fields: nothing is written
  const same = await planSave({ latest, task: task({ answerHtml: 'a', gradings: [] }), now: T0 + 2000 })
  assert.equal(same.writes.length, 0)
  // an unknown via counts as an edit
  assert.equal((await planSave({ latest: null, task: task(), via: 'hack', now: T0 })).writes[0].via, 'edit')
})

test('versions: parts are part of a version, step checks are not', async () => {
  const p = { id: 'p1', label: 'a', maxPoints: 3, promptHtml: 'A', promptHtmlFi: '', answerHtml: 'x', answerText: 'x', lastCheck: { at: 'now' } }
  const f = fieldsOf(task({ parts: [p] }))
  assert.deepEqual(Object.keys(f.parts[0]), ['id', 'label', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'answerHtml', 'answerText'])
  assert.equal(fieldsOf(task()).parts, null)
  const a = await planSave({ latest: null, task: task({ parts: [p] }), now: T0 })
  const b = await planSave({ latest: a.writes.at(-1), task: task({ parts: [{ ...p, lastCheck: { at: 'later' } }] }), now: T0 + 10 })
  assert.equal(b.writes.length, 0)
})

test('versions: pruning keeps the newest 50', () => {
  const keys = Array.from({ length: 53 }, (_, i) => versionKey(new Date(T0 + i * 1000).toISOString())).reverse()
  const drop = pruneKeys(keys)
  assert.equal(drop.length, 3)
  assert.deepEqual(drop, [...keys].sort().slice(0, 3))
  assert.equal(pruneKeys(keys.slice(0, KEEP)).length, 0)
})

test('versions: word diff and the changed fields', () => {
  assert.deepEqual(diffWords('the cat sat', 'the dog sat'), [['=', 'the '], ['-', 'cat'], ['+', 'dog'], ['=', ' sat']])
  assert.deepEqual(diffWords('', 'new'), [['+', 'new']])
  assert.deepEqual(diffWords('same', 'same'), [['=', 'same']])
  const rebuilt = (ops, side) => ops.filter(([o]) => o === '=' || o === side).map(([, t]) => t).join('')
  const a = 'f(x) = x^3 - 3x so f\'(x) = 3x^2 - 3 and the zeros are 1 and -1'
  const b = 'f(x) = x^3 - 3x hence f\'(x) = 3x^2 - 3, zeros 1 and -1, sign table below'
  const ops = diffWords(a, b)
  assert.equal(rebuilt(ops, '-'), a)
  assert.equal(rebuilt(ops, '+'), b)
  // too long to compare word by word: one block out, one block in
  assert.deepEqual(diffWords('a b', 'c d', 1), [['-', 'a b'], ['+', 'c d']])
  const toText = (h) => String(h || '').replace(/<[^>]+>/g, '')
  const fa = fieldsOf(task({ answerHtml: '<p>x = 1</p>' }))
  const fb = fieldsOf(task({ title: 'Cubic 2', answerHtml: '<p>x = 2</p>' }))
  assert.deepEqual(changedText(fa, fb, toText).map((c) => c.label), ['Title', 'Answer'])
  assert.deepEqual(changedText(fa, fa, toText), [])
})
