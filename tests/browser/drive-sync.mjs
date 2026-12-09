// End-to-end check of the Drive sync in the real app (local wrangler dev on :8787), with a fake Google sign-in
// (GIS token client) and a fake Google Drive (test/fakedrive.mjs) answering https://www.googleapis.com.
import { createRequire } from 'node:module'
import { OUT, REPO } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
import fs from 'node:fs'
import { FakeDrive, FOLDER } from '../../test/fakedrive.mjs'
import { taskToMd, parseTaskMd } from '../../public/mdconv.js'

const APP = 'http://localhost:8787' // the Worker (local wrangler dev)
// LIVE=1: the page and its scripts come from desqlab.com (the deployed front end); its /api and /images
// calls go to the local Worker, since the live one needs a real Google sign-in
const LIVE = process.env.LIVE === '1'
const PAGE = LIVE ? 'https://desqlab.com' : APP
const SHOTS = `${OUT}/shots${LIVE ? '-live' : ''}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond), extra })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const api = async (method, path, body) => {
  const r = await fetch(APP + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  return r.json()
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- seed the notebook
const formula = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex.replace(/"/g, '&quot;')}">`
const now = new Date().toISOString()
const seed = [
  {
    id: '2026-12-04-c0ffee', title: 'Extreme values of a cubic', subject: 'Mathematics (long)', source: 'K2025 task 5', maxPoints: 12,
    promptHtml: `Find the extreme values of ${formula('f(x)=x^3-3x+1')} on ${formula('[-2,2]')}.`, promptHtmlFi: '', guidelines: '2 p: derivative correct.',
    answerHtml: `${formula("f'(x)=3x^2-3")}<br>Zeros at ${formula('x=\\pm 1')}.`, answerText: '', createdAt: now, updatedAt: now,
    lastCheck: { at: now, results: [{ status: 'ok' }, { status: 'error' }] },
    gradings: [{ at: now, result: { points: 10, max_points: 12, verdict: 'Mostly right.' } }],
  },
  {
    id: '2026-12-04-beef01', title: 'Projectile range', subject: 'Physics', source: '', maxPoints: 6,
    promptHtml: 'A ball is thrown at 20 m/s at 30 degrees. How far does it go?', promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', createdAt: now, updatedAt: now,
  },
  {
    id: '2026-12-04-dead02', title: 'Rate of reaction', subject: 'Chemistry', source: '', maxPoints: 12,
    promptHtml: 'Explain the rate law.', promptHtmlFi: '', guidelines: '', answerHtml: 'First order.', answerText: 'First order.', createdAt: now, updatedAt: now,
  },
  ...JSON.parse(fs.readFileSync(`${REPO}/test/fixtures/real-tasks.json`, 'utf8')).tasks.map((t) => ({ createdAt: now, ...t })),
]
await api('POST', '/api/import', { tasks: seed })
// this user had the old one-way backup
await api('PUT', '/api/drive', { folderId: 'old-backup-folder', folderName: 'Desq backup', lastSync: now })

// ---- the fake Drive: the user has a folder "study" with a subfolder in My Drive, made by themselves
const drive = new FakeDrive({ canRead: true })
drive.pageSize = 100
const study = drive.add({ name: 'study', parent: 'root', mimeType: FOLDER, app: false })
drive.add({ name: 'stem', parent: study.id, mimeType: FOLDER, app: false })
drive.userAdd('root', 'notes.txt', 'not a folder', 'text/plain')
let grantRead = true // what the user allows on the Google consent screen

