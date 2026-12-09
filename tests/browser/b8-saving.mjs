// B8: saving that can be trusted: the top-bar indicator (Saved / Saving / Offline / Not saved), saves kept and
// retried while offline, a warning before leaving with unsaved edits, unsaved edits restored after a reload
// (asking when the task changed elsewhere), a task deleted elsewhere saved as a new one, nothing lost when
// switching right after typing. APP (default the local Worker), NAME, SIGNED_OUT=1 (no network to lose: the
// offline parts are skipped).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-b8-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString()
const T = (id, title, extra = {}) => ({ id, title, subject: 'Mathematics (long)', source: '', maxPoints: 12, promptHtml: '<p>Statement</p>', promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', createdAt: ago(3), updatedAt: ago(1), gradings: [], lastCheck: null, ...extra })
const A = '2026-12-07-sv000a', B = '2026-12-07-sv000b', C = '2026-12-07-sv000c', D = '2026-12-07-sv000d'
const tasks = [T(A, 'Save A', { setId: '2026-12-07-svs001' }), T(B, 'Save B'), T(C, 'Save C'), T(D, 'Save D')]
const sets = [{ id: '2026-12-07-svs001', title: 'Saving set', subject: 'Mathematics (long)', course: 'MAA01', mode: 'practice', taskIds: [A], createdAt: ago(3), updatedAt: ago(3), exam: null }]
const server = async (method, path, body) => {
  const r = await fetch(APP + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  return r.json().catch(() => ({}))
}
if (!SIGNED_OUT) ok('setup: import', (await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks, sets }) })).ok)

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } })
const page = await ctx.newPage()
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
let leaveAnswer = 'dismiss'
const dialogs = []
page.on('dialog', async (d) => {
  dialogs.push(d.type())
  if (d.type() === 'beforeunload') return leaveAnswer === 'accept' ? d.accept() : d.dismiss()
  return d.accept()
})
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
if (SIGNED_OUT) {
  await page.evaluate(
    async ({ tasks, sets }) => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('desq', 3)
        r.onsuccess = () => res(r.result)
        r.onerror = () => rej(r.error)
      })
      await new Promise((res, rej) => {
        const tx = db.transaction(['tasks', 'sets'], 'readwrite')
        for (const t of tasks) tx.objectStore('tasks').put(t)
        for (const s of sets) tx.objectStore('sets').put(s)
        tx.oncomplete = res
        tx.onerror = () => rej(tx.error)
      })
      db.close()
    },
    { tasks, sets },
  )
  await page.reload({ waitUntil: 'networkidle' })
}
await page.waitForSelector(`#task-list li[data-id="${A}"]`)
const ind = async () => page.evaluate(() => { const el = document.querySelector('#save-indicator'); return { cls: el.className, text: el.querySelector('.si-text').textContent, hidden: el.classList.contains('hidden') } })
const answer = () => page.locator('#answer-host [contenteditable]').first()
const getTask = async (id) => (SIGNED_OUT
  ? page.evaluate((id) => new Promise((res) => { const r = indexedDB.open('desq', 3); r.onsuccess = () => { const g = r.result.transaction('tasks').objectStore('tasks').get(id); g.onsuccess = () => { res(g.result); r.result.close() } } }), id)
  : server('GET', `/api/tasks/${id}`))
const open = async (id, title) => {
  await page.click(`#task-list li[data-id="${id}"]`)
  await page.waitForFunction((t) => document.querySelector('#title')?.value === t, title)
}

// indicator
await open(A, 'Save A')
let s = await ind()
ok('an open task: the top bar says Saved', !s.hidden && /saved/.test(s.cls) && s.text === 'Saved', JSON.stringify(s))
await page.fill('#title', 'Save A edited')
s = await ind()
ok('typing: Saving…', /saving/.test(s.cls) && s.text === 'Saving…', JSON.stringify(s))
await page.waitForFunction(() => document.querySelector('#save-indicator .si-text').textContent === 'Saved', null, { timeout: 8000 })
ok('... then Saved, and the server has it', (await getTask(A)).title === 'Save A edited')

