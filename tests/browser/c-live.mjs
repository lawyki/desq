// C live: desq.lwyki.com as a signed-out visitor (the task lives only in this test browser's IndexedDB), real Claude,
// the live Lean container. A real MAA02 chain with one planted error must be ✗ at exactly that step.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'https://desq.lwyki.com'
const SHOTS = `${OUT}/shots-c-live`
fs.mkdirSync(SHOTS, { recursive: true })
let fails = 0
const ok = (n, c, x = '') => {
  if (!c) fails++
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
}
const math = (l) => `<img src="/math.svg?latex=${encodeURIComponent(l)}" alt="${l}">`
const STEPS = (process.env.CHAIN || 'wrong') === 'wrong'
  ? ['\\sqrt{x+3}=x-3', 'x+3=(x-3)^2', 'x^2-6x+9=x+3', 'x^2-7x+6=0', '(x-1)(x-6)=0', 'x=1 \\lor x=6']
  : ['\\sqrt{x+3}=x-3', 'x+3=(x-3)^2 \\land x-3\\ge 0', 'x^2-7x+6=0 \\land x\\ge 3', '(x=1 \\lor x=6) \\land x\\ge 3', 'x=6']
const PLANT = Number(process.env.PLANT || 2)
const id = '2026-12-07-lv' + Math.random().toString(16).slice(2, 6)
const now = new Date().toISOString()
const task = {
  id, title: 'MAA02 root equation (Lean live test)', subject: 'Mathematics (long)', source: 'test', maxPoints: 6,
  promptHtml: `Solve the equation ${math('\\sqrt{x+3}=x-3')}.`, promptHtmlFi: `Ratkaise yhtälö ${math('\\sqrt{x+3}=x-3')}.`, guidelines: '',
  answerHtml: STEPS.map(math).join('<br>') + (process.env.CHAIN === 'right' ? '<br>Answer: x = 6.' : '<br>Answer: x = 1 or x = 6.'), answerText: '', createdAt: now, updatedAt: now, gradings: [], lastCheck: null,
}
const browser = await chromium.launch()
const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
await page.evaluate(async (t) => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('desq', 3)
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
  await new Promise((res) => {
    const tx = db.transaction('tasks', 'readwrite')
    tx.objectStore('tasks').put(t)
    tx.oncomplete = res
  })
  db.close()
}, task)
await page.reload({ waitUntil: 'networkidle' })
await page.locator(`#task-list li[data-id="${id}"]`).click()
await page.waitForFunction((t) => document.querySelector('#title')?.value === t, task.title)
ok('the Lean tab is shown on the live site', await page.locator('#tabbtn-lean').isVisible())
await page.click('#tabbtn-lean')
const t0 = Date.now()
await page.waitForFunction(() => /Lean is ready/.test(document.querySelector('#tab-lean')?.textContent || ''), null, { timeout: 600000 })
console.log(`      Lean ready after ${Math.round((Date.now() - t0) / 1000)} s: ${(await page.locator('.lean-status').textContent()).trim()}`)
const t1 = Date.now()
await page.click('[data-lean="statement"]')
await page.waitForSelector('.lean-statement, .lean-target .error-box, .lean-target strong', { timeout: 300000 })
await page.waitForTimeout(300)
const err1 = await page.locator('.lean-target .error-box').count()
if (err1) console.log('      error:', await page.locator('.lean-target .error-box').textContent())
const readable = await page.locator('.lean-readable').textContent().catch(() => '')
const stmt = await page.locator('.lean-code pre').first().textContent().catch(() => '')
console.log(`      formalised in ${Math.round((Date.now() - t1) / 1000)} s`)
console.log('      ' + readable)
console.log('      ' + stmt)
ok('a statement with ANSWER (the answer not given away) and the sign domain x + 3 ≥ 0', /ANSWER/.test(stmt) && !/\{6\}/.test(stmt) && /x \+ 3/.test(stmt))
await page.screenshot({ path: `${SHOTS}/statement.png` })
await page.click('[data-lean="approve"]')
await page.waitForSelector('[data-lean="run"]', { timeout: 30000 })
const t2 = Date.now()
await page.click('[data-lean="run"]')
await page.waitForSelector('.lean-run, .lean-target .error-box', { timeout: 400000 })
console.log(`      verified in ${Math.round((Date.now() - t2) / 1000)} s`)
if (await page.locator('.lean-target .error-box').count()) console.log('      error:', await page.locator('.lean-target .error-box').textContent())
const rows = await page.locator('.lean-run .step').evaluateAll((els) => els.map((e) => ({ cls: e.className.replace('step', '').trim(), text: e.querySelector('.msg')?.textContent.replace(/\s+/g, ' ').trim().slice(0, 300) })))
rows.forEach((r, i) => console.log(`      step ${i + 1} [${r.cls}] ${r.text}`))
console.log('      ' + (await page.locator('.lean-verdict').textContent().catch(() => '')).trim())
console.log('      ' + (await page.locator('.lean-run').textContent().catch(() => '')).match(/Your final answer[^\n]*?(?=\s{2}|Lean's|$)/)?.[0])
if (process.env.CHAIN === 'right') ok('the correct chain: proved', rows.length && rows.every((r) => r.cls === 'ok' || r.cls === 'help') && (await page.locator('.lean-verdict.ok, .lean-verdict.help').count()) === 1, rows.map((r) => r.cls).join(','))
else ok(`the planted error: exactly step ${PLANT} is ✗`, rows.length === STEPS.length && rows.every((r, i) => (i + 1 === PLANT ? r.cls === 'error' : r.cls !== 'error')), rows.map((r) => r.cls).join(','))
await page.click('.lean-run .lean-code summary').catch(() => {})
console.log((await page.locator('.lean-run .lean-code pre').textContent().catch(() => '')).split('\n').map((l) => '      | ' + l).join('\n'))
console.log('      ' + (await page.locator('.lean-versions').textContent().catch(() => '')).trim())
await page.screenshot({ path: `${SHOTS}/run-${process.env.CHAIN || 'wrong'}.png`, fullPage: true })
ok('no page errors', !errors.length, errors.join(' | '))
await browser.close()
process.exit(fails ? 1 : 0)
