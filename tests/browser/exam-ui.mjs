// Exam mode in the real app (wrangler dev + mock grader behind DEV_COMPUTE_URL).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'http://localhost:8787'
const SHOTS = `${OUT}/shots-exam`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const api = async (method, path, body) => (await fetch(APP + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })).json()
const f = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex}">`
const answer = `${f('x+1=2')}<br>${f('x=1')}`

const mkTask = (title, extra = {}) => api('POST', '/api/tasks', { title, ...extra })
const mkExam = async (title, n, extra = {}) => {
  const ids = []
  for (let i = 1; i <= n; i++) {
    const t = await mkTask(`${title} task ${i}`, i === 2 ? { parts: [{ label: 'a', maxPoints: 4 }, { label: 'b', maxPoints: 8 }] } : {})
    if (i === 2) await api('PUT', `/api/tasks/${t.id}`, { parts: t.parts.map((p) => ({ ...p, answerHtml: answer })) })
    else await api('PUT', `/api/tasks/${t.id}`, { answerHtml: answer })
    ids.push(t.id)
  }
  return api('POST', '/api/sets', { title, mode: 'exam', timeLimitMin: 120, taskIds: ids, ...extra })
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
const errors = []
const dialogs = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => {
  dialogs.push(d.message())
  d.accept()
})

// ---- a full exam: start, work, submit, result
const ex = await mkExam('Mock exam A', 3)
await page.goto(APP + '/#set=' + ex.id, { waitUntil: 'networkidle' })
await page.waitForSelector('#exam-start')
ok('an exam set offers "Start exam" with its time', (await page.locator('#set-exam').innerText()).includes('2 h'))
ok('step checks during the exam are off by default', !(await page.locator('#exam-allow-checks').isChecked()))
ok('scores are hidden before the exam', (await page.locator('#set-total').innerText()).includes('Hidden until the exam is submitted'))
await page.click('#exam-start')
await page.waitForFunction((id) => location.hash === '#' + id, ex.taskIds[0])
ok('starting asks first', dialogs.some((d) => d.startsWith('Start the exam?')))
ok('starting opens the first task', (await page.locator('#title').inputValue()) === 'Mock exam A task 1')
await page.waitForSelector('#topbar .timer')
const t1 = await page.locator('#topbar .timer').innerText()
ok('the top bar shows the time left', /^(2:00:00|1:59:\d\d) left$/.test(t1), t1)
await sleep(1200)
ok('the timer runs', (await page.locator('#topbar .timer').innerText()) !== t1)
ok('the exam is stored as started', Boolean((await api('GET', `/api/sets/${ex.id}`)).exam?.startedAt))
ok('step checks are off during the exam', await page.locator('#check-btn').isDisabled())
ok('grading waits for the submission', await page.locator('#grade-btn').isDisabled())
const r403 = await fetch(APP + `/api/tasks/${ex.taskIds[0]}/grade`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"items":[],"promptItems":[]}' })
ok('the server refuses grading during the exam', r403.status === 403)
await page.click('#next-task')
await page.waitForFunction(() => document.querySelectorAll('.part').length === 2)
ok('part checks are off too', await page.locator('.part-check').first().isDisabled())
await page.click('#topbar .exam-name')
await page.waitForSelector('#exam-submit')
ok('the set view shows the exam in progress', (await page.locator('#set-exam').innerText()).includes('Exam in progress'))
ok('mode and time limit are locked while it runs', (await page.locator('#set-mode').isDisabled()) && (await page.locator('#set-time').isDisabled()))
await page.screenshot({ path: SHOTS + '/running.png' })
await page.click('#topbar [data-submit-exam]')
await page.waitForSelector('#set-exam .exam-progress, #set-exam .exam-result', { timeout: 20000 })
ok('submitting asks first', dialogs.some((d) => d.startsWith('Submit the exam?')))
await page.waitForSelector('#set-exam .exam-result', { timeout: 60000 })
await sleep(500)
const res = await page.locator('#set-exam').innerText()
const tasks = await Promise.all(ex.taskIds.map((id) => api('GET', `/api/tasks/${id}`)))
const sum = tasks.reduce((a, t) => a + (t.officialGrade?.points || 0), 0)
ok('every task got an official grading', tasks.every((t) => t.officialGrade && t.gradings.length === 1 && t.gradings[0].official))
ok('the result page shows the total', (await page.locator('.exam-total .num').innerText()) === String(sum) && (await page.locator('.exam-total .den').innerText()) === '/ 36', `${sum}`)
ok('it says all tasks were graded', res.includes('3 of 3 tasks graded'))
ok('strongest and weakest tasks are named', /Strongest/i.test(res) && /Weakest/i.test(res) && res.includes('task'))
ok('the kinds of mistakes are counted', /Where points went/i.test(res) && res.includes('Justification'))
ok('the table shows the scores now', !(await page.locator('#set-total').innerText()).includes('Hidden'))
ok('the timer is gone', (await page.locator('#topbar .timer').count()) === 0)
ok('the exam is stored as submitted', Boolean((await api('GET', `/api/sets/${ex.id}`)).exam?.submittedAt))
await page.screenshot({ path: SHOTS + '/result.png', fullPage: true })
await page.locator('.exam-cols a').first().click()
await page.waitForSelector('#editor-view:not(.hidden)')
await page.waitForSelector('#tab-grade .official-tag')
ok('a task from the result opens with its official grading', (await page.locator('#tab-grade .official-tag').textContent()).includes('Official grading'))
ok('after the exam the step check opens', !(await page.locator('#check-btn').isDisabled()))

