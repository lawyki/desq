// B4: the Review queue, "Try again" (a fresh drill copy, copyOf), "Duplicate", earlier attempts in History.
// APP (default the local Worker), NAME, SIGNED_OUT=1 for the visitor's own notebook (seeded into IndexedDB).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-b4-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString()
const g = (points, max, at, extra = {}) => ({ id: 'g' + Math.random().toString(16).slice(2, 6), at, model: 'mock', result: { points, max_points: max, verdict: 'ok', criteria: [] }, ...extra })
const T = (id, extra) => ({ id, subject: 'Mathematics (long)', source: '', maxPoints: 12, promptHtml: '', promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', createdAt: ago(40), updatedAt: ago(3), gradings: [], lastCheck: null, ...extra })
const official = g(4, 12, ago(3), { official: true })
const tasks = [
  T('2026-12-07-rv0001', { title: 'Low scored cubic', gradingMode: 'scored', promptHtml: 'Find the extreme values of the cubic.', promptHtmlFi: 'Etsi kuutiofunktion ääriarvot.', guidelines: '2 p: derivative', answerHtml: 'My first answer', answerText: 'My first answer', gradings: [official], officialGrade: { points: 4, max_points: 12, at: official.at, answerHtml: 'My first answer', answerText: 'My first answer', gradingId: official.id }, setId: '2026-12-07-rs0001' }),
  T('2026-12-07-rv0002', { title: 'Old good one', answerHtml: 'fine', gradings: [g(11, 12, ago(20))] }),
  T('2026-12-07-rv0003', { title: 'Fresh good one', answerHtml: 'great', gradings: [g(12, 12, ago(1))] }),
  T('2026-12-07-rv0004', { title: 'Mid physics', subject: 'Physics', maxPoints: 6, answerHtml: 'half', gradings: [g(3, 6, ago(1))] }),
  T('2026-12-07-rv0005', { title: 'Never graded' }),
]
const sets = [{ id: '2026-12-07-rs0001', title: 'MAA06 session', subject: 'Mathematics (long)', course: 'MAA06', mode: 'practice', taskIds: ['2026-12-07-rv0001'], createdAt: ago(40), updatedAt: ago(40), exam: null }]
if (!SIGNED_OUT) {
  const res = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks, sets }) })
  ok('setup: import', res.ok)
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
const errors = []
const dialogs = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => {
  dialogs.push(d.message())
  d.accept()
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
  await page.waitForSelector('#task-list li[data-id="2026-12-07-rv0001"]')
}
const rowTitles = () => page.locator('#review-list .rv-title').allTextContents()

// 1. the queue
// each space keeps its own queue: Mathematics has two to review (the physics task is in Physics)
ok('sidebar: Review shows 2 in Mathematics', (await page.locator('#review-count').textContent()) === '2 to practise', await page.locator('#review-count').textContent())
await page.click('#review-link')
await page.waitForSelector('#review-view:not(.hidden) .review-row')
let titles = await rowTitles()
ok('Review lists the tasks under 75% and the old one, lowest score first', titles.join(' | ') === 'Low scored cubic | Old good one', titles.join(' | '))
await page.click('#spaces button[data-space="physics"]')
await page.waitForTimeout(300)
ok('Physics has its own queue', (await page.locator('.review-row .rv-title').allTextContents()).join(' | ') === 'Mid physics')
await page.click('#spaces button[data-space="math"]')
await page.waitForTimeout(300)
const text = await page.locator('#review-list').textContent()
ok('each row says why: "under 75%", "graded 20 days ago"', /33%/.test(text) && /under 75%/.test(text) && /graded 20 days ago/.test(text))
ok('scored tasks count with their official score (4/12)', /4\/12/.test(await page.locator('.review-row').first().textContent()))
ok('the review page has its own address (#review)', (await page.evaluate(() => location.hash)) === '#review')
await page.screenshot({ path: `${SHOTS}/review.png` })

