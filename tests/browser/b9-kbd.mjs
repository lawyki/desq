// clickable things that a keyboard cannot reach: cursor:pointer, not focusable, no focusable ancestor
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'http://localhost:5594'
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
await page.goto(APP + '/')
await page.waitForSelector('#task-list li[data-id]')
const scan = async (view) => {
  const r = await page.evaluate(() => {
    const focusable = (el) => el.matches('a[href], button, input, select, textarea, summary, label, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]')
    const out = new Set()
    for (const el of document.querySelectorAll('body *')) {
      if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue
      if (getComputedStyle(el).cursor !== 'pointer') continue
      let ok = false
      for (let a = el; a && a !== document.body; a = a.parentElement) if (focusable(a)) { ok = true; break }
      if (el.closest('.rich-text-editor-toolbar-root, .rich-text-editor, .math-editor')) continue
      if (!ok) out.add(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${[...el.classList].join('.')} "${(el.textContent || '').trim().slice(0, 30)}"`)
    }
    return [...out]
  })
  console.log(`${view}: ${r.length ? '\n  ' + r.join('\n  ') : 'ok'}`)
}
await scan('home')
await page.click('#task-list li[data-id="2026-12-07-sh01"]')
await page.waitForTimeout(1200)
await scan('task')
await page.click('button[data-tab="history"]')
await page.waitForTimeout(300)
await scan('task-history')
await page.click('button[data-tab="versions"]')
await page.waitForTimeout(600)
await scan('task-versions')
await page.click('#formula-btn')
await page.waitForTimeout(1000)
await scan('formulas')
await page.click('#fs-close')
await page.click('#task-list li.set-head[data-set="2026-12-07-shs1"]')
await page.waitForTimeout(600)
await scan('set')
for (const v of ['review', 'progress', 'trash']) {
  await page.click(`#${v}-link`)
  await page.waitForTimeout(600)
  await scan(v)
}
await page.goto(APP + '/#search')
await page.waitForTimeout(600)
await page.fill('#content-search', 'extremes')
await page.waitForTimeout(800)
await scan('search')
await browser.close()
