// The History tab's score chart: one column per grading on a 0 to full-marks scale, heights true to the scores,
// the latest one emphasised and labelled, points or per cent on the axis, the tooltip, the linked row, a column
// that opens its grading, keyboard reach. APP (default the local Worker), NAME.
import { createRequire } from 'node:module'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
let fails = 0
const ok = (n, c, x = '') => {
  if (!c) fails++
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
}
const tag = Math.random().toString(16).slice(2, 6)
const day = (d, h, m) => new Date(Date.UTC(2026, 11, d, h, m)).toISOString()
const G = (pts, max, at, extra = {}) => ({ id: 'g' + Math.random().toString(16).slice(2, 8), at, result: { points: pts, max_points: max, verdict: `Verdict ${pts}`, steps: [] }, answerHtml: 'x', ...extra })
const T = (id, title, gradings, extra = {}) => ({ id: `2026-12-08-${id}${tag}`, title, subject: 'Mathematics (long)', source: '', maxPoints: 12, promptHtml: 'p', promptHtmlFi: '', guidelines: '', answerHtml: 'a', answerText: '', createdAt: day(1, 8, 0), updatedAt: day(8, 10, 0), gradings, lastCheck: null, ...extra })
const ONE = T('hca', 'History one', [G(9, 12, day(8, 9, 30))])
const TWO = T('hcb', 'History two', [G(5, 10, day(8, 9, 41)), G(6, 6, day(8, 9, 52))], { maxPoints: 6 })
const SIX = T('hcc', 'History six', [3, 5, 4, 8, 10, 11].map((p, i) => G(p, 12, day(2 + i, 18, 5))))
const MANY = T('hcd', 'History many', Array.from({ length: 45 }, (_, i) => G(i % 13, 12, day(1, 8, i))))
const r = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks: [ONE, TWO, SIX, MANY] }) })
ok('setup: import', r.ok, String(r.status))

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.goto(APP + '/', { waitUntil: 'networkidle' })
const open = async (t) => {
  await page.locator(`#task-list li[data-id="${t.id}"]`).click()
  await page.waitForFunction((x) => document.querySelector('#title')?.value === x, t.title)
  await page.click('#tabbtn-history')
  await page.waitForSelector('.hchart')
}
const bars = () =>
  page.evaluate(() => {
    const plot = document.querySelector('.hc-plot').getBoundingClientRect()
    return [...document.querySelectorAll('.hc-col')].map((c) => {
      const bar = c.querySelector('.hc-bar').getBoundingClientRect()
      const val = c.querySelector('.hc-val')?.getBoundingClientRect()
      return { pct: (100 * bar.height) / plot.height, width: bar.width, base: bar.bottom - plot.bottom, latest: c.classList.contains('latest'), label: c.querySelector('.hc-val')?.textContent || '', labelAbove: val ? val.bottom <= bar.top : null, bg: getComputedStyle(c.querySelector('.hc-bar')).backgroundColor }
    })
  })
const yTicks = () => page.locator('.hc-y span').allTextContents()
const near = (a, b) => Math.abs(a - b) <= 1.2

await open(ONE)
let b = await bars()
ok('one grading: one column, 9/12 is 75% high, on the baseline', b.length === 1 && near(b[0].pct, 75) && Math.abs(b[0].base) <= 1, JSON.stringify(b))
ok('one grading: its score on top of the column, above the bar', b[0].label === '9/12' && b[0].labelAbove)
ok('the axis in points: 12, 6, 0', JSON.stringify(await yTicks()) === '["12","6","0"]', (await yTicks()).join(','))
ok('the bar is no wider than 24px', b[0].width <= 24.5, String(b[0].width))

await open(TWO)
b = await bars()
ok('5/10 then 6/6: 50% and a full column (the label does not shorten it)', b.length === 2 && near(b[0].pct, 50) && near(b[1].pct, 100), b.map((x) => x.pct.toFixed(1)).join(' '))
ok('the maximum changed, so the axis is in per cent', JSON.stringify(await yTicks()) === '["100%","50%","0%"]', (await yTicks()).join(','))
ok('the latest is emphasised: another colour, labelled 6/6', b[1].latest && !b[0].latest && b[0].bg !== b[1].bg && b[1].label === '6/6' && !b[0].label)
const xs = await page.locator('.hc-x span').allTextContents()
ok('same-day gradings: times under the axis', xs.length === 2 && xs.every((x) => /^\d\d:\d\d$/.test(x)), xs.join(' | '))

await open(SIX)
b = await bars()
ok('six gradings: heights true to the scores', b.every((x, i) => near(x.pct, (100 * [3, 5, 4, 8, 10, 11][i]) / 12)), b.map((x) => x.pct.toFixed(1)).join(' '))
ok('dates at the two ends', (await page.locator('.hc-x span').allTextContents()).join(' | ') === '2 Dec | 7 Dec', (await page.locator('.hc-x span').allTextContents()).join(' | '))
await page.locator('.hc-col').nth(3).hover()
await page.waitForTimeout(200)
const tip = await page.locator('.hc-col').nth(3).evaluate((c) => ({ text: getComputedStyle(c, '::after').content, display: getComputedStyle(c, '::after').display }))
ok('hover: a tooltip with the date and score', /5 Dec 18:05 · 8\/12/.test(tip.text) && tip.display === 'block', JSON.stringify(tip))
ok('hover: the same grading lights up in the list', (await page.locator('.hist.linked').count()) === 1 && /8\/12/.test(await page.locator('.hist.linked').textContent()))
await page.screenshot({ path: `${OUT}/history-chart-${NAME}.png`, clip: await page.locator('#tab-history').boundingBox() })
await page.locator('.hc-col').nth(1).click()
ok('a column opens its grading in the Grade tab', (await page.locator('#tabbtn-grade').getAttribute('aria-selected')) === 'true' && /5\s*\/\s*12/.test(await page.locator('#tab-grade').textContent()))
await page.click('#tabbtn-history')
await page.locator('.hc-col').nth(1).focus()
await page.keyboard.press('Shift+Tab')
const focusTip = await page.locator('.hc-col').first().evaluate((c) => document.activeElement === c && getComputedStyle(c, '::after').display)
ok('keyboard: Tab reaches a column and shows its tooltip', focusTip === 'block', String(focusTip))
ok('the list rows are buttons (keyboard reach)', (await page.locator('#tab-history button.hist').count()) === 6)

await open(MANY)
b = await bars()
const fit = await page.evaluate(() => {
  const plot = document.querySelector('.hc-plot').getBoundingClientRect()
  const cols = [...document.querySelectorAll('.hc-col')]
  const pane = document.querySelector('#tab-history')
  return cols.at(-1).getBoundingClientRect().right <= plot.right + 1 && pane.scrollWidth <= pane.clientWidth + 1
})
ok('45 gradings: the last 40, all inside the plot, no sideways scroll', b.length === 40 && fit, `${b.length} bars, fit ${fit}`)
ok('many columns: no label on top (it would collide)', !b.some((x) => x.label))
ok('no page errors', !errors.length, errors.join(' | '))
await browser.close()
console.log(fails ? `${fails} failed` : 'all passed')
process.exit(fails ? 1 : 0)