// nothing lost when switching right after typing
await answer().click()
await page.keyboard.type('quick switch text')
await page.click(`#task-list li[data-id="${B}"]`)
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Save B')
let switchSaved = false
for (let i = 0; i < 20 && !switchSaved; i++) {
  await sleep(250)
  switchSaved = /quick switch text/.test((await getTask(A)).answerHtml || '')
}
ok('typing then opening another task at once: the text is saved', switchSaved)
await answer().click()
await page.keyboard.type('closed at once')
await page.keyboard.press('Control+k')
await page.keyboard.type('back to the notebook')
await page.keyboard.press('Enter')
let closedSaved = false
for (let i = 0; i < 20 && !closedSaved; i++) {
  await sleep(250)
  closedSaved = /closed at once/.test((await getTask(B)).answerHtml || '')
}
ok('typing then closing the task at once: saved', closedSaved)
// a set title typed just before leaving the set
await page.click('#task-list li.set-head[data-set="2026-12-07-svs001"]')
await page.waitForSelector('#set-view:not(.hidden)')
await page.fill('#set-title', 'Saving set renamed')
await page.click(`#task-list li[data-id="${C}"]`)
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Save C')
await sleep(600)
const setNow = SIGNED_OUT
  ? await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('desq', 3); r.onsuccess = () => { const g = r.result.transaction('sets').objectStore('sets').get('2026-12-07-svs001'); g.onsuccess = () => { res(g.result); r.result.close() } } }))
  : (await server('GET', '/api/sets')).find((x) => x.id === '2026-12-07-svs001')
ok('a set title typed just before opening a task: saved', setNow?.title === 'Saving set renamed', setNow?.title)

