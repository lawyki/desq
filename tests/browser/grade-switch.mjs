// runGrade and step checks keep their own task: switching tasks while a grading runs, several gradings at once,
// the "Grading…" sidebar rows, the "Grading ready" toast that opens the task. Gradings and checks are held back
// in the browser (page.route) so there is time to switch. APP, NAME, SIGNED_OUT=1 (IndexedDB notebook).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const WAIT = Number(process.env.WAIT || 30000)
const SHOTS = `${OUT}/shots-gs-${NAME}`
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
const T = (id, title, extra = {}) => ({
  id, title, subject: 'Mathematics (long)', source: 'test', maxPoints: 12, guidelines: '', createdAt: now, updatedAt: now, gradings: [], lastCheck: null,
  promptHtml: `Solve ${math('x^2-5x+6=0')}.`, promptHtmlFi: '', answerHtml: [math('x^2-5x+6=0'), math('(x-2)(x-3)=0'), math('x=2 \\lor x=3')].join('<br>'), answerText: '', ...extra,
})
const A = T(`2026-12-07-gsa${tag}`, 'Grade switch A')
const B = T(`2026-12-07-gsb${tag}`, 'Grade switch B', { answerHtml: [math('2x+1=5'), math('2x=4'), math('x=3')].join('<br>') })
const C = T(`2026-12-07-gsc${tag}`, 'Grade switch C', {
  answerHtml: '',
  parts: [
    { id: 'pa', label: 'a', maxPoints: 6, promptHtml: 'Part a.', promptHtmlFi: '', answerHtml: [math('x+1=2'), math('x=1')].join('<br>') },
    { id: 'pb', label: 'b', maxPoints: 6, promptHtml: 'Part b.', promptHtmlFi: '', answerHtml: [math('3x=6'), math('x=2')].join('<br>') },
  ],
})

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
if (!SIGNED_OUT) {
  const r = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks: [A, B, C] }) })
  ok('setup: import', r.ok, String(r.status))
}
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
const idb = (fn, arg) =>
  page.evaluate(
    async ([src, arg]) => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('desq', 3)
        r.onsuccess = () => res(r.result)
        r.onerror = () => rej(r.error)
      })
      const out = await new Function('db', 'arg', `return (${src})(db, arg)`)(db, arg)
      db.close()
      return out
    },
    [fn.toString(), arg],
  )
if (SIGNED_OUT) {
  await idb(
    (db, tasks) =>
      new Promise((res) => {
        const tx = db.transaction('tasks', 'readwrite')
        for (const t of tasks) tx.objectStore('tasks').put(t)
        tx.oncomplete = res
      }),
    [A, B, C],
  )
  await page.reload({ waitUntil: 'networkidle' })
}
const stored = async (id) =>
  SIGNED_OUT
    ? idb((db, id) => new Promise((res) => (db.transaction('tasks').objectStore('tasks').get(id).onsuccess = (e) => res(e.target.result))), id)
    : (await fetch(`${APP}/api/tasks/${id}`)).json()

// hold gradings and checks back so there is time to switch tasks
let gradeDelay = 4000
let gradeStagger = 3000 // each further grading is held this much longer, so A always comes back before B
let gradeSeq = 0
let checkDelay = 0
await page.route(/\/grade(\?|$)/, async (route) => {
  await sleep(gradeDelay + gradeStagger * gradeSeq++)
  await route.continue()
})
await page.route(/\/check(\?|$)/, async (route) => {
  if (checkDelay) await sleep(checkDelay)
  await route.continue()
})

const row = (t) => page.locator(`#task-list li[data-id="${t.id}"]`)
const score = async (t) => (await row(t).locator('.t-score').textContent()).trim()
const open = async (t) => {
  await row(t).click()
  await page.waitForFunction((x) => document.querySelector('#title')?.value === x, t.title)
}
const gradeText = () => page.locator('#tab-grade').textContent()
const toastText = async () => ((await page.locator('#toast:not(.hidden)').count()) ? (await page.locator('#toast').textContent()).trim() : '')