const GIS = `
window.google = { accounts: {
  id: { initialize() {}, prompt() {}, renderButton() {}, disableAutoSelect() {}, cancel() {} },
  oauth2: {
    initTokenClient(cfg) {
      return { requestAccessToken() {
        window.__tokenRequests = (window.__tokenRequests || 0) + 1
        window.__requested = (window.__requested || []).concat([cfg.scope])
        // like Google: the scopes granted before come back too (include_granted_scopes)
        const before = JSON.parse(localStorage.getItem('fakeGranted') || '[]')
        const asked = cfg.scope.split(' ').filter((s) => window.__grantRead !== false || !s.endsWith('drive.readonly'))
        const all = [...new Set([...before, ...asked])]
        localStorage.setItem('fakeGranted', JSON.stringify(all))
        setTimeout(() => cfg.callback({ access_token: 'fake-' + Date.now(), expires_in: 3600, scope: all.join(' ') }), 20)
      } }
    },
    hasGrantedAllScopes(r, ...s) { return s.every((x) => (r.scope || '').split(' ').includes(x)) },
    revoke() {},
  },
} }`

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
const page = await ctx.newPage()
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
page.on('dialog', (d) => d.accept())
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(e.message))
const failedUrls = new Map()
page.on('response', (r) => {
  if (r.status() >= 400) {
    const u = new URL(r.url())
    const key = `${r.status()} ${u.pathname}`
    failedUrls.set(key, (failedUrls.get(key) || 0) + 1)
  }
})
page.on('console', (m) => {
  if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push('console: ' + m.text())
})
await ctx.route('https://accounts.google.com/gsi/client**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: GIS }))
let driveCalls = 0
await ctx.route('https://www.googleapis.com/**', async (route) => {
  const req = route.request()
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS' }
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
  if (!/^Bearer fake-/.test(req.headers().authorization || '')) return route.fulfill({ status: 401, headers: cors, body: '{"error":"no token"}' })
  driveCalls++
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
if (LIVE) {
  await ctx.route(/^https:\/\/desq\.lwyki\.com\/(api|images)\//, async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    const res = await fetch(APP + u.pathname + u.search, { method: req.method(), headers: req.headers()['content-type'] ? { 'content-type': req.headers()['content-type'] } : {}, body: req.postDataBuffer() || undefined })
    await route.fulfill({ status: res.status, headers: { 'content-type': res.headers.get('content-type') || 'application/json' }, body: Buffer.from(await res.arrayBuffer()) })
  })
}
// the Claude call behind Inbox PDFs is not available locally: stand in for /api/drive-import with a plain task
const imports = []
await ctx.route('**/api/drive-import', async (route) => {
  const body = JSON.parse(route.request().postData())
  imports.push(body.file.name)
  const t = await api('POST', '/api/tasks', { title: `From ${body.file.name}`, subject: 'Mathematics (long)', promptHtml: 'Imported task' })
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ found: 1, created: [{ id: t.id, title: t.title }], skipped: 0 }) })
})

// the Drive lines, one per line (they sit on the Connections page, which may be hidden: innerText would join them)
const sidebar = () => page.$$eval('#drive > div', (ds) => ds.map((d) => d.textContent.trim()).join('\n'))
// the Drive lines live on the Connections page now; the checks press them where they are, so the open task stays open
const driveClick = async (p, sel) => {
  await p.waitForSelector(sel, { state: 'attached' })
  await p.evaluate((s) => document.querySelector(s).click(), sel)
}
const waitIdle = async () => {
  await page.waitForFunction(() => !document.querySelector('#drive').textContent.includes('Syncing') && !document.querySelector('#drive').textContent.includes('Setting up'), null, { timeout: 30000 })
}
const syncNow = async () => {
  await driveClick(page, '#drive a[data-drive="sync"]')
  await sleep(100)
  await waitIdle()
}
const state = () => api('GET', '/api/drive/sync-state')
const fileOf = async (id) => drive.files.get((await state()).files[id].fileId)
const shot = (name) => page.screenshot({ path: `${SHOTS}/${name}.png` })

