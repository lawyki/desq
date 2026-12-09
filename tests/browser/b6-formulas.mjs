// B6: the formula sheet panel: closed by default, sections closed, search in EN and FI, copy into the answer,
// remembers open sections, F key and palette, physics space order, FI names, phone width.
// APP (default the local Worker), NAME.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SHOTS = `${OUT}/shots-b6-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(APP).origin })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
let sheetRequests = 0
let mathRequests = 0
page.on('request', (r) => {
  if (r.url().includes('/formula-sheet.json')) sheetRequests++
  if (r.url().includes('/math.svg')) mathRequests++
})
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
await page.click('#new-task')
await page.waitForSelector('#editor-view:not(.hidden) #answer-host [contenteditable]')
await page.fill('#title', 'Formula paste test')

ok('closed by default', await page.locator('#formula-panel').isHidden())
ok('the button says it is closed', (await page.getAttribute('#formula-btn', 'aria-expanded')) === 'false')
ok('nothing loaded before opening', sheetRequests === 0)
await page.click('#formula-btn')
await page.waitForSelector('#formula-panel:not(.hidden) .fs-sec')
ok('the button opens the panel', (await page.getAttribute('#formula-btn', 'aria-expanded')) === 'true')
ok('the search box has the focus', await page.evaluate(() => document.activeElement?.id === 'fs-search'))
ok('one request for all the images (formula-sheet.json)', sheetRequests === 1, String(sheetRequests))
const secCount = await page.locator('.fs-sec').count()
ok('20 sections, all closed', secCount === 20 && (await page.locator('.fs-sec[open]').count()) === 0, `${secCount}`)
const groups = await page.locator('.fs-group:visible').allTextContents()
ok('mathematics first in the math space', groups.join(',') === 'Mathematics,Physics', groups.join(','))

// open a section: the images are there and drawn
await page.locator('.fs-sec[data-sec="derivatives"] > summary').click()
await page.waitForFunction(() => [...document.querySelectorAll('.fs-sec[data-sec="derivatives"] img')].every((i) => i.complete && i.naturalWidth > 0))
const src = await page.locator('.fs-sec[data-sec="derivatives"] img').first().getAttribute('src')
ok('a section opens and its formulas are drawn (from the built file, no container calls)', src.startsWith('blob:') && mathRequests === 0, `${src.slice(0, 10)} math=${mathRequests}`)

// search
await page.fill('#fs-search', 'sinilause')
await sleep(100)
let visible = await page.locator('.fs-item:visible .fs-name').allTextContents()
ok('search in Finnish: "sinilause" finds the law of sines', visible.length === 1 && visible[0] === 'Law of sines', visible.join(' | '))
ok('... its section opens and says "1 of 11"', (await page.locator('.fs-sec[data-sec="plane"]').getAttribute('open')) !== null && (await page.locator('.fs-sec[data-sec="plane"] .fs-count').textContent()) === '1 of 11')
await page.fill('#fs-search', 'nelio summan')
await sleep(100)
visible = await page.locator('.fs-item:visible .fs-name').allTextContents()
ok('accents ignored, every word must match ("nelio summan")', visible.includes('Square of a sum') && !visible.includes('Square of a difference'), visible.join(' | '))
await page.fill('#fs-search', 'planck')
await sleep(100)
visible = await page.locator('.fs-item:visible .fs-name').allTextContents()
ok('constants are found ("planck")', visible.includes('Planck constant'), visible.join(' | '))
await page.fill('#fs-search', 'zzzq')
await sleep(100)
ok('no match: a message saying what to try', /No formula matches “zzzq”. Try another word/.test(await page.locator('#fs-empty').textContent()) && (await page.locator('.fs-sec:visible').count()) === 0)
await page.keyboard.press('Escape')
await sleep(100)
ok('Esc first clears the search', (await page.inputValue('#fs-search')) === '' && (await page.locator('#formula-panel').isVisible()))
ok('... and the sections the student opened come back (derivatives open, plane closed)', (await page.locator('.fs-sec[open]').count()) === 1 && (await page.locator('.fs-sec[data-sec="derivatives"][open]').count()) === 1)
await page.keyboard.press('Escape')
await sleep(100)
ok('Esc again closes it', await page.locator('#formula-panel').isHidden())
ok('... and the focus goes back to the button', await page.evaluate(() => document.activeElement?.id === 'formula-btn'))

