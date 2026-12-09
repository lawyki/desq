// Part A on desqlab.com as a signed-out visitor (the notebook in IndexedDB, grading through /api/public/*).
// Uses real gradings (FREE_GRADES_PER_DAY counts them by IP): one exam of two tasks, one of them in parts, with FI on.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const SITE = 'https://desqlab.com'
const SHOTS = `${OUT}/shots-live`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond), extra })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const get = (path) => fetch(SITE + path, { cache: 'no-store' })

// ---- the deployed code
const [app, sets, mdconv, sync, index] = await Promise.all(['/app.js', '/sets.js', '/mdconv.js', '/drivesync.js', '/index.html'].map(async (p) => (await get(p)).text()))
ok('deployed: exam mode in app.js', app.includes('function submitExam') && app.includes('Start the exam?'))
ok('deployed: parts and scored tasks in app.js', app.includes('Split into parts a), b)') && app.includes("your first grading counts and can't be redone"))
ok('deployed: sets.js has the exam rules', sets.includes('export function examResult') && sets.includes('export const gradingWaits'))
ok('deployed: Drive files for parts and sets', mdconv.includes('export function setToMd') && mdconv.includes('## ${p.label}) Task (EN)') && sync.includes('writeSetFiles'))
ok('deployed: Open from Drive has "Put the new tasks in a new set"', index.includes('id="drive-newset"'))
ok('deployed: no em dashes in index.html', !/—/.test(index))
const cfg = await (await get('/api/config')).json()
ok('grading is on for visitors', cfg.hasApiKey === true, `${cfg.model} · ${cfg.freeGradesPerDay} a day`)

// ---- the page, signed out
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
await page.goto(SITE + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#signin-box:not(.hidden)')
const saved = () => page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 15000 })