if (!SIGNED_OUT) {
  // offline: kept and retried
  await ctx.setOffline(true)
  await answer().click()
  await page.keyboard.type('typed offline')
  await page.waitForFunction(() => /offline/.test(document.querySelector('#save-indicator').className), null, { timeout: 8000 })
  s = await ind()
  ok('offline: "Offline · changes kept"', s.text === 'Offline · changes kept', JSON.stringify(s))
  ok('... the task line says so too', (await page.textContent('#save-state')) === 'Offline: changes kept', await page.textContent('#save-state'))
  const kept = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('desq-unsaved:')).map((k) => localStorage.getItem(k)).join(''))
  ok('... and kept in this browser', /typed offline/.test(kept))
  await page.click('#save-indicator')
  ok('the indicator explains it and offers "Try now"', /Offline\. 1 change is kept in this browser/.test(await page.textContent('#save-menu')) && (await page.locator('#save-menu [data-save-act="retry"]').count()) === 1)
  await page.screenshot({ path: `${SHOTS}/offline.png` })
  await page.keyboard.press('Escape')
  // leaving now asks
  leaveAnswer = 'dismiss'
  await page.evaluate(() => location.reload()).catch(() => {})
  await sleep(800)
  ok('leaving with unsaved edits asks first (and staying keeps the page)', dialogs.includes('beforeunload') && (await page.locator('#title').inputValue()) === 'Save C')
  await ctx.setOffline(false)
  await page.waitForFunction(() => document.querySelector('#save-indicator .si-text').textContent === 'Saved', null, { timeout: 15000 })
  ok('back online: saved by itself', /typed offline/.test((await getTask(C)).answerHtml || ''))
  ok('... and nothing is left in the browser', (await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('desq-unsaved:')).length)) === 0)

  // a reload with an unsaved edit (the save cannot get through): restored and saved after the reload
  await page.route('**/api/tasks/*', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()))
  await answer().click()
  await page.keyboard.type(' survives reload')
  await page.waitForFunction(() => /offline/.test(document.querySelector('#save-indicator').className), null, { timeout: 8000 })
  leaveAnswer = 'accept'
  // the block stays through the reload, so the edit really is unsaved when the page comes back
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForFunction(() => /not saved last time/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 }).catch(() => {})
  ok('after the reload: "Saving 1 change that was not saved last time"', /Saving 1 change that was not saved last time/.test(await page.textContent('#toast')), await page.textContent('#toast'))
  await page.waitForFunction(() => document.querySelector('#title')?.value === 'Save C')
  ok('... the editor shows the unsaved text while it waits', /survives reload/.test(await answer().innerHTML()))
  await page.unroute('**/api/tasks/*')
  await page.click('#save-indicator')
  await page.click('#save-menu [data-save-act="retry"]')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelector('#save-indicator .si-text').textContent === 'Saved', null, { timeout: 15000 })
  ok('... saved, and the editor shows it', /survives reload/.test((await getTask(C)).answerHtml || '') && /survives reload/.test(await answer().innerHTML()))

  // changed elsewhere meanwhile: asks, "Use my text" keeps the other in Versions
  await open(D, 'Save D')
  await page.route('**/api/tasks/*', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()))
  await answer().click()
  await page.keyboard.type('mine-abc')
  await page.waitForFunction(() => /offline/.test(document.querySelector('#save-indicator').className), null, { timeout: 8000 })
  await server('PUT', `/api/tasks/${D}`, { answerHtml: '<p>theirs-xyz</p>', answerText: 'theirs-xyz' })
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForFunction(() => /not saved last time/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 }).catch(() => {})
  ok('changed elsewhere since: nothing overwritten, it asks', /1 change was not saved last time: see “Not saved”/.test(await page.textContent('#toast')) && /theirs-xyz/.test((await getTask(D)).answerHtml), await page.textContent('#toast'))
  s = await ind()
  ok('... the top bar says Not saved', s.text === 'Not saved' && /error/.test(s.cls), JSON.stringify(s))
  await page.click('#save-indicator')
  const menu = await page.textContent('#save-menu')
  ok('... with "Use my text" and "Save it as a copy"', /“Save D”: text from .* that was not saved, but the task was changed elsewhere since/.test(menu) && /Use my text/.test(menu) && /Save it as a copy/.test(menu), menu.slice(0, 160))
  await page.screenshot({ path: `${SHOTS}/conflict.png` })
  ok('... the open task shows the other version meanwhile', /theirs-xyz/.test(await answer().innerHTML()) || (await page.locator('#title').inputValue()) !== 'Save D')
  await page.unroute('**/api/tasks/*')
  await page.click('#save-menu [data-save-act="use"]')
  await page.waitForFunction(() => /Used your text/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 })
  const d = await getTask(D)
  const versions = await server('GET', `/api/tasks/${D}/versions`)
  ok('"Use my text": saved, and the other version is in Versions', /mine-abc/.test(d.answerHtml) && !/theirs/.test(d.answerHtml) && versions.length >= 2, `${versions.length} versions`)

  // deleted elsewhere: saved as a new task
  await page.waitForFunction(() => document.querySelector('#title')?.value === 'Save D')
  await page.route('**/api/tasks/*', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()))
  await answer().click()
  await page.keyboard.type(' orphan-qrs')
  await page.waitForFunction(() => /offline/.test(document.querySelector('#save-indicator').className), null, { timeout: 8000 })
  await server('DELETE', `/api/tasks/${D}`)
  await page.unroute('**/api/tasks/*')
  await page.click('#save-indicator')
  await page.click('#save-menu [data-save-act="retry"]')
  await page.waitForFunction(() => /error/.test(document.querySelector('#save-indicator').className), null, { timeout: 8000 })
  ok('deleted elsewhere: "was deleted elsewhere" with "Save it as a new task"', /was deleted elsewhere/.test(await page.textContent('#save-menu')) && (await page.locator('#save-menu [data-save-act="copy"]').count()) === 1)
  await page.click('#save-menu [data-save-act="copy"]')
  await page.waitForFunction(() => /Saved as a new task/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 8000 })
  const list = await server('GET', '/api/tasks')
  const copy = list.find((t) => /Save D \(unsaved copy\)/.test(t.title))
  ok('... a new task holds the text', copy && /orphan-qrs/.test((await getTask(copy.id)).answerHtml || ''), copy?.title)
  s = await ind()
  ok('... and the top bar says Saved again', s.text === 'Saved', JSON.stringify(s))
}

// phone
await page.setViewportSize({ width: 390, height: 844 })
await sleep(200)
const box = await page.locator('#save-indicator').boundingBox()
ok('phone: the indicator sits in the top bar, on screen', box && box.y < 40 && box.x + box.width <= 390, JSON.stringify(box))
await page.click('#save-indicator')
const mb = await page.locator('#save-menu').boundingBox()
ok('phone: its details fit the screen', mb && mb.x >= 0 && mb.x + mb.width <= 390, JSON.stringify(mb))
await page.screenshot({ path: `${SHOTS}/phone.png` })
await page.keyboard.press('Escape')

const allText = await page.evaluate(() => document.body.innerText)
ok('no em dashes', !/—/.test(allText))
ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
