// B7: print / PDF of a task or a set, with answers and grading or as an exam paper; Ctrl+P; the browser's own print
// of an open task; formulas loaded and kept as vectors; phone width. window.print is stubbed to record the document.
// APP (default the local Worker), NAME, SIGNED_OUT=1.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-b7-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString()
const m = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex}">`
const g = (id, points) => ({ id, at: ago(2), model: 'mock', result: { points, max_points: 12, verdict: `Verdict ${id}.`, criteria: [{ criterion: 'Derivative', awarded: 2, possible: 2, comment: 'Correct.' }], issues: [{ step: 'x', type: 'justification', severity: 'major', explanation: 'No sign table.', fix: 'Add one.' }], improvements: [{ priority: 'points', tip: 'Use a sign table.' }], final_answer: { stated: true, correct: true, comment: 'Right.' } } })
const T = (id, extra) => ({ id, subject: 'Mathematics (long)', source: 'K2025 5', maxPoints: 12, promptHtml: '', promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', createdAt: ago(30), updatedAt: ago(1), gradings: [], lastCheck: null, ...extra })
const tasks = [
  T('2026-12-07-pr000a', { title: 'Extreme values', setId: '2026-12-07-prs001', promptHtml: `<p>Find the extreme values of ${m('f(x)=x^3-3x')}.</p>`, promptHtmlFi: `<p>Määritä funktion ${m('f(x)=x^3-3x')} ääriarvot.</p>`, answerHtml: `<p>Derivative ${m("f'(x)=3x^2-3")} so ${m('x=\\pm 1')}.</p>`, answerText: 'x', gradings: [g('g1', 6), g('g2', 10)] }),
  T('2026-12-07-pr000b', { title: 'Parts task', setId: '2026-12-07-prs001', maxPoints: 9, promptHtml: '<p>Two parts.</p>', parts: [{ id: 'p1', label: 'a', maxPoints: 4, promptHtml: `<p>Solve ${m('x^2=4')}.</p>`, promptHtmlFi: '', answerHtml: '<p>Answer of part a.</p>', answerText: 'a' }, { id: 'p2', label: 'b', maxPoints: 5, promptHtml: '<p>Explain.</p>', promptHtmlFi: '', answerHtml: '', answerText: '' }] }),
  T('2026-12-07-pr000c', { title: 'Exam task', setId: '2026-12-07-prs002', promptHtml: '<p>Exam statement.</p>', answerHtml: '<p>Exam answer.</p>', answerText: 'e', gradings: [g('g3', 3)] }),
]
const sets = [
  { id: '2026-12-07-prs001', title: 'MAA06 mock', subject: 'Mathematics (long)', course: 'MAA06', mode: 'practice', taskIds: ['2026-12-07-pr000a', '2026-12-07-pr000b'], createdAt: ago(30), updatedAt: ago(30), exam: null },
  { id: '2026-12-07-prs002', title: 'Running exam', subject: 'Mathematics (long)', course: 'MAA06', mode: 'exam', timeLimitMin: 60, taskIds: ['2026-12-07-pr000c'], createdAt: ago(30), updatedAt: ago(30), exam: { startedAt: new Date().toISOString(), minutes: 60 } },
]
if (!SIGNED_OUT) {
  const res = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks, sets }) })
  ok('setup: import', res.ok)
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
// record what would be printed
await page.addInitScript(() => {
  window.__prints = []
  window.print = () => {
    const root = document.querySelector('#print-root')
    const imgs = [...root.querySelectorAll('img')]
    window.__prints.push({ html: root.innerHTML, text: root.innerText, title: document.title, printing: document.body.classList.contains('printing'), imgs: imgs.length, drawn: imgs.filter((i) => i.complete && i.naturalWidth > 0).length })
  }
})
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
if (SIGNED_OUT) {
  await page.evaluate(
    async ({ tasks, sets }) => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('desq', 3)
        r.onsuccess = () => res(r.result)
        r.onerror = () => rej(r.error)
      })
      await new Promise((res, rej) => {
        const tx = db.transaction(['tasks', 'sets'], 'readwrite')
        for (const t of tasks) tx.objectStore('tasks').put(t)
        for (const s of sets) tx.objectStore('sets').put(s)
        tx.oncomplete = res
        tx.onerror = () => rej(tx.error)
      })
      db.close()
    },
    { tasks, sets },
  )
  await page.reload({ waitUntil: 'networkidle' })
}
await page.waitForSelector('#task-list li[data-id="2026-12-07-pr000a"]')
const last = () => page.evaluate(() => window.__prints.at(-1) || null)
const count = () => page.evaluate(() => window.__prints.length)
const afterprint = () => page.evaluate(() => window.dispatchEvent(new Event('afterprint')))

