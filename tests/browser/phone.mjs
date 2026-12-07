// The phone layout (iPhone 13): the sidebar toggle, the task list and the editor; desktop has no toggle.
// URL (default the local Worker).
import { createRequire } from 'node:module'
import { OUT } from './lib.mjs'
const { chromium, devices } = createRequire(import.meta.url)('playwright')
const URL = process.env.URL || 'http://localhost:8787/'
const b = await chromium.launch()
const errs = []
const ctx = await b.newContext({ ...devices['iPhone 13'] })
await ctx.route('https://accounts.google.com/gsi/client**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: 'window.google={accounts:{id:{initialize(){},prompt(){},renderButton(){}},oauth2:{}}}' }))
const p = await ctx.newPage()
p.on('pageerror', (e) => errs.push(e.message))
await p.goto(URL)
await p.waitForSelector('#task-list li')
const vis = (s) => p.locator(s).isVisible()
console.log('phone, start: toggle', await p.locator('#sidebar-toggle').innerText(), '| list visible', await vis('#task-list'))
await p.screenshot({ path: `${OUT}/phone-1-list.png` })
if (await p.locator('#task-list li[data-id]').count()) {
  await p.locator('#task-list li[data-id]').first().click()
  await p.waitForSelector('#editor-view:not(.hidden)')
  await p.waitForTimeout(300)
  console.log('phone, task open: toggle', await p.locator('#sidebar-toggle').innerText(), '| list visible', await vis('#task-list'), '| editor visible', await vis('#editor-view'))
  await p.screenshot({ path: `${OUT}/phone-2-task.png` })
  await p.click('#sidebar-toggle')
  console.log('phone, tapped: toggle', await p.locator('#sidebar-toggle').innerText(), '| list visible', await vis('#task-list'))
}
const d = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
await d.goto(URL)
await d.waitForSelector('#task-list li')
console.log('desktop: toggle visible', await d.locator('#sidebar-toggle').isVisible(), '| list visible', await d.locator('#task-list').isVisible())
console.log('errors', errs)
await b.close()