// ---- the time runs out: submitted by itself when the app opens
const ex2 = await mkExam('Mock exam B', 2)
await api('PUT', `/api/sets/${ex2.id}`, { exam: { startedAt: new Date(Date.now() - 61 * 60000).toISOString(), minutes: 60 } })
await page.goto(APP + '/#set=' + ex2.id, { waitUntil: 'networkidle' })
await page.waitForSelector('#set-exam .exam-result', { timeout: 60000 })
ok('when the time is up the exam is submitted and graded', (await page.locator('#set-exam').innerText()).includes('2 of 2 tasks graded'))
ok('without asking', !dialogs.some((d, i) => i >= 2 && d.startsWith('Submit')))

// ---- cancel, and an exam with step checks allowed
const ex3 = await mkExam('Mock exam C', 1)
await page.goto(APP + '/#set=' + ex3.id, { waitUntil: 'networkidle' })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#exam-start')
await page.check('#exam-allow-checks')
await page.click('#exam-start')
await page.waitForFunction((id) => location.hash === '#' + id, ex3.taskIds[0])
await sleep(300)
ok('with checks allowed, Check steps works during the exam', !(await page.locator('#check-btn').isDisabled()))
await page.click('#check-btn')
await page.waitForSelector('#tab-steps .step', { timeout: 20000 })
ok('the check runs', (await page.locator('#tab-steps .step').count()) >= 2)
ok('grading still waits', await page.locator('#grade-btn').isDisabled())
await page.click('#topbar .exam-name')
await page.waitForSelector('#exam-cancel')
await page.click('#exam-cancel')
await page.waitForSelector('#exam-start')
ok('cancelling ends the exam without grading', !(await api('GET', `/api/sets/${ex3.id}`)).exam && (await api('GET', `/api/tasks/${ex3.taskIds[0]}`)).gradings.length === 0)
ok('the timer is gone after cancelling', (await page.locator('#topbar .timer').count()) === 0)

// ---- phone
const phone = await browser.newPage({ viewport: { width: 390, height: 800 } })
phone.on('pageerror', (e) => errors.push(e.message))
await phone.goto(APP + '/#set=' + ex.id, { waitUntil: 'networkidle' })
await phone.waitForSelector('#set-exam .exam-result', { timeout: 20000 })
await sleep(300)
await phone.screenshot({ path: SHOTS + '/phone-result.png', fullPage: true })
ok('the result fits a phone', await phone.evaluate(() => document.documentElement.scrollWidth <= 392))
ok('no errors in the page', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`)
process.exit(results.every((r) => r.pass) ? 0 : 1)
