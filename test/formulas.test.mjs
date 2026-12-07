// The formula sheet (B6): the data is complete, search finds formulas in English and Finnish, and every formula
// renders with the editor's own MathJax setup (the same renderer cloud/build-assets.js and the local server use).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { SECTIONS, allTex, orderedSections, matchItem } from '../public/formulas.js'

const require = createRequire(import.meta.url)

test('every section and formula has both names and LaTeX, no em dashes', () => {
  const ids = new Set()
  for (const s of SECTIONS) {
    assert.ok(s.id && !ids.has(s.id), `unique section id ${s.id}`)
    ids.add(s.id)
    assert.ok(['math', 'physics'].includes(s.space))
    assert.ok(s.en && s.fi && s.items.length >= 5, s.id)
    for (const i of s.items) {
      assert.ok(i.en && i.fi && i.tex, JSON.stringify(i))
      if (i.note) assert.equal(i.note.length, 2)
    }
  }
  assert.ok(allTex().length >= 200)
  assert.ok(!/—/.test(JSON.stringify(SECTIONS)))
})

test('the current space comes first', () => {
  assert.equal(orderedSections('math')[0].space, 'math')
  assert.equal(orderedSections('physics')[0].space, 'physics')
  assert.equal(orderedSections('physics').length, SECTIONS.length)
})

test('search: English, Finnish, accents, LaTeX words, every word must start a word', () => {
  const find = (q) => SECTIONS.flatMap((s) => s.items.filter((i) => matchItem(i, s, q)).map((i) => i.en))
  assert.ok(find('law of sines').includes('Law of sines'))
  assert.deepEqual(find('sinilause'), ['Law of sines'], 'word starts only: not kosinilause')
  assert.deepEqual(find('law of sines'), ['Law of sines'])
  assert.ok(find('pythagoraan').includes('Pythagorean theorem'))
  assert.ok(find('neliö').includes('Square of a sum'))
  assert.ok(find('nelio').includes('Square of a sum'), 'accents are ignored')
  assert.ok(find('arctan').length >= 2, 'LaTeX command names count')
  assert.ok(find('derivaatta osamäärän').includes('Quotient rule'))
  assert.deepEqual(find('derivative zzz'), [])
  assert.equal(find('').length, allTex().length)
})

test('every formula renders without a LaTeX error', async () => {
  const { latexToSvg } = require('rich-text-editor/server/mathSvg.js')
  const bad = []
  for (const tex of allTex()) {
    const svg = await new Promise((resolve) => latexToSvg(tex, resolve))
    if (!svg.startsWith('<svg') || /Virhe LaTeX/.test(svg)) bad.push(tex)
  }
  assert.deepEqual(bad, [])
})