// copy and paste into the answer
await page.click('#formula-btn')
await page.fill('#fs-search', 'square of a sum')
await sleep(100)
await page.locator('.fs-item:visible', { hasText: 'Square of a sum' }).click()
await page.waitForFunction(() => /Formula copied/.test(document.querySelector('#toast')?.textContent || ''))
const clip = await page.evaluate(() => navigator.clipboard.readText())
ok('a click copies the formula (LaTeX as plain text)', clip === '(a+b)^2=a^2+2ab+b^2', clip)
await page.locator('#answer-host [contenteditable]').first().click()
await page.keyboard.type('Expand: ')
await page.keyboard.press('Control+V')
await sleep(600)
const answerHtml = await page.locator('#answer-host [contenteditable]').first().innerHTML()
ok('pasted into the answer it becomes a formula', /math\.svg\?latex=/.test(answerHtml) && /\(a\+b\)\^2=a\^2\+2ab\+b\^2/.test(decodeURIComponent(answerHtml.replace(/&amp;/g, '&'))), answerHtml.slice(0, 200))
await page.screenshot({ path: `${SHOTS}/panel.png` })

// F key and the palette
await page.click('#fs-close')
await page.locator('#title').blur()
await page.evaluate(() => document.activeElement?.blur())
await page.keyboard.press('f')
await sleep(150)
ok('F opens it when not typing', await page.locator('#formula-panel').isVisible())
await page.click('#fs-close')
await page.locator('#answer-host [contenteditable]').first().click()
await page.keyboard.type('f')
await sleep(150)
ok('typing f in the answer does not open it', await page.locator('#formula-panel').isHidden())
await page.keyboard.press('Control+k')
await page.keyboard.type('formula')
await page.keyboard.press('Enter')
await sleep(200)
ok('palette: "Formula sheet" (works from inside the editor)', await page.locator('#formula-panel').isVisible())

// remembered across reloads; closed again by default
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
ok('after a reload it starts closed', await page.locator('#formula-panel').isHidden())
await page.keyboard.press('f')
await page.waitForSelector('#formula-panel:not(.hidden) .fs-sec')
ok('... and the derivatives section is still open', (await page.locator('.fs-sec[data-sec="derivatives"][open]').count()) === 1)

// physics space and Finnish names
await page.hover('#home-link') // the space switch opens from the logo
await page.waitForSelector('#brand-menu.open')
await page.click('#spaces button[data-space="physics"]')
await sleep(200)
const g2 = await page.locator('.fs-group:visible').allTextContents()
ok('physics space: physics first', g2.join(',') === 'Physics,Mathematics', g2.join(','))
await page.evaluate(() => localStorage.setItem('desq-lang', 'fi'))
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
await page.keyboard.press('f')
await page.waitForSelector('#formula-panel:not(.hidden) .fs-sec')
const firstSec = await page.locator('.fs-sec > summary span').first().textContent()
const g3 = await page.locator('.fs-group:visible').allTextContents()
ok('with FI on: Finnish names first', firstSec === 'Liike' && g3[0] === 'Fysiikka', `${firstSec} ${g3.join(',')}`)
await page.evaluate(() => localStorage.setItem('desq-lang', 'en'))
await page.hover('#home-link') // the space switch opens from the logo
await page.waitForSelector('#brand-menu.open')
await page.click('#spaces button[data-space="math"]')

// phone
await page.setViewportSize({ width: 390, height: 844 })
await sleep(200)
const box = await page.locator('#formula-panel').boundingBox()
ok('phone: the panel fills the screen', box && Math.round(box.width) === 390, JSON.stringify(box))
ok('phone: the page does not scroll sideways', (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390)
await page.screenshot({ path: `${SHOTS}/phone.png` })
await page.click('#fs-close')
ok('phone: closes', await page.locator('#formula-panel').isHidden())

const allText = await page.evaluate(() => document.body.innerText)
ok('no em dashes', !/—/.test(allText))
ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
