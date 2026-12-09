// The sets UI in the real app (local wrangler dev, signed in as the owner via ALLOW_PUBLIC, or APP=... signed out).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'http://localhost:8787'
const SHOTS = `${OUT}/shots-sets`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
await page.goto(APP + '/', { waitUntil: 'networkidle' })
const list = page.locator('#task-list')
// four tasks through the UI
const titles = ['Sets A', 'Sets B', 'Sets C', 'Sets D']
for (const t of titles) {
  const before = await page.evaluate(() => location.hash)
  await page.click('#new-task')
  await page.waitForFunction((h) => location.hash !== h && document.querySelector('#title').value === 'Untitled task', before)
  await page.locator('#title').fill(t)
  await page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'))
  await sleep(300)
}
// New set
await page.click('#new-set')
await page.waitForSelector('#set-view:not(.hidden)')
ok('New set opens the set view with the title selected', await page.evaluate(() => document.activeElement.id === 'set-title'))
await page.locator('#set-title').fill('MAA02 sheet')
await page.locator('#set-course').fill('MAA02')
await page.waitForFunction(() => document.querySelector('#set-save-state').textContent.startsWith('Saved'), null, { timeout: 8000 })
ok('set title and course save', (await list.locator('li.set-head').first().innerText()).includes('MAA02 sheet'))
ok('course suggestions are offered', (await page.locator('#course-list option').count()) >= 20)
// drag A, B, C onto the set
const head = list.locator('li.set-head', { hasText: 'MAA02 sheet' })
for (const t of ['Sets A', 'Sets B', 'Sets C']) {
  await list.locator('li[data-id]', { hasText: t }).dragTo(head)
  await page.waitForFunction((t) => [...document.querySelectorAll('#task-list li.in-set')].some((li) => li.textContent.includes(t)), t, { timeout: 8000 })
}
const inSet = async () => (await list.locator('li.in-set .t-title').allInnerTexts()).map((s) => s.trim())
ok('dragging tasks onto a set adds them in order', JSON.stringify(await inSet()) === JSON.stringify(['Sets A', 'Sets B', 'Sets C']), JSON.stringify(await inSet()))
ok('the set group shows 0/3 done', (await head.innerText()).includes('0/3 done'))
ok('an undo toast follows', (await page.locator('#toast').innerText()).includes('Undo'))
// reorder by dragging C before A
await list.locator('li.in-set', { hasText: 'Sets C' }).dragTo(list.locator('li.in-set', { hasText: 'Sets A' }), { targetPosition: { x: 20, y: 4 } })
await page.waitForFunction(() => document.querySelector('#task-list li.in-set .t-title')?.textContent.includes('Sets C'), null, { timeout: 8000 })
ok('dragging within the set reorders', JSON.stringify(await inSet()) === JSON.stringify(['Sets C', 'Sets A', 'Sets B']), JSON.stringify(await inSet()))
// Alt+Down on a focused row
await list.locator('li.in-set', { hasText: 'Sets C' }).focus()
await page.keyboard.press('Alt+ArrowDown')
await sleep(800)
ok('Alt+↓ moves the focused task down', JSON.stringify(await inSet()) === JSON.stringify(['Sets A', 'Sets C', 'Sets B']), JSON.stringify(await inSet()))
// set view table
await head.click()
await page.waitForSelector('#set-view:not(.hidden)')
const rows = await page.locator('#set-rows tr').allInnerTexts()
ok('set view lists the tasks in order with status', rows.length === 3 && rows[0].includes('Sets A') && rows[0].includes('Not started'), JSON.stringify(rows))
ok('set view shows a total row', (await page.locator('#set-total').innerText()).includes('Total'))
await page.screenshot({ path: SHOTS + '/set-view.png' })
// open the first task: set nav and next/previous
await page.locator('#set-rows tr').first().click()
await page.waitForSelector('#editor-view:not(.hidden)')
ok('a task in a set shows "task 1 of 3"', (await page.locator('#set-nav').innerText()).includes('task 1 of 3'))
ok('the Set select shows the set', (await page.locator('#task-set').inputValue()) !== '')
await page.evaluate(() => document.activeElement.blur())
await page.keyboard.press('j')
await page.waitForFunction(() => document.querySelector('#title').value === 'Sets C', null, { timeout: 8000 })
ok('J goes to the next task', (await page.locator('#set-nav').innerText()).includes('task 2 of 3'))
await page.evaluate(() => document.activeElement.blur())
await page.keyboard.press('Control+ArrowRight')
await page.waitForFunction(() => document.querySelector('#title').value === 'Sets B', null, { timeout: 8000 })
ok('Ctrl+→ goes to the next task', true)
await page.click('#prev-task')
await page.waitForFunction(() => document.querySelector('#title').value === 'Sets C', null, { timeout: 8000 })
ok('Previous goes back', true)
// scroll memory
await page.evaluate(() => (document.querySelector('#main').scrollTop = 300))
const kept = await page.evaluate(() => document.querySelector('#main').scrollTop)
await page.evaluate(() => document.activeElement.blur())
await page.keyboard.press('j')
await page.waitForFunction(() => document.querySelector('#title').value === 'Sets B')
await page.evaluate(() => document.activeElement.blur())
await page.keyboard.press('k')
await page.waitForFunction(() => document.querySelector('#title').value === 'Sets C')
await sleep(800)
const back = await page.evaluate(() => document.querySelector('#main').scrollTop)
ok('each task keeps its scroll position', Math.abs(back - kept) < 5, `${kept} -> ${back}`)
// multi-select D and B -> make a set
await list.locator('li[data-id]', { hasText: 'Sets D' }).click({ modifiers: ['Control'] })
await list.locator('li[data-id]', { hasText: 'Sets B' }).click({ modifiers: ['Control'] })
ok('Ctrl+click selects tasks', (await page.locator('#select-bar').innerText()).includes('2 selected'))
await page.click('#select-bar [data-act="make-set"]')
await page.waitForSelector('#set-view:not(.hidden)')
const rows2 = await page.locator('#set-rows tr').allInnerTexts()
ok('"Make a set from these" makes a set of the selection', rows2.length === 2, JSON.stringify(rows2))
await page.locator('#set-title').fill('Second set')
await page.waitForFunction(() => document.querySelector('#set-save-state').textContent.startsWith('Saved'))
ok('B left the first set', (await list.locator('li.set-head', { hasText: 'MAA02 sheet' }).innerText()).includes('/2 done'))
// course filter
await page.selectOption('#course-filter', 'MAA02')
ok('the course filter shows only that course', (await list.locator('li.set-head').count()) === 1 && !(await list.innerText()).includes('Second set'))
await page.selectOption('#course-filter', '')
// collapse
await list.locator('li.set-head', { hasText: 'Second set' }).locator('.caret').click()
ok('a set folds up', !(await list.innerText()).includes('Sets D'))
await list.locator('li.set-head', { hasText: 'Second set' }).locator('.caret').click()
// delete + undo
await list.locator('li.set-head', { hasText: 'Second set' }).click()
await page.click('#delete-set')
await page.waitForSelector('#empty:not(.hidden)')
await page.waitForFunction(() => !document.querySelector('#task-list').innerText.includes('Second set'), null, { timeout: 8000 }).catch(() => {})
ok('deleting a set keeps its tasks', (await list.innerText()).includes('Sets D') && !(await list.innerText()).includes('Second set'))
await page.click('#toast-undo')
await page.waitForSelector('#set-view:not(.hidden)')
ok('Undo brings the set back with its tasks', (await page.locator('#set-rows tr').count()) === 2)
// purple
await page.check('#set-purple')
await page.waitForFunction(() => document.querySelector('#set-save-state').textContent.startsWith('Saved'))
const color = await list.locator('li.set-head.purple .s-title').evaluate((el) => getComputedStyle(el).color)
ok('a purple set has the purple accent', color === 'rgb(124, 58, 237)', color)
ok('a purple set cannot be an exam', await page.evaluate(() => document.querySelector('#set-mode option[value="exam"]').disabled))
await page.screenshot({ path: SHOTS + '/purple.png' })
// reload: the order and membership are stored
await page.reload({ waitUntil: 'networkidle' })
await sleep(500)
ok('after a reload the order is kept', JSON.stringify(await inSet()).includes('"Sets A","Sets C"'), JSON.stringify(await inSet()))
// phone width
await page.setViewportSize({ width: 390, height: 800 })
// on a phone the sidebar is an overlay: open it first
await sleep(300)
if (await page.evaluate(() => document.body.classList.contains('sidebar-collapsed'))) await page.click('#sidebar-toggle')
await list.locator('li.set-head', { hasText: 'MAA02 sheet' }).click()
await sleep(400)
await page.screenshot({ path: SHOTS + '/phone-set.png' })
ok('set view fits a phone', await page.evaluate(() => document.documentElement.scrollWidth <= 392))
ok('no errors in the page', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`)
process.exit(results.every((r) => r.pass) ? 0 : 1)
