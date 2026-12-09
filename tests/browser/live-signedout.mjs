// desqlab.com as a signed-out visitor, plus the new routes and assets, after the Drive sync deploy.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const SITE = 'https://desqlab.com'
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond), extra })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}

// ---- routes and assets
const get = (path, init) => fetch(SITE + path, { cache: 'no-store', ...init })
const app = await (await get('/app.js')).text()
const expectCommit = process.env.EXPECT || ''
ok('deployed app.js is the sync version', app.includes('Sync with Google Drive') && app.includes("import('./drivesync.js')") && !app.includes('Back up to Google Drive'))
for (const f of ['/drivesync.js', '/mdconv.js']) {
  const r = await get(f)
  ok(`${f} is served as JavaScript`, r.status === 200 && /javascript/.test(r.headers.get('content-type') || ''), `${r.status} ${r.headers.get('content-type')}`)
}
const pkg = await get('/package.json')
ok('public/package.json is not deployed', pkg.status !== 200 || !(await pkg.text()).includes('"type":"module"'), String(pkg.status))
for (const [method, path] of [['GET', '/api/drive/sync-state'], ['PUT', '/api/drive/sync-state'], ['PUT', '/api/tasks/2026-12-02-fa24a9/drive-conflict'], ['GET', '/api/drive'], ['GET', '/api/export']]) {
  const r = await get(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'PUT' ? '{}' : undefined })
  ok(`${method} ${path} refuses a signed-out visitor`, r.status === 401, String(r.status))
}
const privacy = await (await get('/privacy.html')).text()
ok('privacy page describes the sync and the read-only permission', privacy.includes('Sync with Google Drive') && privacy.includes('drive.readonly') && privacy.includes('Desq/Trash'))
ok('no em dashes in the new UI text', !/—/.test(privacy) && !/—/.test((await (await get('/index.html')).text())))

// ---- the page, signed out
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1300, height: 850 } })
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
const errors = []
const driveRequests = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('request', (r) => {
  const u = r.url()
  if (/googleapis\.com\/(drive|upload)/.test(u) || /\/api\/drive/.test(u) || /drivesync\.js/.test(u)) driveRequests.push(u)
})
page.on('dialog', (d) => d.accept())
await page.goto(SITE + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#signin-box:not(.hidden)')
ok('signed out: sign-in box shown, with the new wording', (await page.locator('#signin-text').innerText()).includes('sync them with Google Drive'))
ok('signed out: no Drive sync in the sidebar', await page.locator('#drive').evaluate((el) => el.classList.contains('hidden') && !el.textContent.trim()))
ok('signed out: no Open from Drive button', await page.locator('#drive-open').evaluate((el) => el.classList.contains('hidden')))
// a task in the browser (IndexedDB), edited and closed
await page.click('#new-task')
await page.waitForSelector('#editor-view:not(.hidden)')
await page.locator('#title').fill('Live check, signed out')
await page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
await page.waitForTimeout(1500)
ok('signed out: a new task saves in the browser', (await page.locator('#task-list').innerText()).includes('Live check, signed out'))
ok('signed out: no conflict banner', await page.locator('#drive-conflict').evaluate((el) => el.classList.contains('hidden')))
await page.screenshot({ path: `${OUT}/live-signedout.png` })
// clean up: the delete button moves it to the browser's trash
await page.click('#delete-task')
await page.waitForTimeout(500)
ok('signed out: no Drive requests and the sync code is never loaded', driveRequests.length === 0, driveRequests.join(' '))
ok('signed out: no errors in the page', errors.length === 0, errors.join(' | '))
await browser.close()
fs.writeFileSync(`${OUT}/results-live-signedout.json`, JSON.stringify(results, null, 2))
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`)