// a task with its answer and grading
await page.click('#task-list li[data-id="2026-12-07-pr000a"]')
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Extreme values')
await page.click('#print-task')
await page.waitForSelector('#print-dialog:not(.hidden)')
ok('Print opens the dialog, Print button focused', await page.evaluate(() => document.activeElement?.id === 'print-go'))
ok('a task in a set: choose this task or the whole set (2 tasks)', (await page.locator('#print-scope-box').isVisible()) && /The whole set “MAA06 mock” \(2 tasks\)/.test(await page.locator('#print-set-label').textContent()))
await page.check('#print-grading')
await page.click('#print-go')
await page.waitForFunction(() => window.__prints.length === 1)
let p = await last()
ok('printed: title, points, source, statement, answer', /Extreme values/.test(p.text) && /12 p/.test(p.text) && /K2025 5/.test(p.text) && /Find the extreme values/.test(p.text) && /Derivative/.test(p.text))
ok('... with the grading (latest: 10 / 12, How to improve, points, issues)', /Grading: 10 \/ 12/.test(p.text) && /How to improve/.test(p.text) && /No sign table/.test(p.text))
ok('... every formula loaded before printing, as SVG images', p.imgs >= 3 && p.drawn === p.imgs && /math\.svg\?latex=/.test(p.html), `${p.drawn}/${p.imgs}`)
ok('... the page title is the file name for a PDF', p.title === 'Extreme values', p.title)
ok('... and the page itself is replaced while printing', p.printing && (await page.evaluate(() => { const st = document.createElement('style'); return true })))
// the print layout and a real PDF
await page.emulateMedia({ media: 'print' })
const appHidden = await page.evaluate(() => getComputedStyle(document.querySelector('.app')).display === 'none' && getComputedStyle(document.querySelector('#print-root')).display === 'block')
ok('print media: only the document shows', appHidden)
await page.screenshot({ path: `${SHOTS}/print-task.png`, fullPage: true })
const pdf = await page.pdf({ format: 'A4', printBackground: false })
fs.writeFileSync(`${SHOTS}/task.pdf`, pdf)
const raw = pdf.toString('latin1')
const images = (raw.match(/\/Subtype\s*\/Image/g) || []).length
ok('PDF made; formulas are vectors (no raster images in it)', pdf.length > 5000 && images === 0, `${pdf.length} bytes, ${images} images`)
await page.emulateMedia({ media: 'screen' })
await afterprint()
ok('after printing the page comes back (title restored, document cleared)', (await page.evaluate(() => !document.body.classList.contains('printing') && !document.querySelector('#print-root').innerHTML && document.title === 'Desq')))

