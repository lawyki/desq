// Search across task content (public/search.js): the text of a task, folding, every word somewhere, snippets.
import test from 'node:test'
import assert from 'node:assert/strict'
import { htmlText, searchDoc, fold, parseQuery, matchDoc, snippets, markHtml } from '../public/search.js'

const math = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex}">`

test('search: the text of a task, formulas as LaTeX, parts included', () => {
  assert.equal(htmlText(`Solve ${math('x^2=4')}<br>then <b>check</b> &amp; done <img src="/images/a.png">`), 'Solve $x^2=4$\nthen check & done')
  const doc = searchDoc({
    id: 't', title: 'Ääriarvot', source: 'K2025 task 5', promptHtml: 'Intro', promptHtmlFi: 'Johdanto', answerHtml: '', guidelines: '2 p: derivative',
    parts: [{ label: 'a', promptHtml: 'Part one', promptHtmlFi: '', answerHtml: `f'(x)=0 ${math('\\frac{1}{2}')}` }],
  })
  assert.equal(doc.prompt, 'Intro\na) Part one')
  assert.equal(doc.promptFi, 'Johdanto')
  assert.equal(doc.answer, "a) f'(x)=0 $\\frac{1}{2}$")
  assert.equal(doc.guidelines, '2 p: derivative')
})

test('search: case and accents do not matter, positions stay right', () => {
  assert.equal(fold('Ääriarvo'), 'aariarvo')
  assert.equal(fold('Ääriarvo').length, 'Ääriarvo'.length)
  assert.deepEqual(parseQuery('Derivative  "sign table" derivative'), ['derivative', 'sign table'])
  const doc = { title: 'Ääriarvot', source: '', prompt: 'Find the extremes', promptFi: 'Etsi ääriarvot', answer: 'The sign table shows', guidelines: '' }
  const m = matchDoc(doc, parseQuery('aariarvot'))
  assert.ok(m && m.hits.title && m.hits.promptFi)
  assert.deepEqual(m.hits.promptFi, [[5, 14]])
  assert.equal(doc.promptFi.slice(5, 14), 'ääriarvot')
})

test('search: every word has to be there, in any field; title hits weigh more', () => {
  const a = { title: 'Derivative drill', source: '', prompt: '', promptFi: '', answer: 'x = 1', guidelines: '' }
  const b = { title: 'Cubic', source: '', prompt: 'Use the derivative', promptFi: '', answer: '', guidelines: '' }
  assert.equal(matchDoc(a, parseQuery('derivative sign')), null)
  assert.ok(matchDoc(b, parseQuery('derivative cubic')))
  assert.ok(matchDoc(a, parseQuery('derivative')).score > matchDoc(b, parseQuery('derivative')).score)
  assert.deepEqual(matchDoc(a, []), { score: 0, hits: {} })
  // LaTeX is searchable
  assert.ok(matchDoc({ ...a, answer: 'so $x^2=4$' }, parseQuery('x^2')))
})

test('search: snippets around the hits, escaped and marked', () => {
  const text = 'word '.repeat(60) + 'the <derivative> is zero ' + 'more '.repeat(60)
  const m = matchDoc({ title: '', source: '', prompt: text, promptFi: '', answer: '', guidelines: '' }, parseQuery('derivative'))
  const [s] = snippets(text, m.hits.prompt)
  assert.match(s, /^… /)
  assert.match(s, / …$/)
  assert.match(s, /&lt;<mark>derivative<\/mark>&gt;/)
  assert.ok(s.length < 260)
  assert.equal(markHtml('a<b', [[0, 1]]), '<mark>a</mark>&lt;b')
})
