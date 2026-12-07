// The command palette's matcher (public/palette.js): every typed letter in order, word starts and substrings first.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fuzzy } from '../public/palette.js'

test('palette: fuzzy matching and ranking', () => {
  assert.equal(fuzzy('xyz', 'Grade answer'), null)
  assert.ok(fuzzy('grd', 'Grade answer'))
  assert.deepEqual(fuzzy('ans', 'Grade answer').at, [6, 7, 8])
  // a substring beats scattered letters, a word start beats the middle of a word
  assert.ok(fuzzy('set', 'New set').score > fuzzy('set', 'Show the statement in Finnish').score)
  assert.ok(fuzzy('ext', 'Extreme values of a cubic').score > fuzzy('ext', 'Next task in the set').score)
  // accents and case do not matter
  assert.ok(fuzzy('aariarvot', 'Ääriarvot'))
  assert.ok(fuzzy('MAA02', 'maa02 · polynomial inequalities').score > 100)
  // word starts: "nt" finds "New task"
  const r = ['Next task in the set', 'New task', 'Sync with Google Drive now'].map((t) => [t, fuzzy('nt', t)?.score ?? -1]).sort((a, b) => b[1] - a[1])
  assert.ok(['New task', 'Next task in the set'].includes(r[0][0]))
  assert.equal(fuzzy('', 'anything').score, 0)
})