// Ctrl+P: our dialog, the whole set as an exam paper
await page.locator('#answer-host [contenteditable]').first().click()
await page.keyboard.press('Control+p')
await page.waitForSelector('#print-dialog:not(.hidden)')
ok('Ctrl+P opens the Desq print dialog (also from inside the editor)', true)
await page.check('input[name="print-scope"][value="set"]')
await page.check('input[name="print-mode"][value="paper"]')
ok('exam paper: the grading option is off, saying why', (await page.isDisabled('#print-grading')) && /not on an exam paper/.test(await page.locator('#print-grading-hint').textContent()))
await page.click('#print-go')
await page.waitForFunction(() => window.__prints.length === 2)
p = await last()
ok('exam paper of the set: header, name line, both tasks numbered with points', /MAA06 mock/.test(p.text) && /pr-name/.test(p.html) && /1\.\s*Extreme values/.test(p.text) && /2\.\s*Parts task/.test(p.text) && /a\)\s*4 p/.test(p.text))
ok('... no answers, no grading, no sources', !/Derivative|Answer of part a|Grading|K2025/.test(p.text))
ok('... file name says exam paper', p.title === 'MAA06 mock (exam paper)', p.title)
await afterprint()

// set view: the set with answers, in Finnish
await page.click('#task-list li.set-head[data-set="2026-12-07-prs001"]')
await page.waitForSelector('#set-view:not(.hidden)')
await page.click('#print-set')
await page.waitForSelector('#print-dialog:not(.hidden)')
ok('from the set view: no task or set choice', await page.locator('#print-scope-box').isHidden())
await page.selectOption('#print-lang', 'fi')
await page.click('#print-go')
await page.waitForFunction(() => window.__prints.length === 3)
p = await last()
ok('the set with answers: each part with its answer, an empty one says so', /Answer of part a/.test(p.text) && /No answer yet/.test(p.text) && /MAA06 · Mathematics \(long\) · 2 tasks · 21 points/.test(p.text))
ok('statements in Finnish, the English one where there is no Finnish', /Määritä funktion/.test(p.text) && /Two parts/.test(p.text))
await afterprint()

// running exam: grading stays hidden
await page.click('#task-list li.set-head[data-set="2026-12-07-prs002"]')
await page.waitForSelector('#set-view:not(.hidden)')
await page.click('#print-set')
await page.waitForSelector('#print-dialog:not(.hidden)')
ok('an exam not submitted yet: grading cannot be printed', (await page.isDisabled('#print-grading')) && /hidden until the exam is submitted/.test(await page.locator('#print-grading-hint').textContent()))
await page.keyboard.press('Escape')
ok('Esc closes the dialog, the focus goes back to Print', (await page.locator('#print-dialog').isHidden()) && (await page.evaluate(() => document.activeElement?.id === 'print-set')))
ok('nothing printed on Esc', (await count()) === 3)

// the browser's own print of an open task (menu, no dialog)
await page.click('#task-list li[data-id="2026-12-07-pr000a"]')
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Extreme values')
await page.fill('#title', 'Extreme values (edited)')
await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
const fb = await page.evaluate(() => ({ printing: document.body.classList.contains('printing'), text: document.querySelector('#print-root').innerText }))
ok('browser menu print: the open task as on screen, with the answer', fb.printing && /Extreme values \(edited\)/.test(fb.text) && /Derivative/.test(fb.text))
await afterprint()
ok('... cleared afterwards', (await page.evaluate(() => document.querySelector('#print-root').innerHTML)) === '')

// palette
await page.keyboard.press('Control+k')
await page.keyboard.type('exam paper')
await page.keyboard.press('Enter')
await page.waitForSelector('#print-dialog:not(.hidden)')
ok('palette: "Print as exam paper" opens the dialog with exam paper chosen', await page.isChecked('input[name="print-mode"][value="paper"]'))
await page.click('#print-cancel')

// phone
await page.setViewportSize({ width: 390, height: 844 })
await page.click('#print-task')
await page.waitForSelector('#print-dialog:not(.hidden)')
const box = await page.locator('.print-card').boundingBox()
ok('phone: the dialog fits the screen', box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box))
await page.screenshot({ path: `${SHOTS}/phone-dialog.png` })
await page.click('#print-cancel')

const allText = await page.evaluate(() => document.body.innerText)
ok('no em dashes', !/—/.test(allText))
ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