try {
  // ---------------- signed in, not set up
  await page.goto(PAGE + '/')
  if (LIVE) {
    const live = await page.evaluate(async () => (await (await fetch('/drivesync.js', { cache: 'no-store' })).text()).length)
    ok('LIVE: the page runs the deployed front end', live > 1000 && (await page.evaluate(() => location.host)) === 'desqlab.com', `drivesync.js ${live} bytes`)
  }
  await page.waitForSelector('#task-list li[data-id]')
  await page.waitForFunction(() => document.querySelector('#drive').textContent.trim().length > 0)
  ok('sidebar before setup says "Sync with Google Drive"', (await sidebar()).trim() === 'Sync with Google Drive', await sidebar())

  // ---------------- a new user: setup asks only for drive.file (no "unverified app" warning), Desq/ goes to My Drive
  {
    const fresh = await ctx.newPage()
    await fresh.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
    await fresh.goto(PAGE + '/')
    await fresh.evaluate(() => localStorage.removeItem('fakeGranted'))
    await fresh.waitForFunction(() => document.querySelector('#drive').textContent.includes('Sync with Google Drive'))
    await driveClick(fresh, '#drive a[data-drive="setup"]')
    await fresh.waitForFunction(() => document.querySelector('#drive').textContent.includes('Drive · synced'), null, { timeout: 30000 })
    const asked = await fresh.evaluate(() => window.__requested)
    const s0 = await state()
    ok('new user: setup asks only for drive.file', asked.length === 1 && !asked[0].includes('drive.readonly'), asked.join(' | '))
    ok('new user: no folder picker, the Desq folder goes to My Drive', (await fresh.locator('#drive-browser').evaluate((el) => el.classList.contains('hidden'))) && drive.files.get(s0.folderId)?.parents[0] === 'root')
    ok('new user: told the folder is in My Drive and can be moved', (await fresh.locator('#drive').innerText()).includes('The Desq folder is in My Drive. You can move it anywhere in Drive; syncing keeps working.'))
    await fresh.close()
    // start over for the owner-like run below
    await api('PUT', '/api/drive/sync-state', {})
  }
  await page.reload()
  await page.waitForFunction(() => document.querySelector('#drive').textContent.includes('Sync with Google Drive'))

  // ---------------- read permission given before (Open from Drive): pick a folder. Drive refuses one inside "study",
  // so Desq falls back to My Drive
  await page.evaluate(() => localStorage.setItem('fakeGranted', JSON.stringify(['https://www.googleapis.com/auth/drive.readonly'])))
  await driveClick(page, '#drive a[data-drive="setup"]')
  await page.waitForSelector('#drive-browser:not(.hidden)')
  await page.waitForSelector('#drive-list li.d-folder')
  ok('folder picker opens with its own title', (await page.locator('#drive-browser-title').innerText()) === 'Where should the Desq folder go?')
  const pickItems = await page.locator('#drive-list li').allInnerTexts()
  ok('folder picker lists folders only', pickItems.length === (await page.locator('#drive-list li.d-folder').count()) && pickItems.some((t) => t.includes('study')) && !pickItems.some((t) => t.includes('notes.txt')), JSON.stringify(pickItems))
  await page.click('#drive-list li.d-folder[data-name="study"]')
  await page.waitForFunction(() => document.querySelector('#drive-crumbs').textContent.includes('study'))
  await page.waitForSelector('#drive-list li.d-folder[data-name="stem"]')
  await shot('01-picker')
  await page.click('#drive-pick-here')
  await waitIdle()
  await shot('02-after-setup')
  let st = await state()
  const root = drive.files.get(st.folderId)
  ok('Desq folder made (in My Drive after the refusal in "study")', root && root.name === 'Desq' && root.parents[0] === 'root', root && root.parents.join())
  ok('the fallback is explained once', (await sidebar()).includes('did not let Desq make a folder in “study”'), await sidebar())
  const subNames = drive.children(st.folderId).map((f) => f.name).sort()
  ok('subfolders made', JSON.stringify(subNames) === JSON.stringify(['Inbox', 'Mathematics', 'Other', 'Physics', 'Trash', 'data', 'images']), subNames.join())
  const line = (await sidebar()).split('\n')[0]
  ok('sidebar: "Google Drive · synced HH:MM · Sync now · Open folder"', /^Google Drive · synced \d\d:\d\d · Sync now · Open folder$/.test(line), line)
  const mathFiles = drive.children(st.subfolders.Mathematics).map((f) => f.name).sort()
  ok('one .md per task in the subject folders', mathFiles.length === 3 && drive.children(st.subfolders.Physics).length === 1 && drive.children(st.subfolders.Other).length === 1, mathFiles.join(' | '))
  ok('file names "<title> · <id>.md"', mathFiles.includes('Extreme values of a cubic · c0ffee.md'), mathFiles.join(' | '))
  ok('data/<id>.json written for every task', drive.children(st.subfolders.data).length === seed.length)
  const cubicFile = await fileOf('2026-12-04-c0ffee')
  const cubicMd = drive.text(cubicFile.id)
  ok('the .md has formulas as $...$ and the gradings below the marker', cubicMd.includes("$f'(x)=3x^2-3$") && cubicMd.includes('10/12 · Mostly right.'), '')
  fs.writeFileSync(`${SHOTS}/cubic.md`, cubicMd)
  ok('migration: the old "Desq backup" is mentioned once after the first sync', (await sidebar()).includes('The old “Desq backup” folder in your Drive is no longer updated; you can remove it by hand.') && (await state()).oldBackupNoticeShown === true, (await sidebar()).replace(/\n/g, ' / '))
  ok('migration: /api/drive still answers (kept for one release)', (await api('GET', '/api/drive')).folderId === 'old-backup-folder')
  await driveClick(page, '#drive a[data-drive="notice-ok"]')
  await driveClick(page, '#drive a[data-drive="notice-ok"]')
  ok('both notices dismissed with OK', !(await sidebar()).includes('OK'), (await sidebar()).replace(/\n/g, ' / '))

  // ---------------- done 1: edit the answer in Desq, the file follows (the 20 s pass after the save)
  await page.click('#task-list li[data-id="2026-12-04-c0ffee"]')
  await page.waitForSelector('#answer-host [contenteditable="true"]')
  const answer = page.locator('#answer-host [contenteditable="true"]').first()
  await answer.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Edited in Desq.')
  const t0 = Date.now()
  await page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
  const md5Before = cubicFile.md5Checksum
  await page.waitForFunction(() => document.querySelector('#drive').textContent.includes('Syncing'), null, { timeout: 30000 })
  await waitIdle()
  const waited = Math.round((Date.now() - t0) / 1000)
  const cubicAfter = drive.files.get(cubicFile.id)
  ok('1. Desq edit reaches the .md by itself after the save (debounced pass)', cubicAfter.md5Checksum !== md5Before && drive.text(cubicFile.id).includes('Edited in Desq.'), `pass started ~${waited}s after typing`)

  // ---------------- done 2: edit the .md in Drive, Desq follows after "Sync now"; checks and gradings untouched
  const before2 = await api('GET', '/api/tasks/2026-12-04-c0ffee')
  const edited = drive.text(cubicFile.id)
    .replace('# Extreme values of a cubic', '# Extreme values of a cubic polynomial')
    .replace('Edited in Desq.', 'Edited in Drive with $x^2$ too.')
  drive.userEdit(cubicFile.id, edited)
  await syncNow()
  const after2 = await api('GET', '/api/tasks/2026-12-04-c0ffee')
  ok('2. Drive edit lands in the task (title and answer)', after2.title === 'Extreme values of a cubic polynomial' && after2.answerHtml.includes('Edited in Drive with') && after2.answerHtml.includes('latex=x%5E2'), after2.title)
  ok('2. the open editor shows the Drive edit', (await page.locator('#title').inputValue()) === 'Extreme values of a cubic polynomial' && (await page.locator('#answer-host').innerText()).includes('Edited in Drive with'))
  ok('2. step check and gradings untouched', JSON.stringify(after2.lastCheck) === JSON.stringify(before2.lastCheck) && JSON.stringify(after2.gradings) === JSON.stringify(before2.gradings))
  ok('2. the user\'s file is not rewritten in the same pass', drive.text(cubicFile.id) === edited)
  await syncNow()
  ok('2. a second pass leaves the file alone too (no loop)', drive.text(cubicFile.id) === edited)
  await shot('03-after-drive-edit')

  // ---------------- done 3: both sides edited between passes
  await page.locator('#source').fill('K2025 task 5, edited in Desq')
  await page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
  drive.userEdit(cubicFile.id, drive.text(cubicFile.id).replace('source: K2025 task 5', 'source: changed in Drive'))
  const driveVersion = drive.text(cubicFile.id)
  await syncNow()
  const copy = drive.children(cubicFile.parents[0]).find((f) => f.name.includes('(Drive copy'))
  ok('3. conflict: the Drive version is saved as a copy next to the file', copy && drive.text(copy.id) === driveVersion, copy?.name)
  ok('3. conflict: the file is rewritten from Desq', drive.text(cubicFile.id).includes('source: K2025 task 5, edited in Desq'))
  await page.waitForSelector('#drive-conflict:not(.hidden)')
  const banner = await page.locator('#drive-conflict').innerText()
  ok('3. banner on the task', banner.includes('Edited in Drive and in Desq at the same time; the Drive version was saved as a copy'), banner)
  ok('3. banner links to the copy', (await page.locator('#drive-conflict a').getAttribute('href')).includes(copy.id))
  ok('3. sidebar says "1 conflict"', (await sidebar()).includes('1 conflict'), await sidebar())
  await shot('04-conflict')
  await page.click('#conflict-dismiss')
  await page.waitForSelector('#drive-conflict.hidden', { state: 'attached' })
  const dismissed = await api('GET', '/api/tasks/2026-12-04-c0ffee')
  ok('3. Dismiss clears the banner and the sidebar count', !dismissed.driveConflict && !(await sidebar()).includes('conflict'))

  // ---------------- done 4: delete in Desq -> Desq/Trash; trash in Drive -> Desq trash
  await page.click('#task-list li[data-id="2026-12-04-dead02"]')
  await page.waitForFunction(() => location.hash === '#2026-12-04-dead02')
  const chemFileId = (await state()).files['2026-12-04-dead02'].fileId
  await page.click('#delete-task')
  await page.waitForFunction(() => !document.querySelector('#task-list li[data-id="2026-12-04-dead02"]'))
  await syncNow()
  st = await state()
  ok('4. deleted in Desq: the file moves to Desq/Trash', drive.files.get(chemFileId).parents[0] === st.subfolders.Trash && !drive.files.get(chemFileId).trashed && !st.files['2026-12-04-dead02'])
  const physFileId = st.files['2026-12-04-beef01'].fileId
  drive.userTrash(physFileId)
  await syncNow()
  const exp = await api('GET', '/api/export')
  ok('4. trashed in Drive: the task moves to the Desq trash', !exp.tasks.some((t) => t.id === '2026-12-04-beef01') && exp.trash.includes('2026-12-04-beef01'))
  ok('4. the list no longer shows it', !(await page.locator('#task-list li[data-id="2026-12-04-beef01"]').count()))

  // ---------------- done 5: Inbox .md and PDF become tasks exactly once
  const own = taskToMd({ id: 'x', title: 'Inbox task from Markdown', subject: 'Physics', source: 'my notes', maxPoints: 6, promptHtml: `Find ${formula('v')}.`, answerHtml: formula('v=3') }).replace('id: x\n', '')
  st = await state()
  const mdIn = drive.userAdd(st.subfolders.Inbox, 'new task.md', own)
  const pdfIn = drive.userAdd(st.subfolders.Inbox, 'exam.pdf', new Uint8Array([37, 80, 68, 70, 45, 49]), 'application/pdf')
  for (let i = 0; i < 4; i++) await syncNow()
  const exp5 = await api('GET', '/api/export')
  const fromMd = exp5.tasks.filter((t) => t.title === 'Inbox task from Markdown')
  const fromPdf = exp5.tasks.filter((t) => t.title === 'From exam.pdf')
  ok('5. Inbox .md became exactly one task (no Claude call), after 4 passes', fromMd.length === 1 && fromMd[0].subject === 'Physics' && fromMd[0].maxPoints === 6, `${fromMd.length} task(s)`)
  ok('5. Inbox PDF went through the import call exactly once', fromPdf.length === 1 && imports.filter((n) => n === 'exam.pdf').length === 1, `imports: ${imports.join(', ')}`)
  st = await state()
  ok('5. both recorded in inboxDone, and the new tasks got their own files', st.inboxDone[mdIn.id] === fromMd[0].id && st.inboxDone[pdfIn.id] === fromPdf[0].id && st.files[fromMd[0].id] && st.files[fromPdf[0].id])

  // ---------------- done 6: an image in Desq appears in images/ and the .md links it relatively
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const up = await (await fetch(APP + '/api/images', { method: 'POST', headers: { 'content-type': 'image/png' }, body: png })).json()
  const imgName = up.src.split('/').pop()
  await page.click('#task-list li[data-id="2026-12-04-c0ffee"]')
  await page.waitForFunction(() => location.hash === '#2026-12-04-c0ffee')
  // pasted into the answer: the same HTML a paste makes
  await api('PUT', '/api/tasks/2026-12-04-c0ffee', { answerHtml: dismissed.answerHtml + `<br><img src="${up.src}">` })
  await page.click('#task-list li[data-id="2026-12-04-c0ffee"]')
  await syncNow()
  st = await state()
  const imgFile = drive.children(st.subfolders.images).find((f) => f.name === imgName)
  ok('6. the image is in Desq/images under the same name', imgFile && Buffer.from(imgFile.content).equals(png), imgName)
  const cubicNow = drive.text((await fileOf('2026-12-04-c0ffee')).id)
  ok('6. the .md links ../images/<name> (resolves from Mathematics/ to Desq/images/)', cubicNow.includes(`![](../images/${imgName})`))

  // ---------------- unreadable file: listed, never overwritten
  const realFile = await fileOf('2026-12-02-fa24a9')
  const broken = drive.text(realFile.id).replace(/^# .*$/m, 'no heading any more')
  drive.userEdit(realFile.id, broken)
  await syncNow()
  ok('a file that no longer reads: "1 file unreadable" with a link, file left as it is', (await sidebar()).includes('1 file unreadable') && drive.text(realFile.id) === broken, (await sidebar()).replace(/\n/g, ' / '))
  await shot('05-unreadable')

  // ---------------- reload: no Google window without a click; "Drive: sign in again"
  const tokenRequests = await page.evaluate(() => window.__tokenRequests)
  await page.reload()
  await page.waitForSelector('#task-list li[data-id]')
  await page.waitForFunction(() => document.querySelector('#drive').textContent.includes('sign in again'), null, { timeout: 10000 })
  ok('after a reload: "Drive: sign in again", no Google window opened by itself', (await page.evaluate(() => window.__tokenRequests || 0)) === 0, (await sidebar()).replace(/\n/g, ' / '))
  await syncNow()
  ok('migration notice not shown again after a reload and a pass', !(await sidebar()).includes('Desq backup'))
  ok('"Drive: sign in again" -> one click signs in and syncs', !(await sidebar()).includes('sign in again') && (await page.evaluate(() => window.__tokenRequests)) === 1)

  // ---------------- sets: a folder per set with _set.md; moving a file in Drive moves its task; deleted set -> Trash
  {
    const st0 = await state()
    const expS = await api('GET', '/api/export')
    const [ta, tb] = expS.tasks.filter((t) => /^Mathematics/.test(t.subject) && st0.files[t.id] && !t.setId)
    const set = await api('POST', '/api/sets', { title: 'E2E set', taskIds: [ta.id, tb.id] })
    await page.reload()
    await page.waitForSelector('#task-list li[data-id]')
    await waitIdle()
    await syncNow()
    let st = await state()
    const sf = st.setFolders?.[set.id]
    ok('sets: a folder per set with _set.md, in its subject folder', Boolean(sf && drive.files.get(sf.folderId)?.parents[0] === st.subfolders.Mathematics && drive.find('_set.md', sf.folderId)), JSON.stringify(sf))
    ok("sets: the set's task files are in it", (await fileOf(ta.id)).parents[0] === sf.folderId && (await fileOf(tb.id)).parents[0] === sf.folderId)
    drive.userMove(st.files[tb.id].fileId, st.subfolders.Mathematics)
    await syncNow()
    ok('sets: a file moved out of the set folder in Drive takes its task out of the set', !(await api('GET', `/api/tasks/${tb.id}`)).setId && (await api('GET', `/api/sets/${set.id}`)).taskIds.join() === ta.id)
    ok('sets: _set.md follows', /\n1\. /.test(drive.text(drive.find('_set.md', sf.folderId).id)) && !/\n2\. /.test(drive.text(drive.find('_set.md', sf.folderId).id)))
    await api('DELETE', `/api/sets/${set.id}`)
    await syncNow()
    st = await state()
    ok("sets: a deleted set's folder goes to Desq/Trash, its files back to the subject folder", drive.files.get(sf.folderId).parents[0] === st.subfolders.Trash && (await fileOf(ta.id)).parents[0] === st.subfolders.Mathematics)
  }

  // ---------------- read permission declined: Inbox not read, "Inbox: allow reading"
  await page.evaluate(() => localStorage.removeItem('fakeGranted')) // as if the read permission was taken back
  await page.reload()
  await page.waitForSelector('#task-list li[data-id]')
  await page.waitForFunction(() => document.querySelector('#drive').textContent.includes('sign in again'))
  st = await state()
  const later = drive.userAdd(st.subfolders.Inbox, 'later.md', own.replace('Inbox task from Markdown', 'Inbox task read later'))
  await syncNow()
  ok('read permission declined: "Inbox: allow reading" shown, Inbox file left', (await sidebar()).includes('Inbox: allow reading') && !(await state()).inboxDone[later.id], (await sidebar()).replace(/\n/g, ' / '))
  await page.evaluate(() => (window.__grantRead = true))
  await driveClick(page, '#drive a[data-drive="allow-read"]')
  await sleep(200)
  await waitIdle()
  const exp7 = await api('GET', '/api/export')
  ok('"Inbox: allow reading" -> the Inbox file becomes a task', exp7.tasks.filter((t) => t.title === 'Inbox task read later').length === 1)

  ok('no errors in the page', pageErrors.length === 0, pageErrors.join(' | '))
  const unexpected = [...failedUrls].filter(([k]) => !/^500 \/math\.svg$|^404 \/favicon|^404 \/drive\/v3\/files$/.test(k))
  ok('failed requests are only formula images (no math container locally) and the favicon', unexpected.length === 0, JSON.stringify([...failedUrls]))
  await shot('06-end')
} catch (e) {
  ok('script ran to the end', false, e.stack)
  await shot('99-error').catch(() => {})
} finally {
  await browser.close()
  fs.writeFileSync(`${OUT}/results${LIVE ? '-live' : ''}.json`, JSON.stringify(results, null, 2))
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed, ${driveCalls} Drive calls`)
  process.exit(failed.length ? 1 : 0)
}
