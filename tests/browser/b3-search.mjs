// B3: search across content (statements EN/FI, answers, guidelines), highlights and filters.
// APP (default the local Worker), NAME, SIGNED_OUT=1 for the visitor's own notebook (seeded into IndexedDB).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-b3-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const math = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex}">`
const now = new Date().toISOString()
const grading = (points, max) => [{ id: 'g' + points, at: now, result: { points, max_points: max } }]
const T = (id, extra) => ({ id, subject: 'Mathematics (long)', source: '', maxPoints: 12, promptHtml: '', promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', createdAt: now, updatedAt: now, gradings: [], lastCheck: null, ...extra })
const tasks = [
  T('2026-12-07-se0001', { title: 'Extreme values of a cubic', promptHtml: `Find the extreme values of ${math('f(x)=x^3-3x')}.`, promptHtmlFi: 'Etsi funktion ääriarvot.', answerHtml: `The derivative is ${math("f'(x)=3x^2-3")}<br>zeros at x = 1 and x = -1`, guidelines: '2 p: sign table and justification', setId: '2026-12-07-ss0001', gradings: grading(10, 12) }),
  T('2026-12-07-se0002', { title: 'Projectile range', subject: 'Physics', maxPoints: 6, promptHtml: 'A ball is thrown at an angle.', answerHtml: 'The range is v^2 sin 2a / g', gradings: grading(3, 6) }),
  T('2026-12-07-se0003', { title: 'Chain rule drill', promptHtml: 'Differentiate sin(x^2).', answerHtml: 'Take the derivative of the inner function first.', setId: '2026-12-07-ss0002' }),
  T('2026-12-07-se0004', { title: 'Empty task', promptHtml: 'Nothing written yet.' }),
]
const sets = [
  { id: '2026-12-07-ss0001', title: 'MAA06 session', subject: 'Mathematics (long)', course: 'MAA06', mode: 'practice', taskIds: ['2026-12-07-se0001'], createdAt: now, updatedAt: now, exam: null },
  { id: '2026-12-07-ss0002', title: 'MAA07 sheet', subject: 'Mathematics (long)', course: 'MAA07', mode: 'practice', taskIds: ['2026-12-07-se0003'], createdAt: now, updatedAt: now, exam: null },
]
if (!SIGNED_OUT) {
  const res = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks, sets }) })
  ok('setup: import', res.ok)
  const idx = await (await fetch(APP + '/api/search-index')).json()
  const d1 = idx.find((d) => d.id === '2026-12-07-se0001')
  ok('api: the search index holds the text of each task, formulas as LaTeX', d1 && d1.answer.includes("$f'(x)=3x^2-3$") && d1.promptFi === 'Etsi funktion ääriarvot.' && d1.guidelines.includes('sign table') && !('gradings' in d1))
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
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
  await page.waitForSelector('#task-list li[data-id="2026-12-07-se0001"]')
}
const listIds = () => page.evaluate(() => [...document.querySelectorAll('#task-list li[data-id]')].map((li) => li.dataset.id))
const resultTitles = () => page.locator('#search-results .sr-title').allTextContents()
const search = async (q) => {
  await page.locator('#content-search').fill(q)
  await page.keyboard.press('Enter')
  await sleep(250)
}

// 1. the sidebar box finds content too
await page.click('#search')
await page.keyboard.type('derivative')
await page.waitForFunction(() => document.querySelectorAll('#task-list li[data-id]').length === 2, null, { timeout: 10000 }).catch(() => {})
const ids = await listIds()
ok('sidebar: typing a word from the answers lists those tasks (titles without it)', ids.includes('2026-12-07-se0001') && ids.includes('2026-12-07-se0003') && ids.length === 2, ids.join(','))
ok('sidebar: "Search all content for …" appears', (await page.locator('#search-all').isVisible()) && /derivative/.test(await page.locator('#search-all').textContent()))

// 2. Enter: the search page
await page.keyboard.press('Enter')
await page.waitForSelector('#search-view:not(.hidden) .search-result')
ok('Enter opens the search page (#search) with the same words', (await page.evaluate(() => location.hash)) === '#search' && (await page.locator('#content-search').inputValue()) === 'derivative')
let titles = await resultTitles()
ok('results: both tasks, with the count', titles.length === 2 && /2 tasks/.test(await page.locator('#search-count').textContent()), titles.join(' | '))
const snip = await page.locator('#search-results .search-result').first().innerHTML()
ok('results: snippets with the word marked and the field named', /<mark>derivative<\/mark>/.test(snip) && /Answer/.test(snip))
ok('results: subject, set, course and status in the meta line', /MAA06 session · MAA06 · 83%/.test(await page.locator('#search-results').textContent()))
await page.screenshot({ path: `${SHOTS}/search.png` })

// 3. languages, accents, formulas, several words, quotes
await search('ääriarvot')
ok('Finnish statement found ("ääriarvot")', (await resultTitles()).join() === 'Extreme values of a cubic' && /Statement \(FI\)/.test(await page.locator('#search-results').textContent()))
await search('aariarvot')
ok('... also without the dots ("aariarvot")', (await resultTitles()).join() === 'Extreme values of a cubic')
await search('3x^2')
ok('formulas are searchable as LaTeX ("3x^2")', (await resultTitles()).join() === 'Extreme values of a cubic')
await search('derivative inner')
ok('several words: all of them must be in the task', (await resultTitles()).join() === 'Chain rule drill')
await search('"sign table"')
ok('quoted words together, found in the marking guidelines', (await resultTitles()).join() === 'Extreme values of a cubic' && /Marking guidelines/.test(await page.locator('#search-results').textContent()))
await search('cubic')
ok('title matches are marked in the title', (await page.locator('#search-results .sr-title mark').count()) === 1)
await search('qqqzzz')
ok('nothing found: says so and suggests what to try', /Nothing found for “qqqzzz”/.test(await page.locator('#search-count').textContent()) && (await resultTitles()).length === 0)

