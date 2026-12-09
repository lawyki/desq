// B5: the progress page: cards (done, average, scored, drill, purple), the trend, issues (grouped by topic with one
// cached Claude call when signed in; by kind for visitors), per course and set.
// APP (default the local Worker), NAME, SIGNED_OUT=1, MOCK=worker|local|none (who answers the topic call).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const MOCK = process.env.MOCK || (SIGNED_OUT ? 'none' : 'worker')
const SHOTS = `${OUT}/shots-b5-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString()
const issue = (type, severity, explanation) => ({ step: 'x', type, severity, explanation, fix: 'y' })
const g = (points, max, at, issues = [], extra = {}) => ({ id: 'g' + Math.random().toString(16).slice(2, 7), at, model: 'mock', result: { points, max_points: max, verdict: 'ok', criteria: [], issues }, ...extra })
const T = (id, extra) => ({ id, subject: 'Mathematics (long)', source: '', maxPoints: 12, promptHtml: '', promptHtmlFi: '', guidelines: '', answerHtml: 'a', answerText: 'a', createdAt: ago(30), updatedAt: ago(1), gradings: [], lastCheck: null, ...extra })
const off = g(3, 12, ago(4), [issue('calculation', 'minor', 'Arithmetic slip.')], { official: true })
const tasks = [
  T('2026-12-07-pg000a', { title: 'Drill A', setId: '2026-12-07-ps0001', gradings: [g(6, 12, ago(6)), g(9, 12, ago(5), [issue('justification', 'major', 'The extreme values are not justified with a sign table.')])] }),
  T('2026-12-07-pg000b', { title: 'Scored B', setId: '2026-12-07-ps0001', gradingMode: 'scored', gradings: [off, g(12, 12, ago(3))], officialGrade: { points: 3, max_points: 12, at: off.at, answerHtml: 'a', answerText: 'a', gradingId: off.id } }),
  T('2026-12-07-pg000c', { title: 'Purple C', setId: '2026-12-07-ps0002', gradings: [g(12, 12, ago(2))] }),
  T('2026-12-07-pg000d', { title: 'Exam D', setId: '2026-12-07-ps0003', gradings: [g(1, 12, ago(1))] }),
  T('2026-12-07-pg000e', { title: 'Loose E', answerHtml: '', answerText: '' }),
  T('2026-12-07-pg000f', { title: 'Loose F', subject: 'Physics', maxPoints: 6, gradings: [g(4, 6, ago(1), [issue('units', 'minor', 'The unit of the final answer is missing.')])] }),
]
const sets = [
  { id: '2026-12-07-ps0001', title: 'MAA06 session', subject: 'Mathematics (long)', course: 'MAA06', mode: 'practice', taskIds: ['2026-12-07-pg000a', '2026-12-07-pg000b'], createdAt: ago(30), updatedAt: ago(30), exam: null },
  { id: '2026-12-07-ps0002', title: 'Uni analysis', subject: 'Mathematics (long)', course: 'MAT-1', tier: 'purple', mode: 'practice', taskIds: ['2026-12-07-pg000c'], createdAt: ago(30), updatedAt: ago(30), exam: null },
  { id: '2026-12-07-ps0003', title: 'Mock exam', subject: 'Mathematics (long)', course: 'MAA06', mode: 'exam', timeLimitMin: 60, taskIds: ['2026-12-07-pg000d'], createdAt: ago(30), updatedAt: ago(30), exam: { startedAt: new Date().toISOString(), minutes: 60 } },
]
if (!SIGNED_OUT) {
  const res = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks, sets }) })
  ok('setup: import', res.ok)
  const docs = await (await fetch(APP + '/api/progress-data')).json()
  const a = docs.find((d) => d.id === '2026-12-07-pg000a')
  ok('api: progress data per task (gradings with points and issues, no answers)', a && a.gradings.length === 2 && a.gradings[1].issues[0].type === 'justification' && !('answerHtml' in a))
}
const topicCalls = async () => (MOCK === 'worker' ? (await (await fetch('http://127.0.0.1:5591/calls')).json()).topics : null)
const calls0 = await topicCalls()

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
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
  await page.waitForSelector('#task-list li[data-id="2026-12-07-pg000a"]')
}

await page.click('#progress-link')
await page.waitForSelector('#progress-view:not(.hidden) .stats')
// the detailed cards, the trend and every set are behind "More" since the redesign
await page.evaluate(() => document.querySelector('#progress-view .pg-more')?.setAttribute('open', ''))
await page.waitForSelector('#progress-view:not(.hidden) .pg-card')
ok('the Progress link opens the page (#progress)', (await page.evaluate(() => location.hash)) === '#progress')
const cards = Object.fromEntries(await page.locator('.pg-card').evaluateAll((els) => els.map((e) => [e.querySelector('.pg-label').textContent, e.textContent.replace(/\s+/g, ' ').trim()])))
// Progress follows the space: Mathematics here (the physics task counts in Physics)
ok('Tasks done 3/5 (the exam not submitted yet does not count)', /3\/5/.test(cards['Tasks done']), cards['Tasks done'])
ok('Average 50% (official 25% for the scored task, 75% latest for the drill)', /50%/.test(cards['Average']), cards['Average'])
ok('Scored average 25%, from 1 official score', /25%/.test(cards['Scored average']) && /1 official score/.test(cards['Scored average']), cards['Scored average'])
ok('Drill average 75%', /75%/.test(cards['Drill average']), cards['Drill average'])
ok('Purple counted apart: 100%, 1/1 done', /100%/.test(cards['Purple'] || '') && /1\/1 done/.test(cards['Purple'] || ''), cards['Purple'])
ok('trend: one bar per visible grading (5), described for screen readers', (await page.locator('.trend rect').count()) === 5 && /Trend of the last 5 gradings/.test(await page.locator('.trend svg').getAttribute('aria-label')))
const courses = await page.locator('.pg-course .pg-head .pg-name').allTextContents()
ok('by course: MAA06, MAT-1, Not in a set', courses.join(' | ') === 'MAA06 | MAT-1 | Not in a set', courses.join(' | '))
ok('the exam not submitted yet: "scores hidden"', /exam not submitted: scores hidden/.test(await page.locator('.pg-sets li', { hasText: 'Mock exam' }).textContent()))
ok('the purple set row is purple', (await page.locator('.pg-sets li.purple', { hasText: 'Uni analysis' }).count()) === 1)

// issues
if (MOCK === 'none') {
  const iss = await page.locator('#pg-issues').textContent()
  ok('visitor: issues grouped by kind (Justification; the physics Units issue is in Physics)', /Justification/.test(iss) && !/Units/.test(iss) && /kind of mistake/.test(iss), iss.slice(0, 160))
} else {
  await page.waitForFunction(() => /grouped by topic by Claude/.test(document.querySelector('#pg-issues').textContent), null, { timeout: 15000 }).catch(() => {})
  const iss = await page.locator('#pg-issues').textContent()
  const want = MOCK === 'local' ? /Mock topic: justification/ : /Topic: justification/
  ok('signed in: the comments grouped by topic (one Claude call)', want.test(iss) && /units/.test(iss) && /grouped by topic by Claude/.test(iss), iss.replace(/\s+/g, ' ').slice(0, 200))
  ok('... only the latest grading of each task counts (the old slip of Scored B is gone)', !/calculation/.test(iss))
  if (MOCK === 'worker') ok('... one call made', (await topicCalls()) - calls0 === 1, String((await topicCalls()) - calls0))
  await page.evaluate(() => (location.hash = ''))
  await sleep(300)
  await page.click('#progress-link')
  await page.waitForFunction(() => /grouped by topic by Claude/.test(document.querySelector('#pg-issues')?.textContent || ''), null, { timeout: 15000 })
  if (MOCK === 'worker') ok('opened again: from the cache, no new call', (await topicCalls()) - calls0 === 1)
  // Finnish
  await page.evaluate(() => localStorage.setItem('desq-lang', 'fi'))
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForFunction(() => /grouped by topic by Claude/.test(document.querySelector('#pg-issues')?.textContent || ''), null, { timeout: 15000 }).catch(() => {})
  const fi = await page.locator('#pg-issues').textContent()
  ok('with FI on, the topics come in Finnish', MOCK === 'local' ? /Testiaihe/.test(fi) : /Aihe: /.test(fi), fi.replace(/\s+/g, ' ').slice(0, 120))
  await page.evaluate(() => localStorage.setItem('desq-lang', 'en'))
}
await page.screenshot({ path: `${SHOTS}/progress.png`, fullPage: true })

// links
await page.locator('#pg-issues a', { hasText: 'Drill A' }).first().click()
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Drill A' && !document.querySelector('#editor-view').classList.contains('hidden'))
ok('a task named under an issue opens', true)
await page.click('#progress-link')
await page.waitForSelector('#progress-view:not(.hidden) .stats')
await page.evaluate(() => document.querySelector('#progress-view .pg-more')?.setAttribute('open', ''))
await page.waitForSelector('#progress-view:not(.hidden) .pg-sets')
await page.locator('.pg-sets a', { hasText: 'MAA06 session' }).click()
await page.waitForSelector('#set-view:not(.hidden)')
ok('a set opens from its row', (await page.locator('#set-title').inputValue()) === 'MAA06 session')

// palette
await page.keyboard.press('Control+k')
await page.keyboard.type('progress')
await page.keyboard.press('Enter')
await page.waitForSelector('#progress-view:not(.hidden) .stats')
// the detailed cards, the trend and every set are behind "More" since the redesign
await page.evaluate(() => document.querySelector('#progress-view .pg-more')?.setAttribute('open', ''))
await page.waitForSelector('#progress-view:not(.hidden) .pg-card')
ok('palette: "Progress"', true)

// phone
await page.setViewportSize({ width: 390, height: 844 })
await page.goto(APP + '/#progress', { waitUntil: 'networkidle' })
await page.waitForSelector('#progress-view:not(.hidden) .stats')
// the detailed cards, the trend and every set are behind "More" since the redesign
await page.evaluate(() => document.querySelector('#progress-view .pg-more')?.setAttribute('open', ''))
await page.waitForSelector('#progress-view:not(.hidden) .pg-card')
const w = await page.evaluate(() => document.documentElement.scrollWidth)
ok('phone: the progress page fits the screen', w <= 390, String(w))
await page.screenshot({ path: `${SHOTS}/phone.png`, fullPage: true })

const allText = await page.evaluate(() => document.body.innerText)
ok('no em dashes on the page', !/—/.test(allText))
ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
