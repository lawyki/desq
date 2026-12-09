// Multi-part tasks and drill/scored tasks in the real app (wrangler dev + mock grader behind DEV_COMPUTE_URL).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'http://localhost:8787'
const SHOTS = `${OUT}/shots-parts`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const api = async (method, path, body) => (await fetch(APP + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })).json()
const f = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex}">`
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
const saved = () => page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
const newTask = async (title) => {
  const before = await page.evaluate(() => location.hash)
  await page.click('#new-task')
  await page.waitForFunction((h) => location.hash !== h && document.querySelector('#title').value === 'Untitled task', before)
  await page.locator('#title').fill(title)
  await saved()
  return page.evaluate(() => location.hash.slice(1))
}

// ---- parts
const id = await newTask('Three part task')
await page.click('#add-part')
await page.waitForSelector('.part[data-part]')
ok('"Split into parts" makes parts a) and b)', (await page.locator('.part h2').allTextContents()).join(',') === 'Part a),Part b)')
ok('the task statement becomes the introduction', (await page.locator('#prompt-title').textContent()) === 'Introduction')
ok('the one-part answer box is hidden', await page.locator('#answer-block').isHidden())
await page.click('#add-part')
await page.waitForFunction(() => document.querySelectorAll('.part').length === 3)
const pts = page.locator('.part-max')
await pts.nth(0).fill('2')
await pts.nth(1).fill('4')
await pts.nth(2).fill('6')
await saved()
await sleep(400)
ok('max points is the sum of the parts and read-only', (await page.locator('#max-points').inputValue()) === '12' && (await page.locator('#max-points').isDisabled()))
let task = await api('GET', `/api/tasks/${id}`)
ok('the parts are stored with their points', JSON.stringify(task.parts.map((p) => [p.label, p.maxPoints])) === '[["a",2],["b",4],["c",6]]' && task.maxPoints === 12)
// answers with formulas (as the editor writes them), then open the task again
await api('PUT', `/api/tasks/${id}`, {
  promptHtml: 'A ball is thrown upward.',
  parts: task.parts.map((p, i) => ({ ...p, promptHtml: `Part ${p.label} statement`, answerHtml: `${f('x+1=2')}<br>${f(`x=${i === 1 ? 2 : 1}`)}` })),
})
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('.part[data-part]')
ok('after a reload the parts are there with their statements', (await page.locator('.part').count()) === 3 && (await page.locator('.part').first().innerText()).includes('Part a statement'))
// remove b, then undo
await page.locator('.part').nth(1).locator('.part-remove').click()
await page.waitForFunction(() => document.querySelectorAll('.part').length === 2)
ok('removing part b) relabels c) as b)', (await page.locator('.part h2').allTextContents()).join(',') === 'Part a),Part b)')
ok('the max points follow', (await page.locator('#max-points').inputValue()) === '8')
await page.click('#toast-undo')
await page.waitForFunction(() => document.querySelectorAll('.part').length === 3)
await saved()
await sleep(500)
task = await api('GET', `/api/tasks/${id}`)
ok('Undo brings the part back in its place', JSON.stringify(task.parts.map((p) => [p.label, p.maxPoints])) === '[["a",2],["b",4],["c",6]]', JSON.stringify(task.parts.map((p) => [p.label, p.maxPoints])))
// step checks per part
await page.click('#check-btn')
await page.waitForFunction(() => document.querySelectorAll('#tab-steps .part-steps-head').length === 3 && document.querySelectorAll('#tab-steps .step').length >= 6, null, { timeout: 20000 })
const stepsText = await page.locator('#tab-steps').innerText()
ok('Check steps checks every part, under its label', stepsText.includes('Part a)') && stepsText.includes('Part c)'))
ok('the wrong step in part b) is flagged', (await page.locator('#tab-steps .step.error, #tab-steps .step.warn').count()) >= 1)
// FI toggle shows the Finnish statements of the parts
await page.click('#lang-toggle button[data-lang="fi"]')
ok('FI shows the Finnish statement editors of the parts', await page.locator(`#part-${task.parts[0].id}-fi`).isVisible())
// grading with FI on: feedback in Finnish, points per part
await page.click('#grade-btn')
await page.waitForSelector('#tab-grade .score', { state: 'attached', timeout: 20000 }).catch(async (e) => {
  console.log('grade debug:', errors, await page.locator('#tab-grade').innerHTML().catch(() => ''), await page.locator('#toast').innerText().catch(() => ''))
  await page.screenshot({ path: SHOTS + '/grade-fail.png' })
  throw e
})
await page.click('.tabs [data-tab="grade"]').catch(() => {})
const gradeText = await page.locator('#tab-grade').textContent()
ok('the grading shows points per part', gradeText.includes('Points per part') && gradeText.includes('Part a)') && gradeText.includes('Part c)'))
ok('feedback comes in Finnish when FI is on', gradeText.includes('Testiarviointi'))
task = await api('GET', `/api/tasks/${id}`)
const g = task.gradings.at(-1)
ok('the total is the sum of the parts', g.result.points === g.result.parts.reduce((a, p) => a + p.points, 0) && g.result.max_points === 12, `${g.result.points}/${g.result.max_points}`)
ok('the grading stores its language', g.lang === 'fi')
await page.screenshot({ path: SHOTS + '/parts-graded.png', fullPage: false })
await page.click('#lang-toggle button[data-lang="en"]')

