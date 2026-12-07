// Round-trip tests for public/mdconv.js (Desq task <-> Markdown file).
// Run: npm test. To run them on a whole notebook too: DESQ_EXPORT=/path/to/export.json npm test
// (the JSON from GET /api/export, or a folder of task .json files such as data/tasks).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import {
  htmlToMd, mdToHtml, htmlToText, taskToMd, parseTaskMd, changedFields, newTaskFromMd, imageNames,
  taskFileName, conflictFileName, shortId, subjectFolder,
} from '../public/mdconv.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

// the real extractItems() from public/app.js, run on jsdom
const { window } = new JSDOM('')
const appSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
const fnSrc = appSrc.match(/function extractItems\(html\) \{[\s\S]*?\n\}\n/)[0]
const extractItems = new Function('DOMParser', 'Node', `${fnSrc}; return extractItems`)(window.DOMParser, window.Node)

// "renders the same": text runs merged and whitespace collapsed, image links compared by their name,
// line breaks at the very start and end ignored (the editor trims them too)
function norm(items) {
  const out = []
  for (const it of items) {
    if (it.kind === 'text') {
      const v = it.value.replace(/\s+/g, ' ')
      if (out.at(-1)?.kind === 'text') out.at(-1).value = (out.at(-1).value + v).replace(/\s+/g, ' ')
      else out.push({ kind: 'text', value: v })
    } else if (it.kind === 'image') {
      const m = it.value.match(/(?:^|\/)images\/([A-Za-z0-9._-]+)$/)
      out.push({ kind: 'image', value: m ? m[1] : it.value })
    } else out.push({ ...it })
  }
  const kept = out.filter((it) => !(it.kind === 'text' && !it.value.trim()))
  while (kept[0]?.kind === 'br') kept.shift()
  while (kept.at(-1)?.kind === 'br') kept.pop()
  return kept
}

function loadTasks() {
  const tasks = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/real-tasks.json'), 'utf8')).tasks
  const extra = process.env.DESQ_EXPORT
  if (extra) {
    if (fs.statSync(extra).isDirectory()) {
      for (const f of fs.readdirSync(extra).filter((f) => f.endsWith('.json'))) tasks.push(JSON.parse(fs.readFileSync(path.join(extra, f), 'utf8')))
    } else tasks.push(...JSON.parse(fs.readFileSync(extra, 'utf8')).tasks)
  }
  return tasks
}