// 2. Try again
await page.locator('.review-row', { hasText: 'Low scored cubic' }).locator('button[data-try]').click()
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Low scored cubic · try 2', null, { timeout: 10000 })
ok('"Try again" opens a copy named "… · try 2"', true)
const copyId = await page.evaluate(() => location.hash.slice(1))
ok('... with the statement (EN and FI) and an empty answer', (await page.locator('#prompt-host').textContent()).includes('Find the extreme values') && (await page.locator('#prompt-fi-host').textContent()).includes('ääriarvot') && !(await page.locator('#answer-host').textContent()).includes('My first answer'))
ok('... the guidelines closed (they usually hold the answer)', !(await page.locator('#guidelines-block').getAttribute('open')) && (await page.locator('#guidelines').inputValue()) === '2 p: derivative')
ok('... a drill copy: the mode is fixed and says why', (await page.locator('#grading-mode').inputValue()) === 'drill' && (await page.locator('#grading-mode').isDisabled()) && /never gets an official score/.test(await page.locator('#grading-mode').getAttribute('title')))
ok('... outside any set', (await page.locator('#task-set').inputValue()) === '')
ok('... and the toast points at History', /earlier attempts are under History/.test(await page.locator('#toast').textContent()))
await page.click('.tabs button[data-tab="history"]')
const hist = await page.locator('#tab-history').textContent()
ok('History of the copy: "Earlier attempts" with the original and its score', /Earlier attempts/.test(hist) && /Low scored cubic/.test(hist) && /4\/12/.test(hist), hist.replace(/\s+/g, ' ').slice(0, 200))
if (!SIGNED_OUT) {
  const r = await (await fetch(APP + `/api/tasks/${copyId}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ gradingMode: 'scored' }) })).json()
  ok('api: a copy refuses to become scored', r.gradingMode === 'drill' && /never gets an official score/.test(r.refused || ''), JSON.stringify(r))
  const c = await (await fetch(APP + `/api/tasks/${copyId}`)).json()
  ok('api: the copy is linked (copyOf) and has no gradings', c.copyOf === '2026-12-07-rv0001' && !c.gradings.length && !c.officialGrade)
}

// 3. the retry has started: "Continue"
await page.click('#review-link')
await page.waitForSelector('#review-view:not(.hidden) .review-row')
const first = page.locator('.review-row', { hasText: 'Low scored cubic' })
ok('Review: a started retry shows "Continue"', (await first.locator('button[data-open]').textContent()) === 'Continue')
await first.locator('button[data-open]').click()
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Low scored cubic · try 2')
ok('"Continue" opens the copy', true)

// 4. grade the copy (the mock gives 9/12 = 75%): the family leaves the queue
await page.locator('#answer-host [contenteditable="true"]').first().click()
await page.keyboard.type('A better answer with a sign table.')
await page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
await page.click('#grade-btn')
await page.waitForFunction(() => /\d+\s*\/\s*12/.test(document.querySelector('#tab-grade').textContent) && !document.querySelector('#grade-btn').disabled, null, { timeout: 60000 })
ok('a copy grades without the "Scored task" confirmation', !dialogs.some((d) => /Scored task/.test(d)))
await page.waitForFunction(() => document.querySelector('#review-count').textContent === '1 to practise', null, { timeout: 10000 }).catch(() => {})
ok('graded at 75%: the task leaves the queue, Review shows 1', (await page.locator('#review-count').textContent()) === '1 to practise', await page.locator('#review-count').textContent())
ok('the original keeps its official score', (await page.locator(`#task-list li[data-id="2026-12-07-rv0001"]`).textContent()).includes('4'))

// 5. Duplicate: a scored task gives a linked drill copy with its answer
await page.locator('#task-list li[data-id="2026-12-07-rv0001"]').click()
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Low scored cubic')
await page.click('#duplicate-task')
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Low scored cubic (copy)', null, { timeout: 10000 })
ok('Duplicate of a scored task: "(copy)" with the answer', (await page.locator('#answer-host').textContent()).includes('My first answer'))
ok('... a drill copy, and the toast says so', (await page.locator('#grading-mode').isDisabled()) && /drill copy/.test(await page.locator('#toast').textContent()))
const dupId = await page.evaluate(() => location.hash.slice(1))
await page.click('#toast-undo')
await page.waitForFunction((id) => !document.querySelector(`#task-list li[data-id="${id}"]`), dupId, { timeout: 10000 })
ok('Undo moves the duplicate to the trash', true)
await page.locator('#task-list li[data-id="2026-12-07-rv0003"]').click()
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Fresh good one')
await page.click('#duplicate-task')
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Fresh good one (copy)', null, { timeout: 10000 })
ok('Duplicate of a drill task: an ordinary task (the mode can still change)', !(await page.locator('#grading-mode').isDisabled()) && /^Duplicated\.$/.test((await page.locator('#toast span').textContent()).trim()))

// 6. palette
await page.keyboard.press('Control+k')
await page.keyboard.type('review')
ok('palette: "Review: tasks to practise again"', (await page.locator('.palette-item .palette-label').first().textContent()) === 'Review: tasks to practise again')
await page.keyboard.press('Escape')
await page.keyboard.press('Control+k')
await page.keyboard.type('try again')
ok('palette: "Try again with an empty answer" for the open task', (await page.locator('.palette-item .palette-label').first().textContent()) === 'Try again with an empty answer')
await page.keyboard.press('Escape')

// 7. phone
await page.setViewportSize({ width: 390, height: 844 })
await page.goto(APP + '/#review', { waitUntil: 'networkidle' })
await page.waitForSelector('#review-view:not(.hidden) .review-row')
const w = await page.evaluate(() => document.documentElement.scrollWidth)
ok('phone: the review page fits the screen', w <= 390, String(w))
await page.screenshot({ path: `${SHOTS}/phone.png` })
await page.locator('.review-row').first().locator('button').click()
await page.waitForFunction(() => !document.querySelector('#editor-view').classList.contains('hidden'), null, { timeout: 10000 })
ok('phone: Try again opens the copy with the sidebar closed', await page.evaluate(() => document.body.classList.contains('sidebar-collapsed')))

const allText = await page.evaluate(() => document.body.innerText)
ok('no em dashes on the page', !/—/.test(allText))
ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
