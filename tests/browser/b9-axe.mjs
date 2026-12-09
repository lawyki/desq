// axe audit of the main views in light and dark (B10)
import { createRequire } from 'node:module'
import { AXE } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'http://localhost:5594'
const only = process.env.ONLY
if (!AXE) {
  console.log('SKIP  axe-core is not installed (npm install --no-save axe-core)')
  process.exit(0)
}
const browser = await chromium.launch()
const all = {}
for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: scheme })
  const page = await ctx.newPage()
  await page.goto(APP + '/')
  await page.waitForSelector('#task-list li[data-id]')
  const audit = async (view) => {
    if (only && !view.includes(only)) return
    await page.addScriptTag({ path: AXE }).catch(() => {})
    const r = await page.evaluate(async () => {
      const res = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] }, rules: { 'region': { enabled: false } } })
      return res.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 6).map((n) => `${n.target.join(' ')} :: ${(n.failureSummary || '').split('\n').slice(1, 2).join(' ').slice(0, 160)}`), count: v.nodes.length }))
    })
    for (const v of r) {
      const key = `${v.id}`
      all[key] = all[key] || { help: v.help, impact: v.impact, where: [] }
      all[key].where.push(`${scheme}/${view} (${v.count}): ${v.nodes.join(' | ')}`)
    }
    console.log(`${scheme}/${view}: ${r.length ? r.map((v) => `${v.id}(${v.count})`).join(', ') : 'clean'}`)
  }
  await audit('home')
  await page.click('#task-list li[data-id="2026-12-07-sh01"]')
  await page.waitForTimeout(1200)
  await audit('task')
  await page.click('.tabs [data-tab="grade"], #tabs [data-tab="grade"], button[data-tab="grade"]').catch(() => {})
  await page.waitForTimeout(400)
  await audit('task-grade')
  await page.click('button[data-tab="history"]').catch(() => {})
  await page.waitForTimeout(300)
  await audit('task-history')
  await page.click('button[data-tab="versions"]').catch(() => {})
  await page.waitForTimeout(600)
  await audit('task-versions')
  await page.click('#formula-btn')
  await page.waitForTimeout(1200)
  await audit('formulas')
  await page.click('#fs-close')
  await page.click('#task-list li.set-head[data-set="2026-12-07-shs1"]')
  await page.waitForTimeout(800)
  await audit('set')
  await page.click('#print-set')
  await page.waitForTimeout(400)
  await audit('print-dialog')
  await page.click('#print-cancel')
  await page.click('#review-link')
  await page.waitForTimeout(600)
  await audit('review')
  await page.click('#progress-link')
  await page.waitForTimeout(600)
  await audit('progress')
  await page.click('#trash-link')
  await page.waitForTimeout(600)
  await audit('trash')
  await page.goto(APP + '/#search')
  await page.waitForTimeout(800)
  await page.fill('#content-search', 'extremes').catch(() => {})
  await page.waitForTimeout(800)
  await audit('search')
  await page.keyboard.press('Control+k')
  await page.waitForTimeout(400)
  await audit('palette')
  await page.keyboard.press('Escape')
  await page.hover('#home-link') // the space switch opens from the logo
  await page.waitForSelector('#brand-menu.open')
  await page.click('#spaces button[data-space="physics"]')
  await page.waitForTimeout(400)
  await audit('physics-empty')
  await ctx.close()
}
await browser.close()
console.log('\n==== by rule')
for (const [id, v] of Object.entries(all)) {
  console.log(`\n${id} [${v.impact}] ${v.help}`)
  for (const w of v.where.slice(0, 8)) console.log('  ' + w.slice(0, 600))
}