// ---- scored
const sid = await newTask('Scored YO task')
await page.selectOption('#grading-mode', 'scored')
await sleep(600)
ok('Grading: Scored is stored', (await api('GET', `/api/tasks/${sid}`)).gradingMode === 'scored')
ok('in the cloud the step check waits for the official grading', await page.locator('#check-btn').isDisabled())
ok('the sidebar shows a lock', (await page.locator(`#task-list li[data-id="${sid}"] .lock`).count()) === 1)
await api('PUT', `/api/tasks/${sid}`, { answerHtml: `${f('x+1=2')}<br>${f('x=1')}` })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#editor-view:not(.hidden)')
await page.click('#grade-btn')
await page.waitForSelector('#tab-grade .score', { timeout: 20000 })
ok('a confirmation comes before the first grading', dialogs.some((m) => m.includes("your first grading counts and can't be redone")), dialogs.join(' | '))
ok('the first grading is marked official', (await page.locator('#tab-grade .official-tag').innerText()).includes('Official score'))
ok('the header shows the official score', (await page.locator('#score-line').innerText()).includes('Official 9/12'))
ok('the answer as submitted can be shown', (await page.locator('#tab-grade details.submitted').count()) === 1)
ok('after the official grading the step check opens', !(await page.locator('#check-btn').isDisabled()))
ok('the grading made the step check itself', (await page.locator('#tab-steps .step').count()) >= 2)
const n = dialogs.length
await page.click('#grade-btn')
await page.waitForFunction(() => document.querySelector('#tab-grade .official-tag')?.textContent.includes('Practice'), null, { timeout: 20000 })
ok('no confirmation for practice gradings', dialogs.length === n)
ok('the second grading is practice; the header shows both', (await page.locator('#score-line').innerText()).includes('Best practice 9/12'))
ok('History marks the official one', (await page.locator('#tab-history .h-tag').count()) === 1)
// scored -> drill allowed, back refused
await page.selectOption('#grading-mode', 'drill')
await sleep(600)
ok('scored -> drill is allowed; the official score stays', (await page.locator('#score-line').innerText()).includes('Official 9/12'))
ok('drill -> scored is no longer offered after gradings', await page.evaluate(() => document.querySelector('#grading-mode option[value="scored"]').disabled))
ok('the sidebar shows the official score', (await page.locator(`#task-list li[data-id="${sid}"] .t-score`).innerText()) === '9/12')
await page.screenshot({ path: SHOTS + '/scored.png' })
// phone width
const phone = await browser.newPage({ viewport: { width: 390, height: 800 } })
await phone.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
phone.on('pageerror', (e) => errors.push(e.message))
await phone.goto(APP + '/#' + id, { waitUntil: 'networkidle' })
await phone.waitForSelector('.part[data-part]')
await sleep(400)
await phone.screenshot({ path: SHOTS + '/phone-parts.png', fullPage: true })
ok('parts fit a phone', await phone.evaluate(() => document.documentElement.scrollWidth <= 392))
ok('no errors in the page', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`)
process.exit(results.every((r) => r.pass) ? 0 : 1)
