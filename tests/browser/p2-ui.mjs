// Drive sync phase 2 in the real app (wrangler dev with wrangler-p2.jsonc): connect once with the code client,
// tokens from the Worker after reloads, a dead token replaced, the lock, the scheduled pass while no tab is open,
// a sleeping tab refreshed, a withdrawn permission, Disconnect and Connect again.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { FakeDrive } from '../../test/fakedrive.mjs'
import { startGoogle } from './mocks/google.mjs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = 'http://localhost:8787'
const SHOTS = `${OUT}/shots-p2`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const call = async (method, path, body) => {
  const r = await fetch(APP + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, data: await r.json().catch(() => null) }
}
const api = async (...a) => (await call(...a)).data

const drive = new FakeDrive({ canRead: true })
const { g, close } = await startGoogle(drive)
g.dead = new Set()
const now = new Date().toISOString()
await api('POST', '/api/import', {
  tasks: [
    { id: '2026-12-07-bbbb01', title: 'Phase two task', subject: 'Mathematics (long)', source: '', maxPoints: 6, promptHtml: 'Solve 3x = 9.', promptHtmlFi: '', guidelines: '', answerHtml: 'x = 3', answerText: 'x = 3', createdAt: now, updatedAt: now },
  ],
})

const GIS = `
window.google = { accounts: {
  id: { initialize() {}, prompt() {}, renderButton() {}, disableAutoSelect() {}, cancel() {} },
  oauth2: {
    initTokenClient(cfg) {
      return { requestAccessToken() { window.__tokenRequests = (window.__tokenRequests || 0) + 1 } }
    },
    initCodeClient(cfg) {
      return { requestCode() {
        window.__codeRequests = (window.__codeRequests || 0) + 1
        window.__codeCfg = { scope: cfg.scope, ux: cfg.ux_mode, inc: cfg.include_granted_scopes, hint: cfg.login_hint }
        const before = JSON.parse(localStorage.getItem('fakeGranted') || '[]')
        const all = [...new Set([...before, ...cfg.scope.split(' ')])]
        localStorage.setItem('fakeGranted', JSON.stringify(all))
        window.__fakeCode(all.join(' ')).then((code) => cfg.callback({ code, scope: all.join(' ') }))
      } }
    },
    hasGrantedAllScopes(r, ...s) { return s.every((x) => (r.scope || '').split(' ').includes(x)) },
    revoke() {},
  },
} }`

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
await ctx.exposeBinding('__fakeCode', (_src, scope) => g.code(scope))
await ctx.route('https://accounts.google.com/gsi/client**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: GIS }))
let browserDriveCalls = 0
await ctx.route('https://www.googleapis.com/**', async (route) => {
  const req = route.request()
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS' }
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
  const auth = req.headers().authorization || ''
  if (!/^Bearer fake-/.test(auth) || g.dead.has(auth.slice(7)) || g.withdrawn) return route.fulfill({ status: 401, headers: cors, body: '{"error":"invalid token"}' })
  browserDriveCalls++
  const buf = req.postDataBuffer()
  const ct = req.headers()['content-type'] || ''
  let body
  if (buf) {
    if (ct.startsWith('multipart/')) body = await new Request(req.url(), { method: 'POST', headers: { 'content-type': ct }, body: buf }).formData()
    else if (ct.includes('json')) body = buf.toString('utf8')
    else body = new Uint8Array(buf)
  }
  const res = await drive.fetch(req.url(), { method: req.method(), body })
  await route.fulfill({ status: res.status, headers: { ...cors, 'content-type': res.headers.get('content-type') || 'application/octet-stream' }, body: Buffer.from(await res.arrayBuffer()) })
})
const pageErrors = []
const dialogs = []
async function open() {
  const page = await ctx.newPage()
  page.on('pageerror', (e) => pageErrors.push(e.message))
  page.on('dialog', (d) => {
    dialogs.push(d.message())
    d.accept()
  })
  await page.goto(APP + '/', { waitUntil: 'networkidle' })
  return page
}
// the Drive lines sit on the Connections page (maybe hidden): one per line, and pressed where they are
const sidebar = (page) => page.$$eval('#drive > div', (ds) => ds.map((d) => d.textContent.trim()).join('\n'))
const driveClick = (page, sel) => page.locator(sel).first().dispatchEvent('click')
const idle = (page, ms = 20000) => page.waitForFunction(() => !/Syncing|Setting up/.test(document.querySelector('#drive')?.textContent || ''), null, { timeout: ms })
const codeRequests = (page) => page.evaluate(() => window.__codeRequests || 0)
const tokenRequests = (page) => page.evaluate(() => window.__tokenRequests || 0)
async function cron() {
  await fetch(APP + '/__scheduled?cron=*/10+*+*+*+*')
  await sleep(1500)
  for (let i = 0; i < 30; i++) {
    const l = await call('POST', '/api/drive/lock', { holder: 'probe' })
    if (l.status === 200) {
      await call('POST', '/api/drive/lock', { holder: 'probe', release: true })
      return
    }
    await sleep(500)
  }
}
const ageLastSync = async (min) => {
  const s = await api('GET', '/api/drive/sync-state')
  await call('PUT', '/api/drive/sync-state', { ...s, lastSync: new Date(Date.now() - min * 60_000).toISOString() })
}

try {
  // 1. connect once
  let page = await open()
  await page.waitForSelector('#drive:not(.hidden)', { state: 'attached' })
  ok('signed in, not connected: "Sync with Google Drive"', /Sync with Google Drive/.test(await sidebar(page)))
  await driveClick(page, '#drive a[data-drive="setup"]')
  await page.waitForFunction(() => /synced/.test(document.querySelector('#drive').textContent), null, { timeout: 30000 })
  await idle(page)
  const cfgCode = await page.evaluate(() => window.__codeCfg)
  ok('connect: the Google code client (popup), not the token client', (await codeRequests(page)) === 1 && (await tokenRequests(page)) === 0 && cfgCode.ux === 'popup' && cfgCode.inc === true, JSON.stringify(cfgCode))
  ok('connect: asks only for drive.file', cfgCode.scope === 'https://www.googleapis.com/auth/drive.file')
  const s1 = await api('GET', '/api/drive/sync-state')
  const math = s1.subfolders?.Mathematics
  const file = () => drive.children(math).find((f) => f.name.includes('Phase two task'))
  ok('the Desq folder is made and the first pass writes the task file', s1.folderId && file(), file()?.name)
  ok('the sidebar has "Disconnect", no "sign in again"', /Disconnect/.test(await sidebar(page)) && !/sign in again|connect again/i.test(await sidebar(page)), await sidebar(page))
  ok('the state: last pass by the browser', s1.lastPassBy === 'browser')
  await page.screenshot({ path: `${SHOTS}/connected.png` })

  // 2. reload: syncing goes on with no Google window
  await page.reload({ waitUntil: 'networkidle' })
  await idle(page)
  await driveClick(page, '#drive a[data-drive="sync"]')
  await sleep(500)
  await idle(page)
  ok('after a reload: no "sign in again", and "Sync now" opens no Google window', !/sign in again|connect again/i.test(await sidebar(page)) && (await codeRequests(page)) === 0 && (await tokenRequests(page)) === 0, await sidebar(page))
  drive.userEdit(file().id, drive.text(file().id).replace('x = 3', 'x = 3, checked'))
  await driveClick(page, '#drive a[data-drive="sync"]')
  await sleep(500)
  await idle(page)
  ok('a Drive edit comes in through "Sync now" with the Worker\'s token', /checked/.test((await api('GET', '/api/tasks/2026-12-07-bbbb01')).answerText))

  // 3. the access token dies early: one fresh token from the Worker, the pass goes through
  const usedTokens = new Set()
  ctx.on('request', (r) => {
    const a = r.headers().authorization || ''
    if (r.url().startsWith('https://www.googleapis.com') && a.startsWith('Bearer fake-')) usedTokens.add(a.slice(7))
  })
  drive.userEdit(file().id, drive.text(file().id).replace('Solve 3x = 9.', 'Solve 3x = 9 (after a dead token).'))
  // the next call tells which token the tab holds; kill it
  await driveClick(page, '#drive a[data-drive="sync"]')
  await sleep(300)
  await idle(page)
  for (const t of usedTokens) g.dead.add(t)
  drive.userEdit(file().id, drive.text(file().id).replace('(after a dead token)', '(after a dead token, really)'))
  await driveClick(page, '#drive a[data-drive="sync"]')
  await sleep(800)
  await idle(page)
  await sleep(1500)
  await idle(page)
  ok('a dead access token: the tab gets a fresh one and syncs, no window', /really/.test((await api('GET', '/api/tasks/2026-12-07-bbbb01')).promptHtml) && (await codeRequests(page)) === 0 && !/connect again|sign in again/i.test(await sidebar(page)), await sidebar(page))

  // 4. another pass holds the lock: no error, it waits
  await call('POST', '/api/drive/lock', { holder: 'other-device' })
  const before4 = (await api('GET', '/api/drive/sync-state')).lastSync
  await driveClick(page, '#drive a[data-drive="sync"]')
  await sleep(1000)
  await idle(page)
  ok('lock held elsewhere: the tab waits quietly', (await api('GET', '/api/drive/sync-state')).lastSync === before4 && !/Drive: /.test((await sidebar(page)).replace(/^Drive ·.*$/m, '')), await sidebar(page))
  await call('POST', '/api/drive/lock', { holder: 'other-device', release: true })

  // 5. no tab open: the scheduled pass brings a Drive edit in, right away (the closing tab told the Worker)
  await driveClick(page, '#drive a[data-drive="sync"]')
  await sleep(500)
  await idle(page)
  ok('just synced by the tab', (await api('GET', '/api/drive/sync-state')).lastPassBy === 'browser')
  await page.close({ runBeforeUnload: true })
  await sleep(1000)
  ok('the closing tab tells the Worker', (await api('GET', '/api/drive/sync-state')).lastPassBy === 'closed tab')
  drive.userEdit(file().id, drive.text(file().id).replace('Phase two task', 'Phase two task, edited with no tab'))
  await cron()
  const t5 = await api('GET', '/api/tasks/2026-12-07-bbbb01')
  ok('no tab open: the scheduled pass brings the Drive edit in', t5.title === 'Phase two task, edited with no tab', t5.title)
  ok('the state: last pass by the server', (await api('GET', '/api/drive/sync-state')).lastPassBy === 'server')
  page = await open()
  await idle(page)
  ok('opening Desq afterwards: the change is there, no window, no "sign in again"', (await page.locator('#task-list').innerText()).includes('edited with no tab') && (await codeRequests(page)) === 0 && !/sign in again|connect again/i.test(await sidebar(page)))

  // 6. a tab that slept: the open task is refreshed when it wakes
  await page.click('#task-list >> text=edited with no tab')
  await page.waitForFunction(() => document.querySelector('#title')?.value.includes('edited with no tab'))
  drive.userEdit(file().id, drive.text(file().id).replace('Phase two task, edited with no tab', 'Phase two task, edited while asleep'))
  await ageLastSync(8)
  await cron()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForFunction(() => document.querySelector('#title').value.includes('asleep'), null, { timeout: 10000 }).catch(() => {})
  ok('a sleeping tab wakes: the open task shows the server pass\'s change', (await page.locator('#title').inputValue()).includes('edited while asleep'), await page.locator('#title').inputValue())

  // 7. the permission is withdrawn in the Google Account: "Drive: connect again", one click fixes it
  g.withdrawn = true
  for (const t of usedTokens) g.dead.add(t)
  await page.reload({ waitUntil: 'networkidle' })
  await idle(page)
  ok('withdrawn: the sidebar says "Drive: connect again"', /Drive: connect again/.test(await sidebar(page)), await sidebar(page))
  g.withdrawn = false
  await driveClick(page, '#drive a:has-text("Drive: connect again")')
  await page.waitForFunction(() => /Disconnect/.test(document.querySelector('#drive').textContent), null, { timeout: 20000 })
  await idle(page)
  ok('one click: the code client again, connected, syncing', (await codeRequests(page)) === 1 && /synced/.test(await sidebar(page)) && (await api('GET', '/api/config')).driveConnected === true)

  // 8. Disconnect, then Connect again
  const nRevoked = g.revoked.length
  await driveClick(page, '#drive a[data-drive="disconnect"]')
  await page.waitForFunction(() => /disconnected/.test(document.querySelector('#drive').textContent), null, { timeout: 10000 })
  ok('Disconnect asks first', dialogs.some((d) => /Disconnect Google Drive\?/.test(d)))
  ok('Disconnect: revoked at Google, not connected, the files stay', g.revoked.length === nRevoked + 1 && (await api('GET', '/api/config')).driveConnected === false && file())
  ok('the sidebar: "Drive · disconnected · Connect again"', /disconnected · Connect again/.test(await sidebar(page)), await sidebar(page))
  await page.reload({ waitUntil: 'networkidle' })
  await idle(page)
  ok('after a reload it stays disconnected, nothing asked', /disconnected/.test(await sidebar(page)) && (await codeRequests(page)) === 0)
  const calls8 = g.driveCalls
  await ageLastSync(8)
  await cron()
  ok('disconnected: the scheduled pass leaves Drive alone', g.driveCalls === calls8)
  await driveClick(page, '#drive a:has-text("Connect again")')
  await page.waitForFunction(() => /Disconnect/.test(document.querySelector('#drive').textContent), null, { timeout: 20000 })
  await idle(page)
  const s8 = await api('GET', '/api/drive/sync-state')
  ok('Connect again: the same Desq folder, syncing again', s8.folderId === s1.folderId && !s8.disconnected && /synced/.test(await sidebar(page)))
  await page.screenshot({ path: `${SHOTS}/reconnected.png` })

  // 9. phone width
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${SHOTS}/phone.png` })
  ok('no errors in the page', pageErrors.length === 0, pageErrors.join(' | '))
  ok('no em dashes in the sidebar', !/—/.test(await sidebar(page)))
} finally {
  await browser.close()
  close()
}
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
