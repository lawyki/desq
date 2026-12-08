// "Grade answered" in the set view: grades every task in a practice set whose answer is new or changed since its
// last grading, three at a time, each exactly like the Grade button. Skips empty answers and answers already
// graded as they are; scored tasks get their official score; the button is hidden in an exam set.
// APP, NAME, SIGNED_OUT=1 (IndexedDB notebook), CHROME (a browser to use instead of Playwright's own).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-gset-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
let fails = 0
const ok = (n, c, x = '') => {
  if (!c) fails++
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const math = (l) => `<img src="/math.svg?latex=${encodeURIComponent(l)}" alt="${l}">`
const now = new Date().toISOString()
const tag = Math.random().toString(16).slice(2, 6)
const answer = [math('x^2-5x+6=0'), math('(x-2)(x-3)=0'), math('x=2 \\lor x=3')].join('<br>')
const T = (id, title, extra = {}) => ({
  id, title, subject: 'Mathematics (long)', source: 'test', maxPoints: 12, guidelines: '', createdAt: now, updatedAt: now, gradings: [], lastCheck: null,
  promptHtml: `Solve ${math('x^2-5x+6=0')}.`, promptHtmlFi: '', answerHtml: answer, answerText: '', ...extra,
})
const old = { id: 'g0ld', at: '2026-12-01T10:00:00.000Z', model: 'mock', answerSnapshot: answer, result: { points: 9, max_points: 12, verdict: 'old' }, lang: 'en' }
const D1 = T(`2026-12-08-gd1${tag}`, 'Set grade drill 1')
const D2 = T(`2026-12-08-gd2${tag}`, 'Set grade drill 2', { answerHtml: [math('2x+1=5'), math('2x=4'), math('x=2')].join('<br>') })
const SC = T(`2026-12-08-gsc${tag}`, 'Set grade scored', { gradingMode: 'scored' })
const EMPTY = T(`2026-12-08-gem${tag}`, 'Set grade empty', { answerHtml: '' })
const SAME = T(`2026-12-08-gsa${tag}`, 'Set grade already graded', { gradings: [old] })
const CHANGED = T(`2026-12-08-gch${tag}`, 'Set grade changed since', { gradings: [{ ...old, answerSnapshot: math('x=1') }] })
const PARTS = T(`2026-12-08-gpa${tag}`, 'Set grade parts', {
  answerHtml: '',
  parts: [
    { id: 'pa', label: 'a', maxPoints: 6, promptHtml: 'Part a.', promptHtmlFi: '', answerHtml: [math('x+1=2'), math('x=1')].join('<br>') },
    { id: 'pb', label: 'b', maxPoints: 6, promptHtml: 'Part b.', promptHtmlFi: '', answerHtml: '' },
  ],
})
const ALL = [D1, D2, SC, EMPTY, SAME, CHANGED, PARTS]
const SET = { id: `2026-12-08-gset${tag}`, title: `Grade set ${tag}`, subject: 'Mathematics (long)', course: 'MAA02', mode: 'practice', taskIds: ALL.map((t) => t.id) }
const EXAM = { id: `2026-12-08-gexm${tag}`, title: `Exam set ${tag}`, subject: 'Mathematics (long)', mode: 'exam', timeLimitMin: 60, taskIds: [] }
for (const t of ALL) t.setId = SET.id

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {})
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const dialogs = []
page.on('dialog', (d) => {
  dialogs.push(d.message())
  d.accept()
})
if (!SIGNED_OUT) {
  const r = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks: ALL, sets: [SET, EXAM] }) })
  ok('setup: import', r.ok, String(r.status))
}
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
if (SIGNED_OUT) {
  await page.evaluate(
    async ([tasks, sets]) => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('desq', 3)
        r.onsuccess = () => res(r.result)
        r.onerror = () => rej(r.error)
      })
      await new Promise((res) => {
        const tx = db.transaction(['tasks', 'sets'], 'readwrite')
        for (const t of tasks) tx.objectStore('tasks').put(t)
        for (const s of sets) tx.objectStore('sets').put({ createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), description: '', timeLimitMin: null, exam: null, ...s })
        tx.oncomplete = res
      })
      db.close()
    },
    [ALL, [SET, EXAM]],
  )
  await page.reload({ waitUntil: 'networkidle' })
}