// 4. filters
await search('derivative')
await page.selectOption('#sf-course', 'MAA07')
await sleep(300)
ok('filter by course', (await resultTitles()).join() === 'Chain rule drill')
await page.click('#sf-clear')
await search('')
await page.selectOption('#sf-set', 'none')
await sleep(300)
titles = await resultTitles()
ok('filter by set ("Not in a set"), no words needed', titles.includes('Projectile range') && titles.includes('Empty task') && !titles.includes('Chain rule drill'), titles.join(' | '))
await page.selectOption('#sf-set', '')
await page.selectOption('#sf-status', 'unanswered')
await sleep(300)
ok('filter by status: not answered', (await resultTitles()).join() === 'Empty task')
await page.selectOption('#sf-status', 'answered')
await sleep(300)
ok('filter by status: answered, not graded', (await resultTitles()).join() === 'Chain rule drill')
await page.selectOption('#sf-status', '')
await page.locator('#sf-min').fill('75')
await sleep(300)
ok('score range: 75% and over', (await resultTitles()).join() === 'Extreme values of a cubic')
await page.locator('#sf-min').fill('')
await page.locator('#sf-max').fill('60')
await sleep(300)
ok('score range: up to 60%', (await resultTitles()).join() === 'Projectile range')
await page.click('#sf-clear')
await sleep(200)
ok('"Clear filters" empties them (and hides itself)', (await page.locator('#sf-max').inputValue()) === '' && !(await page.locator('#sf-clear').isVisible()))

// 5. open a result: the words are marked in the task
await search('derivative')
await page.locator('#search-results .sr-title', { hasText: 'Extreme values of a cubic' }).click()
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Extreme values of a cubic' && !document.querySelector('#editor-view').classList.contains('hidden'))
await page.waitForFunction(() => CSS.highlights?.get('desq-search')?.size > 0, null, { timeout: 5000 }).catch(() => {})
ok('opening a result marks the words in the task', await page.evaluate(() => (CSS.highlights?.get('desq-search')?.size || 0) > 0))
await page.screenshot({ path: `${SHOTS}/highlight.png` })
await page.locator('#answer-host [contenteditable="true"]').first().click()
await page.keyboard.press('Control+End')
await page.keyboard.type(' zebra crossing')
await sleep(200)
ok('typing in the task clears the marks', await page.evaluate(() => !CSS.highlights.get('desq-search')))
await page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })

// 6. the index follows edits; "/" and the palette open search
await page.click('#main', { position: { x: 5, y: 5 } })
await page.evaluate(() => document.activeElement?.blur())
await page.keyboard.press('/')
await page.waitForSelector('#search-view:not(.hidden)')
ok('"/" outside the editors opens search', await page.evaluate(() => document.activeElement.id === 'content-search'))
await search('zebra')
ok('a word typed a moment ago is found (the index follows saves)', (await resultTitles()).join() === 'Extreme values of a cubic')
await page.evaluate(() => (location.hash = ''))
await sleep(300)
await page.keyboard.press('Control+k')
await page.keyboard.type('search in')
await page.keyboard.press('Enter')
await page.waitForSelector('#search-view:not(.hidden)')
ok('palette: "Search in content"', true)
await page.keyboard.press('Control+k')
await page.keyboard.type('?')
await page.keyboard.press('Escape')
await page.evaluate(() => document.activeElement?.blur())
await page.keyboard.press('?')
ok('the shortcuts sheet lists "/"', /Search in statements, answers and guidelines/.test(await page.locator('.sheet').textContent()))
await page.keyboard.press('Escape')

// 7. keyboard: results are links in tab order
await search('derivative')
await page.locator('#content-search').focus()
let reached = false
for (let i = 0; i < 12 && !reached; i++) {
  await page.keyboard.press('Tab')
  reached = await page.evaluate(() => document.activeElement?.classList.contains('sr-title'))
}
ok('keyboard: Tab reaches the results, Enter opens one', reached)
await page.keyboard.press('Enter')
await page.waitForFunction(() => !document.querySelector('#editor-view').classList.contains('hidden'), null, { timeout: 10000 })

// 8. phone
await page.setViewportSize({ width: 390, height: 844 })
await page.goto(APP + '/#search', { waitUntil: 'networkidle' })
await page.waitForSelector('#search-view:not(.hidden)')
await search('derivative')
const w = await page.evaluate(() => document.documentElement.scrollWidth)
ok('phone: the search page fits the screen', w <= 390, String(w))
await page.screenshot({ path: `${SHOTS}/phone.png` })
await page.locator('#search-results .sr-title').first().click()
await page.waitForFunction(() => !document.querySelector('#editor-view').classList.contains('hidden'))
ok('phone: a result opens the task with the sidebar closed', await page.evaluate(() => document.body.classList.contains('sidebar-collapsed')))

const allText = await page.evaluate(() => document.body.innerText)
ok('no em dashes on the page', !/—/.test(allText))
ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
