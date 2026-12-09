// screenshots of the main views in light and dark, for a look
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'http://localhost:5594'
const SHOTS = `${OUT}/shots-b9`
fs.mkdirSync(SHOTS, { recursive: true })
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString()
const img = (tex) => `<img src="/math.svg?latex=${encodeURIComponent(tex)}" alt="${tex}">`
const T = (id, title, extra = {}) => ({ id, title, subject: 'Mathematics (long)', source: 'K2025 5', maxPoints: 12, promptHtml: `<p>Find the extremes of ${img('f(x)=x^3-3x')}</p>`, promptHtmlFi: '', guidelines: '', answerHtml: `<p>Derivative ${img("f'(x)=3x^2-3")} zero at x = 1.</p>`, answerText: '', createdAt: ago(3), updatedAt: ago(1), gradings: [], lastCheck: null, ...extra })
const tasks = [T('2026-12-07-sh01', 'Extreme values', { setId: '2026-12-07-shs1' }), T('2026-12-07-sh02', 'Tangent line', { setId: '2026-12-07-shs1' }), T('2026-12-07-sh03', 'Loose task'), T('2026-12-07-sh04', 'Uni limit', { setId: '2026-12-07-shs2' })]
const sets = [
  { id: '2026-12-07-shs1', title: 'MAA06 session', subject: 'Mathematics (long)', course: 'MAA06', mode: 'practice', taskIds: ['2026-12-07-sh01', '2026-12-07-sh02'], createdAt: ago(3), updatedAt: ago(3), exam: null },
  { id: '2026-12-07-shs2', title: 'Analysis I', subject: 'Mathematics (long)', course: 'UNI', mode: 'practice', tier: 'purple', taskIds: ['2026-12-07-sh04'], createdAt: ago(3), updatedAt: ago(3), exam: null },
]
await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks, sets }) })
const browser = await chromium.launch()
for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: scheme })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log('pageerror', e.message))
  await page.goto(APP + '/')
  await page.waitForSelector('#task-list li[data-id]')
  console.log(scheme, 'theme =', await page.evaluate(() => document.documentElement.dataset.theme))
  await page.screenshot({ path: `${SHOTS}/${scheme}-home.png` })
  await page.click('#task-list li[data-id="2026-12-07-sh01"]')
  await page.waitForTimeout(1500)
  await page.screenshot({ path: `${SHOTS}/${scheme}-task.png` })
  await page.click('#grade-btn').catch(() => {})
  await page.waitForTimeout(2500)
  await page.screenshot({ path: `${SHOTS}/${scheme}-graded.png` })
  await page.keyboard.press('f')
  await page.waitForTimeout(1500)
  await page.screenshot({ path: `${SHOTS}/${scheme}-formulas.png` })
  await page.keyboard.press('f')
  await page.click('#task-list li.set-head[data-set="2026-12-07-shs2"]')
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${SHOTS}/${scheme}-purple.png` })
  await page.click('#task-list li.set-head[data-set="2026-12-07-shs1"]')
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${SHOTS}/${scheme}-set.png` })
  await page.hover('#home-link') // the space switch opens from the logo
  await page.waitForSelector('#brand-menu.open')
  await page.click('#spaces button[data-space="physics"]')
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${SHOTS}/${scheme}-physics-empty.png` })
  await ctx.close()
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true })
  const pp = await phone.newPage()
  await pp.goto(APP + '/#task/2026-12-07-sh01')
  await pp.waitForTimeout(2000)
  await pp.screenshot({ path: `${SHOTS}/${scheme}-phone-task.png` })
  await phone.close()
}
await browser.close()