// count gradings in flight, holding each back a little so parallelism shows
let inFlight = 0
let maxInFlight = 0
let graded = []
await page.route(/\/grade(\?|$)/, async (route) => {
  inFlight++
  maxInFlight = Math.max(maxInFlight, inFlight)
  graded.push(route.request().url())
  await sleep(1500)
  await route.continue()
  inFlight--
})

const head = (title) => page.locator('#task-list li.set-head', { hasText: title })
await head(SET.title).waitFor()
await head(SET.title).click()
await page.waitForSelector('#set-view:not(.hidden)')
ok('the set view has a "Grade answered" button', await page.locator('#grade-set').isVisible())
await page.click('#grade-set')
await page.waitForFunction(() => /Grading \d+\/\d+…/.test(document.querySelector('#grade-set').textContent))
ok('the confirm counts 5 tasks and names the scored one', /Grade 5 tasks/.test(dialogs[0] || '') && /1 scored task/.test(dialogs[0] || ''), dialogs[0])
ok('while grading the button shows progress and is disabled', await page.locator('#grade-set').isDisabled(), await page.locator('#grade-set').textContent())
await page.screenshot({ path: SHOTS + '/grading.png' })
await page.waitForFunction(() => document.querySelector('#grade-set').textContent === 'Grade answered', null, { timeout: 120000 })
await sleep(500)
ok('three gradings ran at the same time', maxInFlight === 3, `max ${maxInFlight}`)
ok('exactly the 5 tasks with a new or changed answer were graded', graded.length === 5, String(graded.length))
const toast = (await page.locator('#toast').textContent()).trim()
ok('a toast sums it up', /^Graded 5 tasks: \d+\/60/.test(toast), toast)

const stored = async (id) =>
  SIGNED_OUT
    ? page.evaluate(async (id) => {
        const db = await new Promise((res) => (indexedDB.open('desq', 3).onsuccess = (e) => res(e.target.result)))
        const t = await new Promise((res) => (db.transaction('tasks').objectStore('tasks').get(id).onsuccess = (e) => res(e.target.result)))
        db.close()
        return t
      }, id)
    : (await fetch(`${APP}/api/tasks/${id}`)).json()
const n = async (t) => ((await stored(t.id)).gradings || []).length
ok('drill tasks got one grading each', (await n(D1)) === 1 && (await n(D2)) === 1)
const sc = await stored(SC.id)
ok('the scored task got its official score', sc.officialGrade && sc.gradings.length === 1 && sc.gradings[0].official === true)
ok('the empty task was left alone', (await n(EMPTY)) === 0)
ok('the task already graded for its answer was left alone', (await n(SAME)) === 1)
ok('the task changed since its grading was graded again', (await n(CHANGED)) === 2)
ok('the task in parts was graded', (await n(PARTS)) === 1)
const rows = await page.locator('#set-rows tr').allInnerTexts()
ok('the set table shows the new scores', rows.filter((r) => /\t\d+\t/.test(r)).length >= 5, String(rows.length))

// a second press finds nothing new
graded = []
dialogs.length = 0
await page.click('#grade-set')
await sleep(800)
ok('a second press grades nothing and says so', graded.length === 0 && dialogs.length === 0 && /Nothing new to grade/.test(await page.locator('#toast').textContent()))

// an exam set has no such button (it is graded when the exam is submitted)
await head(EXAM.title).click()
await page.waitForSelector('#set-view:not(.hidden)')
await page.waitForFunction((t) => document.querySelector('#set-title').value === t, EXAM.title)
ok('an exam set hides the button', !(await page.locator('#grade-set').isVisible()))

ok('no page errors', errors.length === 0, errors.join(' | '))
await page.screenshot({ path: SHOTS + '/done.png' })
await browser.close()
console.log(fails ? `${fails} FAILED` : 'ALL PASS')
process.exit(fails ? 1 : 0)