// 1. grade A, switch to B while it runs
await page.waitForSelector(`#task-list li[data-id="${A.id}"]`)
await open(A)
await page.click('#grade-btn')
await page.waitForFunction(() => document.querySelector('#grade-btn').textContent === 'Grading…')
ok('A: the button says Grading… and is disabled', await page.locator('#grade-btn').isDisabled())
ok('A: its sidebar row says Grading…', (await score(A)) === 'Grading…', await score(A))
await open(B)
ok('B opened while A grades: its Grade button is free', (await page.locator('#grade-btn').textContent()) === 'Grade answer' && !(await page.locator('#grade-btn').isDisabled()))
ok('B: no busy text from A in its Grade tab', !/grading the whole answer/.test(await gradeText()))
ok('A row still Grading…, B row not', (await score(A)) === 'Grading…' && (await score(B)) !== 'Grading…', `${await score(A)} | ${await score(B)}`)
// 2. a second grading at once
await page.click('#grade-btn')
await page.waitForFunction(() => document.querySelector('#grade-btn').textContent === 'Grading…')
ok('two gradings at once: both rows say Grading…', (await score(A)) === 'Grading…' && (await score(B)) === 'Grading…')
await page.screenshot({ path: `${SHOTS}/two-gradings.png` })
// 3. go to C (parts) while both run; A comes back first
await open(C)
await page.waitForFunction((id) => !/Grading/.test(document.querySelector(`#task-list li[data-id="${id}"] .t-score`).textContent), A.id, { timeout: WAIT })
const tA = await toastText()
ok('A done while C is open: toast "Grading ready: Grade switch A n/12"', /^Grading ready: Grade switch A \d+\/12/.test(tA), tA)
ok('A row has its score', /^\d+\/12$/.test(await score(A)), await score(A))
ok('C (open) shows nothing from A: no grading, no history', (await page.locator('#title').inputValue()) === C.title && !/\d+\s*\/\s*12/.test(await gradeText()) && (await page.locator('#tab-history .hist').count()) === 0)
ok('C row has no score', !/\/12|Grading/.test(await score(C)), await score(C))
await page.screenshot({ path: `${SHOTS}/toast-a.png` })
await page.waitForFunction((id) => !/Grading/.test(document.querySelector(`#task-list li[data-id="${id}"] .t-score`).textContent), B.id, { timeout: WAIT })
const tB = await toastText()
ok('B done: toast for B', /^Grading ready: Grade switch B \d+\/12/.test(tB), tB)
// 4. the toast opens B, with its grading
await page.click('#toast .toast-open')
await page.waitForFunction((x) => document.querySelector('#title')?.value === x, B.title)
ok('the toast opened B with its grading shown', /\d+\s*\/\s*12/.test(await gradeText()) && !(await page.locator('#tab-grade').isHidden()) && (await page.locator('#tab-history .hist').count()) === 1)
await open(A)
ok('A shows its own grading', /\d+\s*\/\s*12/.test(await gradeText()) && (await page.locator('#tab-history .hist').count()) === 1)
const [sA, sB, sC] = [await stored(A.id), await stored(B.id), await stored(C.id)]
ok('stored: A 1 grading, B 1, C 0', sA.gradings?.length === 1 && sB.gradings?.length === 1 && !(sC.gradings || []).length, [sA, sB, sC].map((t) => t.gradings?.length || 0).join(','))

// 5. grade C (parts), leave, come back before it finishes: busy, then rendered there, no toast
gradeDelay = 5000
gradeStagger = 0
await open(C)
await page.click('#grade-btn')
await page.waitForFunction(() => document.querySelector('#grade-btn').textContent === 'Grading…')
await open(A)
await open(C)
ok('back on C while it grades: busy text and Grading… button', /grading the whole answer/.test(await gradeText()) && (await page.locator('#grade-btn').textContent()) === 'Grading…')
await page.evaluate(() => document.querySelector('#toast').classList.add('hidden'))
await page.waitForFunction(() => document.querySelector('#grade-btn').textContent === 'Grade answer', null, { timeout: WAIT })
await sleep(200)
ok('C result shown on C, no toast', /\d+\s*\/\s*12/.test(await gradeText()) && (await page.locator('#tab-history .hist').count()) === 1 && !(await toastText()), await toastText())
ok('C row score', /^\d+\/12$/.test(await score(C)), await score(C))
const partChecks = (await stored(C.id)).parts.map((p) => Boolean(p.lastCheck?.results?.length))
ok('C: the step check before the grading went to both parts of C', partChecks.every(Boolean), partChecks.join(','))

// 6. a step check started on B, B left before it returns: the result stays on B
gradeDelay = 0
checkDelay = 3000
await open(B)
await page.click('#check-btn')
await page.waitForFunction(() => document.querySelector('#check-btn').textContent === 'Checking…')
await open(A)
ok('A opened while B checks: Check steps is free on A', (await page.locator('#check-btn').textContent()) === 'Check steps' && !(await page.locator('#check-btn').isDisabled()))
const aSteps = await page.locator('#tab-steps').innerHTML()
await page.waitForFunction((id) => true, B.id)
await sleep(3800)
ok("A's step results unchanged by B's check", (await page.locator('#tab-steps').innerHTML()) === aSteps)
const bCheck = (await stored(B.id)).lastCheck
ok('B: the check is stored on B and shows the wrong step (2x = 4 to x = 3)', bCheck?.results?.some((r) => r.status === 'error'), JSON.stringify(bCheck?.results?.map((r) => r.status)))
ok('B row shows 1 ✗', /1 ✗/.test(await score(B)) || /\/12/.test(await score(B)), await score(B))
await open(B)
ok('B shows its check', (await page.locator('#tab-steps .step.error, #tab-steps .error').count()) > 0)
await page.screenshot({ path: `${SHOTS}/end.png` })
ok('no page errors', !errors.length, errors.join(' | '))
await browser.close()
console.log(fails ? `${fails} failed` : 'all passed')
process.exit(fails ? 1 : 0)
