// Free task packs: public/packs/<id>.json must match packs-src/<id>/ (rebuild with node extras/build-packs.mjs),
// and every task must be complete: both languages, a marking scheme starting with the answer, a valid mode.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildPack } from '../extras/build-packs.mjs'

for (const id of fs.readdirSync(new URL('../packs-src/', import.meta.url))) {
  test(`pack ${id}: the published JSON is up to date and every task is complete`, () => {
    const built = buildPack(id)
    const published = JSON.parse(fs.readFileSync(new URL(`../public/packs/${id}.json`, import.meta.url), 'utf8'))
    assert.deepEqual(published, built, 'run: node extras/build-packs.mjs')
    for (const s of built.sets) {
      assert.ok(s.title && s.course, 'a set has a title and a course')
      for (const t of s.tasks) {
        const where = `${s.title} / ${t.title}`
        assert.match(t.title, /^(M1|T1|T2) · /, where + ': title starts with its kind')
        assert.ok(t.promptMd.trim() && t.promptFiMd.trim(), where + ': English and Finnish statements')
        assert.ok(t.promptHtml && t.promptHtmlFi, where + ': editor HTML in both languages')
        assert.match(t.guidelines, /^Answer( \(.*?\))?: /, where + ': marking scheme starts with the answer')
        assert.ok(t.marking.length >= 2, where + ': marking points')
        assert.ok(['drill', 'scored'].includes(t.gradingMode), where + ': mode')
        assert.ok(Number.isInteger(t.maxPoints) && t.maxPoints > 0, where + ': points')
        if (t.title.startsWith('T1')) assert.equal(t.gradingMode, 'scored', where + ': T1 tasks are scored')
      }
    }
  })
}
