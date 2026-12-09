// B1: the command palette (Ctrl/Cmd+K) and the shortcuts sheet (?) in the real app.
// APP (default the local Worker, signed in): set APP=http://127.0.0.1:5590 for the local server.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1' // the page's own notebook (IndexedDB): seed through the UI
const SHOTS = `${OUT}/shots-b1-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const api = async (method, path, body) => (await fetch(APP + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })).json()

const now = new Date().toISOString()
const T = (id, title, subject, extra = {}) => ({ id, title, subject, source: '', maxPoints: 6, promptHtml: `Statement of ${title}.`, promptHtmlFi: `Tehtävä ${title}.`, guidelines: '', answerHtml: 'x = 1', answerText: 'x = 1', createdAt: now, updatedAt: now, ...extra })
if (!SIGNED_OUT) {
  await api('POST', '/api/import', { tasks: [T('2026-12-07-pal001', 'Extreme values of a cubic', 'Mathematics (long)'), T('2026-12-07-pal002', 'Projectile range', 'Physics'), T('2026-12-07-pal003', 'Chain rule drill', 'Mathematics (long)')] })
  await api('POST', '/api/import', {
    tasks: [T('2026-12-07-pal004', 'Exam task one', 'Mathematics (long)')],
    set: { title: 'MAA06 palette exam', subject: 'Mathematics (long)', mode: 'exam', timeLimitMin: 30, course: 'MAA06' },
  })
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
  // the visitor's notebook: tasks and an exam set through the UI
  for (const [title, subject] of [['Extreme values of a cubic', 'Mathematics (long)'], ['Chain rule drill', 'Mathematics (long)']]) {
    await page.click('#new-task')
    await page.waitForFunction(() => document.querySelector('#title').value === 'Untitled task' && document.activeElement?.id === 'title')
    await page.locator('#title').fill(title)
    await page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
  }
  await page.click('#new-set')
  await page.locator('#set-title').fill('MAA06 palette exam')
  await page.selectOption('#set-mode', 'exam')
  await page.waitForFunction(() => document.querySelector('#set-save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
  await page.click('#set-add-task')
  await page.waitForFunction(() => document.querySelector('#title').value === 'Untitled task' && document.activeElement?.id === 'title')
  await page.locator('#title').fill('Exam task one')
  await page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
  await page.evaluate(() => (location.hash = ''))
  await sleep(300)
}
const pal = page.locator('.palette:not(.sheet) .palette-input')
const isOpen = () => page.evaluate(() => !document.querySelector('.palette-input').closest('.palette').classList.contains('hidden'))
const items = () => page.locator('.palette-item .palette-label').allTextContents()
const ctrlK = () => page.keyboard.press('Control+k')

// 1. open and close
await ctrlK()
ok('Ctrl+K opens the palette with the input focused', (await isOpen()) && (await page.evaluate(() => document.activeElement.classList.contains('palette-input'))))
const first = await items()
ok('nothing typed: the actions first (New task, New set ...), then tasks and sets', first[0] === 'New task' && first.includes('New set') && first.includes('Extreme values of a cubic') && first.includes('MAA06 palette exam'), first.slice(0, 6).join(' | '))
ok('no task open: no "Check steps" or "Grade answer"', !first.includes('Check steps') && !first.includes('Grade answer'))
await page.keyboard.press('Escape')
ok('Esc closes it', !(await isOpen()))

// 2. open a task by name
await ctrlK()
await page.keyboard.type('cubic')
ok('typing filters, the match is highlighted', (await items())[0] === 'Extreme values of a cubic' && (await page.locator('.palette-item.active mark').count()) > 0)
await page.keyboard.press('Enter')
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Extreme values of a cubic', null, { timeout: 10000 })
ok('Enter opens the task', !(await isOpen()))

// 3. inside the editor too, and the task actions are there
await page.click('#answer-host')
await sleep(200)
await ctrlK()
ok('Ctrl+K works while typing in the answer editor', await isOpen())
const withTask = await items()
ok('a task is open: "Check steps", "Grade answer", "Show the statement in Finnish"', withTask.includes('Check steps') && withTask.includes('Grade answer') && withTask.includes('Show the statement in Finnish'), withTask.slice(0, 8).join(' | '))
await page.keyboard.type('finnish')
await page.keyboard.press('Enter')
await sleep(200)
ok('EN/FI toggle from the palette', (await page.locator('#lang-toggle button[data-lang="fi"]').getAttribute('aria-pressed')) === 'true')
await ctrlK()
await page.keyboard.type('english')
await page.keyboard.press('Enter')

// 4. arrows and mouse
await ctrlK()
await page.keyboard.type('drill')
await page.keyboard.press('ArrowDown')
await page.keyboard.press('ArrowUp')
ok('arrow keys move the choice', (await page.locator('.palette-item.active .palette-label').textContent()) === 'Chain rule drill')
await page.locator('.palette-item', { hasText: 'Chain rule drill' }).click()
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Chain rule drill', null, { timeout: 10000 })
ok('a click runs it', true)

// 5. nothing matches
await ctrlK()
await page.keyboard.type('qqqzzz')
ok('nothing matches: a helpful line', /Nothing matches/.test(await page.locator('.palette-empty').textContent()))
await page.keyboard.press('Escape')

// 6. open a set, start the exam, submit it
await ctrlK()
await page.keyboard.type('maa06')
ok('sets are found by course', (await items())[0] === 'MAA06 palette exam')
await page.keyboard.press('Enter')
await page.waitForSelector('#set-view:not(.hidden)')
ok('Enter opens the set view', (await page.locator('#set-title').inputValue()) === 'MAA06 palette exam')
await ctrlK()
await page.keyboard.type('start exam')
const startItem = (await items())[0]
ok('"Start the exam" is offered for a ready exam set', /^Start the exam/.test(startItem), startItem)
await page.keyboard.press('Enter')
await page.waitForFunction(() => /left/.test(document.querySelector('#topbar').textContent), null, { timeout: 10000 })
ok('the exam starts (confirmation, then the timer)', dialogs.some((d) => /Start the exam\?/.test(d)))
await ctrlK()
await page.keyboard.type('submit')
ok('while it runs: "Submit the exam", no "Start"', /^Submit the exam/.test((await items())[0]) && !(await items()).some((x) => /^Start the exam/.test(x)))
await page.keyboard.press('Escape')

// 7. switch space, new set
await ctrlK()
await page.keyboard.type('physics')
await page.keyboard.press('Enter')
await sleep(300)
ok('"Switch to Physics"', (await page.evaluate(() => document.body.dataset.space)) === 'physics')
await ctrlK()
await page.keyboard.type('switch')
await page.keyboard.press('Enter')
await sleep(300)
ok('and back to Mathematics', (await page.evaluate(() => document.body.dataset.space)) === 'math')
await ctrlK()
await page.keyboard.type('new set')
await page.keyboard.press('Enter')
await page.waitForSelector('#set-view:not(.hidden)')
ok('"New set" makes a set and opens it', (await page.locator('#set-title').inputValue()) === '' || /Untitled/.test(await page.locator('#set-title').inputValue()))

// 8. the shortcuts sheet
await page.click('#main', { position: { x: 5, y: 5 } })
await page.evaluate(() => document.activeElement?.blur())
await page.keyboard.press('?')
const sheetText = await page.locator('.sheet').textContent().catch(() => '')
ok('"?" outside the editors shows the shortcuts', (await page.locator('.sheet').isVisible()) && /Command palette/.test(sheetText) && /Next task in the set/.test(sheetText))
await page.screenshot({ path: `${SHOTS}/shortcuts.png` })
await page.keyboard.press('Escape')
ok('Esc closes the sheet', !(await page.locator('.sheet').isVisible()))
await page.click('#set-title')
await page.keyboard.type('?')
ok('"?" typed in a field is just a question mark', (await page.locator('#set-title').inputValue()).endsWith('?') && !(await page.locator('.sheet').isVisible()))

// 9. the button, and phone width
await page.click('#palette-btn')
ok('the "Ctrl K" button opens it', await isOpen())
await page.screenshot({ path: `${SHOTS}/palette.png` })
await page.keyboard.press('Escape')
await page.setViewportSize({ width: 390, height: 844 })
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#palette-btn')
ok('phone: the button is visible in the sidebar head', await page.locator('#palette-btn').isVisible())
await page.click('#palette-btn')
await page.keyboard.type('cubic')
await page.screenshot({ path: `${SHOTS}/phone.png` })
const box = await page.locator('.palette-card').first().boundingBox()
ok('phone: the palette fits the screen', box && box.x >= 0 && box.x + box.width <= 390)
await page.keyboard.press('Enter')
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Extreme values of a cubic', null, { timeout: 10000 })
ok('phone: opening a task from it closes the sidebar', await page.evaluate(() => document.body.classList.contains('sidebar-collapsed')))
const allText = await page.evaluate(() => document.body.innerText)
ok('no em dashes on the page', !/—/.test(allText))
ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
