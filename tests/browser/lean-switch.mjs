// The Lean tab keeps its runs per task: a formalisation started on one task, another task opened meanwhile.
// Uses the wrangler-lean config (scripted Claude on 5591, the real Lean checker on 5612). APP, NAME.
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'http://localhost:8787'
let fails = 0
const ok = (n, c, x = '') => {
  if (!c) fails++
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const math = (l) => `<img src="/math.svg?latex=${encodeURIComponent(l)}" alt="${l}">`
const now = new Date().toISOString()
const tag = Math.random().toString(16).slice(2, 6)
const T = (id, title, prompt) => ({ id, title, subject: 'Mathematics (long)', source: '', maxPoints: 6, promptHtml: prompt, promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', createdAt: now, updatedAt: now, gradings: [], lastCheck: null })
const L1 = T(`2026-12-07-lsa${tag}`, 'Lean switch root', `Solve ${math('\\sqrt{x+3}=x-3')}.`)
const L2 = T(`2026-12-07-lsb${tag}`, 'Lean switch quadratic', `Solve ${math('x^2-5x+6=0')}.`)
const r = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks: [L1, L2] }) })
ok('setup: import', r.ok)
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
await page.route(/\/lean(\?|$)/, async (route) => {
  if (route.request().method() === 'POST') await sleep(4000)
  await route.continue()
})
await page.goto(APP + '/', { waitUntil: 'networkidle' })
const open = async (t) => {
  await page.locator(`#task-list li[data-id="${t.id}"]`).click()
  await page.waitForFunction((x) => document.querySelector('#title')?.value === x, t.title)
  await page.click('#tabbtn-lean')
}
const lean = () => page.locator('#tab-lean').textContent()
await open(L1)
await page.waitForFunction(() => /Lean is ready/.test(document.querySelector('#tab-lean')?.textContent || ''), null, { timeout: 600000 })
await page.click('[data-lean="statement"]')
await page.waitForFunction(() => /Writing the task as a Lean theorem/.test(document.querySelector('#tab-lean').textContent))
await open(L2)
ok('L2 opened while L1 formalises: not busy, its own button free', !/Writing the task as a Lean theorem/.test(await lean()) && !(await page.locator('[data-lean="statement"]').isDisabled()))
await open(L1)
ok('back on L1: still busy', /Writing the task as a Lean theorem/.test(await lean()))
await page.waitForSelector('.lean-statement, .lean-target .error-box', { timeout: 120000 })
const stmt = await page.locator('.lean-code pre').first().textContent().catch(() => '')
ok('L1 gets its statement (the root equation)', /x \+ 3/.test(stmt), stmt.slice(0, 120))
await open(L2)
ok('L2 still has no statement', !(await page.locator('.lean-statement').count()))
ok('no page errors', !errors.length, errors.join(' | '))
await browser.close()
console.log(fails ? `${fails} failed` : 'all passed')
process.exit(fails ? 1 : 0)