// a set with two tasks
await page.click('#new-set')
await page.waitForSelector('#set-view:not(.hidden)')
await page.locator('#set-title').fill('Live exam check')
await page.selectOption('#set-mode', 'exam')
await page.locator('#set-time').fill('30')
await page.locator('#set-time').dispatchEvent('input')
await page.waitForFunction(() => document.querySelector('#set-save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
const setId = await page.evaluate(() => location.hash.slice(5))
ok('signed out: a new set (exam, 30 min) is saved in the browser', /^[a-z0-9-]+$/.test(setId) && (await page.locator('#task-list').innerText()).includes('Live exam check'))
const ids = []
for (const title of ['Live plain task', 'Live task in parts']) {
  await page.evaluate((id) => (location.hash = 'set=' + id), setId)
  await page.waitForSelector('#set-view:not(.hidden)')
  const before = await page.evaluate(() => location.hash)
  await page.click('#set-add-task')
  await page.waitForFunction((h) => location.hash !== h && !location.hash.startsWith('#set='), before)
  await page.locator('#title').fill(title)
  await saved()
  ids.push(await page.evaluate(() => location.hash.slice(1)))
}
// the second task in parts, through the UI
await page.click('#add-part')
await page.waitForFunction(() => document.querySelectorAll('.part').length === 2)
await page.locator('.part-max').nth(0).fill('4')
await page.locator('.part-max').nth(1).fill('8')
await saved()
await sleep(500)
ok('signed out: "Split into parts" makes a) and b), max points is their sum', (await page.locator('.part h2').allTextContents()).join(',') === 'Part a),Part b)' && (await page.locator('#max-points').inputValue()) === '12')
ok('signed out: the tasks of an exam count as scored', (await page.locator('#grading-mode').inputValue()) === 'scored' && (await page.locator('#grading-mode').isDisabled()))
// statements and answers written straight into the browser's notebook (the editor itself is tested locally)
const f = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex}">`
// written from a blank page on the same origin, so the open app cannot save its own copy over them afterwards
await page.route(SITE + '/__seed', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>seed</title>' }))
await page.goto(SITE + '/__seed')
await page.evaluate(async ({ ids, a1, a2a, a2b }) => {
  for (const k of Object.keys(localStorage)) if (k.startsWith('desq-unsaved')) localStorage.removeItem(k)
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('desq', 3)
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
  const tx = (mode) => db.transaction('tasks', mode).objectStore('tasks')
  const getT = (id) => new Promise((res) => (tx('readonly').get(id).onsuccess = (e) => res(e.target.result)))
  const put = (t) => new Promise((res) => (tx('readwrite').put(t).onsuccess = res))
  const t1 = await getT(ids[0])
  Object.assign(t1, { maxPoints: 6, promptHtml: 'Solve the equation 2x + 3 = 11.', answerHtml: a1, answerText: '2x+3=11 2x=8 x=4' })
  await put(t1)
  const t2 = await getT(ids[1])
  t2.promptHtml = 'Let f(x) = x^3 - 3x.'
  t2.parts[0] = { ...t2.parts[0], promptHtml: 'Solve f(x) = 0.', answerHtml: a2a, answerText: 'x(x^2-3)=0' }
  t2.parts[1] = { ...t2.parts[1], promptHtml: 'Find the local extreme values of f.', answerHtml: a2b, answerText: "f'(x)=3x^2-3" }
  await put(t2)
}, {
  ids,
  a1: `${f('2x+3=11')}<br>${f('2x=8')}<br>${f('x=4')}`,
  a2a: `${f('x(x^2-3)=0')}<br>${f('x=0 \\lor x=\\pm\\sqrt{3}')}`,
  a2b: `${f("f'(x)=3x^2-3=0")}<br>${f('x=\\pm 1')}<br>${f('f(-1)=2,\\ f(1)=-2')}`,
})
await page.goto(SITE + '/#set=' + setId, { waitUntil: 'networkidle' })
await page.waitForSelector('#exam-start')
ok('signed out: the exam panel offers "Start exam" (2 tasks, 18 points, 30 min)', /2 tasks, 18 points, 30 min/.test(await page.locator('#set-exam').innerText()), await page.locator('#set-exam').innerText())
// FI on: the feedback should come in Finnish
await page.evaluate(() => localStorage.setItem('desq-lang', 'fi'))
await page.click('#exam-start')
await page.waitForFunction((id) => location.hash === '#' + id, ids[0])
await page.waitForSelector('#topbar .timer')
ok('signed out: the timer runs in the top bar', /^(0:30:00|0:29:\d\d) left$/.test(await page.locator('#topbar .timer').innerText()), await page.locator('#topbar .timer').innerText())
ok('signed out: step checks are off and grading waits during the exam', (await page.locator('#check-btn').isDisabled()) && (await page.locator('#grade-btn').isDisabled()))
await page.click('#lang-toggle button[data-lang="fi"]').catch(() => {})
await page.screenshot({ path: SHOTS + '/parta-exam-running.png' })
// submit: two real gradings
await page.click('#topbar [data-submit-exam]')
await page.waitForSelector('#set-exam .exam-result', { timeout: 240000 })
await sleep(800)
const res = await page.locator('#set-exam').innerText()
ok('signed out: submitting grades both tasks and shows the result', res.includes('2 of 2 tasks graded'), res.split('\n').slice(0, 4).join(' / '))
await page.screenshot({ path: SHOTS + '/parta-exam-result.png', fullPage: true })
const stored = await page.evaluate(async (ids) => {
  const db = await new Promise((res) => (indexedDB.open('desq', 3).onsuccess = (e) => res(e.target.result)))
  return Promise.all(ids.map((id) => new Promise((res) => (db.transaction('tasks').objectStore('tasks').get(id).onsuccess = (e) => res(e.target.result)))))
}, ids)
const g1 = stored[0].gradings?.[0]
const g2 = stored[1].gradings?.[0]
ok('signed out: each task got an official grading', stored.every((t) => t.officialGrade && t.gradings.length === 1))
ok('live grader: points per part for the task in parts, summing to the total', Array.isArray(g2?.result?.parts) && g2.result.parts.map((p) => p.label).join() === 'a,b' && g2.result.parts.reduce((a, p) => a + p.points, 0) === g2.result.points && g2.result.max_points === 12, JSON.stringify(g2?.result?.parts?.map((p) => [p.label, p.points, p.max_points])))
ok('live grader: feedback in Finnish with FI on', g1?.lang === 'fi' && /[äö]/.test(g1.result.verdict + g2.result.verdict), (g1?.result?.verdict || '').slice(0, 90))
ok('signed out: the step checks were made with the grading', Boolean(stored[0].lastCheck?.results?.length) && stored[1].parts.every((p) => p.lastCheck?.results?.length))
// open a task: official grading shown
await page.locator('.exam-cols a, #set-rows tr').first().click()
await page.waitForSelector('#tab-grade .official-tag', { timeout: 15000 })
ok('signed out: the task shows its official grading', (await page.locator('#tab-grade .official-tag').textContent()).includes('Official grading'))
// phone width
const phone = await browser.newPage({ viewport: { width: 390, height: 800 } })
await phone.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
phone.on('pageerror', (e) => errors.push(e.message))
ok('phone: the page loads', (await phone.goto(SITE + '/', { waitUntil: 'networkidle' })).ok())
ok('phone: nothing wider than the screen', await phone.evaluate(() => document.documentElement.scrollWidth <= 392))
ok('no errors in the page', errors.length === 0, errors.join(' | '))
await browser.close()
fs.writeFileSync(`${OUT}/results-live-parta.json`, JSON.stringify(results, null, 2))
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`)
