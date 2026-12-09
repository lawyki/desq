// The phone layout on desqlab.com as a signed-out visitor: a new task opens the editor (iPhone 13).
import { createRequire } from 'node:module'
import { OUT } from './lib.mjs'
const { chromium, devices } = createRequire(import.meta.url)('playwright')
const b = await chromium.launch()
const ctx = await b.newContext({ ...devices['iPhone 13'] })
const p = await ctx.newPage()
await p.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
const errs = []
p.on('pageerror', (e) => errs.push(e.message))
p.on('dialog', (d) => d.accept())
await p.goto('https://desqlab.com/', { waitUntil: 'networkidle' })
await p.click('#new-task')
await p.waitForSelector('#editor-view:not(.hidden)')
await p.waitForTimeout(500)
console.log('task open: toggle', await p.locator('#sidebar-toggle').innerText(), '| list visible', await p.locator('#task-list').isVisible())
await p.screenshot({ path: `${OUT}/phone-live-task.png` })
await p.click('#sidebar-toggle')
console.log('tapped: toggle', await p.locator('#sidebar-toggle').innerText(), '| list visible', await p.locator('#task-list').isVisible())
await p.click('#delete-task')
await p.waitForTimeout(500)
console.log('after delete: list visible', await p.locator('#task-list').isVisible(), '| errors', errs)
await b.close()