const m = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`

// hand-made cases for what the editor, the importers and the task-writing chats produce
const CASES = {
  'plain lines and an empty line': 'first line<br>second line<br><br>after an empty line',
  'inline and display formulas': `Solve ${m('x^2-4=0')} on ${m('[-2,2]')}.<br>${m('x=\\pm2')}<br>so ${m('a')}${m('b')} touch`,
  'formula with a trailing backslash-space': `${m('x=2{,}\\ ')}<br>either&nbsp;${m('x=4{,}\\ or\\ x=-1')}`,
  'text that looks like Markdown': 'costs $5 and \\ backslash<br># not a heading<br>## not either<br>a &lt;b&gt; tag in text and ![not](an image)<br>&lt;!-- not a comment',
  'indentation with nbsp': 'a)<br>&nbsp;&nbsp;&nbsp;&nbsp;indented step<br>&nbsp;',
  'pasted images': 'graph:<br><img src="/images/a1b2c3d4e5f60718.png"><br>under a path: <img src="/desq/images/0011223344556677.jpg"> inline',
  'data image from a signed-out notebook': 'shot <img src="data:image/png;base64,iVBORw0KGgo=">',
  'div and p blocks (chat imports)': `<div>a) Ratkaise ${m('x^2=4')}. (4 p.)</div><div>b) Toinen</div><p>para</p>tail`,
  'nested blocks and lists': '<div><div>inner</div></div>after<ul><li>one</li><li>two</li></ul>',
  'inline html kept': 'some <b>bold</b> and <span>span</span> and x<sub>1</sub>',
  'entities': 'A &amp; B &hellip; &#8730;2 &#x221E; &auml;',
  'raw newlines in html text': 'line one\ncontinues here<br>next',
  'statementToHtml output': `Find ${m('f(x)')}<br><br>[Figure: a parabola]`,
  'empty': '',
}

test('HTML -> Markdown -> HTML renders the same items, and Markdown is stable', () => {
  for (const [name, html] of Object.entries(CASES)) {
    const md = htmlToMd(html)
    const back = mdToHtml(md)
    assert.deepEqual(norm(extractItems(back)), norm(extractItems(html)), `items differ: ${name}\nmd: ${md}\nback: ${back}`)
    assert.equal(htmlToMd(back), md, `md -> html -> md not stable: ${name}`)
  }
})

test('the Markdown reads like the spec', () => {
  assert.equal(htmlToMd(`Find ${m('f(x)=x^3-3x+1')} on ${m('[-2,2]')}.`), 'Find $f(x)=x^3-3x+1$ on $[-2,2]$.')
  assert.equal(htmlToMd(`${m("f'(x)=3x^2-3")}<br><img src="/images/a1b2c3d4e5f60718.png">`), "$$f'(x)=3x^2-3$$\n\n![](../images/a1b2c3d4e5f60718.png)")
  assert.equal(htmlToMd('a<br>b<br><br>c'), 'a\n\nb\n\n\n\nc')
  assert.equal(htmlToMd('costs $5<br># x'), 'costs \\$5\n\n\\# x')
  assert.equal(mdToHtml('a\nb\n\nc\n\n\nd'), 'a<br>b<br>c<br><br>d')
  assert.equal(mdToHtml('$$x^2$$'), m('x^2'))
  assert.equal(mdToHtml('see ![](../images/abc.png) and ![](images/def.jpg)', { images: { 'def.jpg': '0123456789abcdef.jpg' } }), 'see <img src="/images/abc.png"> and <img src="/images/0123456789abcdef.jpg">')
})

test('Markdown -> HTML drops scripts and event handlers', () => {
  const html = mdToHtml('x <script>alert(1)</script> <img src="x.png" onerror="alert(1)"> <a href="javascript:alert(1)">l</a>')
  assert.ok(!/script|onerror|javascript/i.test(html), html)
  assert.ok(html.includes('<img src="x.png">'))
})

test('answerText is computed like the editor does it', () => {
  assert.equal(htmlToText(`a)&nbsp;<br>${m('x')}<br>Either&nbsp;${m('y')}&nbsp;or<br><br>`), 'a)\u00a0\n\nEither\u00a0\u00a0or')
})

test('real tasks: every field round-trips, and an untouched file changes nothing', () => {
  const tasks = loadTasks()
  assert.ok(tasks.length >= 2)
  for (const t of tasks) {
    for (const k of ['promptHtml', 'promptHtmlFi', 'answerHtml']) {
      const html = t[k] || ''
      const md = htmlToMd(html)
      const back = mdToHtml(md)
      assert.equal(htmlToMd(back), md, `${t.id} ${k}: md -> html -> md not stable`)
      assert.deepEqual(norm(extractItems(back)), norm(extractItems(html)), `${t.id} ${k}: items differ`)
    }
    const file = taskToMd(t)
    const parsed = parseTaskMd(file, { expectId: t.id })
    assert.ok(parsed.ok, `${t.id}: ${parsed.error}`)
    assert.deepEqual(changedFields(t, parsed.fields), {}, `${t.id}: an untouched file should change nothing`)
    // the file as written by Desq is itself stable
    assert.equal(taskToMd({ ...t, ...newTaskFromMd(parsed.fields), id: t.id, updatedAt: t.updatedAt, gradings: t.gradings }), file, `${t.id}: file not stable`)
  }
})

const sample = {
  id: '2026-12-04-3f9c2a',
  title: 'Extreme values of a cubic',
  subject: 'Mathematics (long)',
  source: 'K2025 task 5',
  maxPoints: 12,
  updatedAt: '2026-12-04T09:31:00.000Z',
  promptHtml: `Find the extreme values of ${m('f(x)=x^3-3x+1')} on ${m('[-2,2]')}.`,
  promptHtmlFi: `Määritä funktion ${m('f(x)=x^3-3x+1')} ääriarvot välillä ${m('[-2,2]')}.`,
  guidelines: '2 p: derivative correct.\n# a line starting with a hash\n<!-- not the marker -->\n\\# already escaped',
  answerHtml: `${m("f'(x)=3x^2-3")}<br><img src="/images/a1b2c3d4e5f60718.png">`,
  answerText: '',
  gradings: [{ at: '2026-12-03T10:14:00.000Z', result: { points: 10, max_points: 12, verdict: 'Good, but\nthe sign table is missing.' } }],
}

test('task file: format, edits and what is read back', () => {
  const file = taskToMd(sample)
  assert.match(file, /^---\ndesq: 1\nid: 2026-12-04-3f9c2a\nsubject: Mathematics \(long\)\nsource: K2025 task 5\nmaxPoints: 12\nupdatedAt: 2026-12-04T09:31:00.000Z\n---\n\n# Extreme values of a cubic\n\n## Task \(EN\)\n/)
  assert.match(file, /## Gradings\n\n- 2026-12-03 10:14 UTC · 10\/12 · Good, but the sign table is missing\.\n$/)
  const p = parseTaskMd(file, { expectId: sample.id })
  assert.ok(p.ok, p.error)
  assert.equal(p.fields.guidelines, sample.guidelines)
  assert.deepEqual(changedFields(sample, p.fields), {})

  // an edit in Drive: new answer line, title and points; Windows line endings and a final newline added by an editor
  const edited = file
    .replace("$$f'(x)=3x^2-3$$", "$$f'(x)=3x^2-3$$\n\n$$f'(x)=0 \\Leftrightarrow x=\\pm 1$$")
    .replace('# Extreme values of a cubic', '# Extreme values of a cubic (edited)')
    .replace('maxPoints: 12', 'maxPoints: 6')
    .replace(/## Gradings[\s\S]*$/, '## Gradings\n\n- edited by hand, ignored\n')
    .replace(/\n/g, '\r\n')
  const q = parseTaskMd(edited, { expectId: sample.id })
  assert.ok(q.ok, q.error)
  const ch = changedFields(sample, q.fields)
  assert.deepEqual(Object.keys(ch).sort(), ['answerHtml', 'answerText', 'maxPoints', 'title'])
  assert.equal(ch.answerHtml, `${m("f'(x)=3x^2-3")}<br>${m("f'(x)=0 \\Leftrightarrow x=\\pm 1")}<br><img src="/images/a1b2c3d4e5f60718.png">`)
  assert.equal(ch.title, 'Extreme values of a cubic (edited)')
  assert.equal(ch.maxPoints, 6)
})

test('task file: what cannot be read is refused, never guessed', () => {
  const file = taskToMd(sample)
  const bad = {
    'no front matter': file.replace(/^---[\s\S]*?---\n/, ''),
    'no desq: 1': file.replace('desq: 1\n', ''),
    'other id': file.replace('id: 2026-12-04-3f9c2a', 'id: 2026-12-01-000000'),
    'heading renamed': file.replace('## Answer', '## My answer'),
    'section missing': file.replace('## Task (FI)\n', ''),
    'no title': file.replace('# Extreme values of a cubic\n', ''),
    'text before the sections': file.replace('# Extreme values of a cubic\n', '# Extreme values of a cubic\nstray text\n'),
  }
  for (const [name, text] of Object.entries(bad)) {
    const p = parseTaskMd(text, { expectId: sample.id })
    assert.equal(p.ok, false, name)
    assert.ok(p.error, name)
  }
  // case and extra spaces in the headings are fine
  assert.ok(parseTaskMd(file.replace('## Marking guidelines', '##  marking Guidelines '), { expectId: sample.id }).ok)
})

test('task file: front matter values that need quoting', () => {
  const t = { ...sample, source: 'Exam: K2025 #5', title: 'A: "quoted" #title' }
  const p = parseTaskMd(taskToMd(t), { expectId: t.id })
  assert.ok(p.ok, p.error)
  assert.equal(p.fields.source, 'Exam: K2025 #5')
  assert.equal(p.fields.title, 'A: "quoted" #title')
  assert.deepEqual(changedFields(t, p.fields), {})
  // an unknown subject or invalid points are ignored rather than stored
  const q = parseTaskMd(taskToMd(sample).replace('subject: Mathematics (long)', 'subject: physics').replace('maxPoints: 12', 'maxPoints: lots'), { expectId: sample.id })
  assert.equal(q.fields.subject, 'Physics')
  assert.equal(q.fields.maxPoints, null)
  assert.deepEqual(changedFields(sample, q.fields), { subject: 'Physics' })
})

test('Inbox file in the task format becomes one new task', () => {
  const p = parseTaskMd(taskToMd(sample))
  const body = newTaskFromMd(p.fields)
  assert.equal(body.title, sample.title)
  assert.equal(body.promptHtml, sample.promptHtml)
  assert.equal(body.answerHtml, sample.answerHtml)
  assert.equal(body.maxPoints, 12)
  assert.deepEqual(imageNames(p.fields.answerMd), ['a1b2c3d4e5f60718.png'])
})

test('task file: a task in parts', () => {
  const t = {
    ...sample,
    promptHtml: 'Let f(x) = x<sup>3</sup> - 3x.',
    answerHtml: '',
    answerText: '',
    maxPoints: 12,
    parts: [
      { id: 'aa11', label: 'a', maxPoints: 4, promptHtml: 'Find the zeros.', promptHtmlFi: 'Etsi nollakohdat.', answerHtml: m('x=0'), answerText: 'x=0', lastCheck: { at: 'x' } },
      { id: 'bb22', label: 'b', maxPoints: 8, promptHtml: 'Find the extreme values.', promptHtmlFi: '', answerHtml: '', answerText: '', lastCheck: null },
    ],
    gradings: [{ id: 'g1', at: '2026-12-03T10:14:00Z', official: true, result: { points: 9, max_points: 12, verdict: 'Fine.', parts: [{ label: 'a', points: 4, max_points: 4 }, { label: 'b', points: 5, max_points: 8 }] } }],
  }
  const file = taskToMd(t)
  assert.match(file, /\nmaxPoints: 12\nparts: a:4, b:8\nupdatedAt:/)
  assert.doesNotMatch(file, /\n## Answer\n/, 'an empty shared answer is left out')
  assert.match(file, /## Marking guidelines\n\n[\s\S]*\n## a\) Task \(EN\)\n\nFind the zeros\.\n\n## a\) Task \(FI\)\n\nEtsi nollakohdat\.\n\n## a\) Answer\n\n\$\$x=0\$\$\n\n## b\) Task \(EN\)/)
  assert.match(file, /- 2026-12-03 10:14 UTC · 9\/12 \(a\) 4\/4, b\) 5\/8\) · official · Fine\./)
  const p = parseTaskMd(file, { expectId: t.id })
  assert.ok(p.ok, p.error)
  assert.equal(p.fields.parts.length, 2)
  assert.equal(p.fields.maxPoints, 12)
  assert.deepEqual(changedFields(t, p.fields), {}, 'an untouched file changes nothing')

  // an edit in Drive: b) gets an answer and 6 points; a) keeps its id and its step check (the server keeps that)
  const q = parseTaskMd(file.replace('parts: a:4, b:8', 'parts: a:4, b:6').replace('## b) Answer\n', '## b) Answer\n\n$$x=\\pm 1$$\n'), { expectId: t.id })
  assert.ok(q.ok, q.error)
  const ch = changedFields(t, q.fields)
  assert.deepEqual(Object.keys(ch).sort(), ['maxPoints', 'parts'])
  assert.equal(ch.maxPoints, 10)
  assert.deepEqual(ch.parts.map((x) => [x.id, x.label, x.maxPoints]), [['aa11', 'a', 4], ['bb22', 'b', 6]])
  assert.equal(ch.parts[0].answerHtml, t.parts[0].answerHtml, 'unchanged part keeps its HTML')
  assert.equal(ch.parts[1].answerHtml, m('x=\\pm 1'))
  assert.equal(ch.parts[1].answerText, htmlToText(m('x=\\pm 1')))

  // a new part c) added in Drive gets no id (the server gives it one)
  const r = parseTaskMd(file.replace('parts: a:4, b:8', 'parts: a:4, b:8, c:2').replace(MARK_RE, '## c) Task (EN)\n\nSketch it.\n\n## c) Task (FI)\n\n## c) Answer\n\n$&'), { expectId: t.id })
  assert.ok(r.ok, r.error)
  const rc = changedFields(t, r.fields)
  assert.deepEqual(rc.parts.map((x) => x.label), ['a', 'b', 'c'])
  assert.equal(rc.parts[2].id, undefined)
  assert.equal(rc.parts[2].promptHtml, 'Sketch it.')

  // parts that do not match the front matter are refused, never guessed
  for (const [name, text] of Object.entries({
    'part not listed': file.replace('parts: a:4, b:8', 'parts: a:4'),
    'bad parts line': file.replace('parts: a:4, b:8', 'parts: a=4'),
    'part section twice': file.replace('## b) Task (EN)', '## a) Task (EN)'),
    'unknown part section': file.replace('## b) Answer', '## b) Notes'),
  })) assert.equal(parseTaskMd(text, { expectId: t.id }).ok, false, name)

  // the parts removed by hand (line and sections): the task gets no parts
  const plain = file.replace('parts: a:4, b:8\n', '').replace(/## a\) Task \(EN\)[\s\S]*?(?=<!--)/, '## Answer\n\n')
  const s = parseTaskMd(plain, { expectId: t.id })
  assert.ok(s.ok, s.error)
  assert.deepEqual(changedFields(t, s.fields).parts, [])

  // an Inbox file in parts becomes a new task in parts
  const body = newTaskFromMd(p.fields)
  assert.deepEqual(body.parts.map((x) => [x.label, x.maxPoints, x.promptHtml]), [['a', 4, 'Find the zeros.'], ['b', 8, 'Find the extreme values.']])
  assert.equal(body.maxPoints, 12)
})
const MARK_RE = /<!-- Everything below/

test('file names and folders', () => {
  assert.equal(shortId('2026-12-04-3f9c2a'), '3f9c2a')
  assert.equal(shortId('3f9c2a7e-1234-5678'), '3f9c2a7e')
  assert.equal(taskFileName({ id: '2026-12-04-3f9c2a', title: 'a/b: c?' }), 'a-b- c- · 3f9c2a.md')
  assert.equal(conflictFileName({ id: '2026-12-04-3f9c2a', title: 'T' }, new Date(2026, 11, 4, 9, 5)), 'T · 3f9c2a (Drive copy 2026-12-04 09.05).md')
  assert.equal(subjectFolder('Mathematics (short)'), 'Mathematics')
  assert.equal(subjectFolder('Physics'), 'Physics')
  assert.equal(subjectFolder('Chemistry'), 'Other')
})
