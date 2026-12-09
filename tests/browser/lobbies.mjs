// Lobbies: the public catalog (/lobbies) and lobby page (/lobby/<id>), the old /packs link, and in the app the home
// grid, the lobby view (topic rows, level strips), adding a topic from /?lobby=&topic= with names, modes, packRefs
// and order, adding again without duplicates, "Update" after a task is gone (only the missing one comes back, other
// answers stay), the sidebar tree, breadcrumbs, previous/next inside a set and the palette jump.
// APP, NAME, SIGNED_OUT=1 (IndexedDB notebook), CHROME (a browser to use instead of Playwright's own).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-lobbies-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
let fails = 0
const ok = (n, c, x = '') => {
  if (!c) fails++
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
}

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {})
const page = await browser.newPage({ viewport: { width: 1300, height: 900 } })
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const dialogs = []
page.on('dialog', (d) => {
  dialogs.push(d.message())
  d.accept()
})
const toastHas = (re, timeout = 30000) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#toast')?.textContent || ''), re.source, { timeout })

const catalog = await (await fetch(APP + '/lobby-data/index.json')).json()
const lobby = await (await fetch(APP + '/lobby-data/algebra-1.json')).json()
const quad = lobby.topics.find((t) => t.id === 'quadratic')
const quadTasks = quad.sets.reduce((a, s) => a + s.tasks.length, 0)

// ---------------------------------------------------------------- 1. the public pages
await page.goto(APP + '/lobbies', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.card')
ok('/lobbies shows a card per lobby', (await page.locator('.card').count()) === catalog.length, String(await page.locator('.card').count()))
ok('school lobbies come first', catalog.findIndex((l) => l.kind === 'purple') === -1 || catalog.slice(0, catalog.findIndex((l) => l.kind === 'purple')).every((l) => l.kind !== 'purple'))
await page.goto(APP + '/packs/algebra-1.html', { waitUntil: 'domcontentloaded' })
ok('the old pack page leads to its lobby', new URL(page.url()).pathname.endsWith('/lobby/algebra-1'), page.url())
await page.waitForSelector('.task', { timeout: 20000 })
const allTasks = lobby.topics.reduce((a, tp) => a + tp.sets.reduce((b, s) => b + s.tasks.length, 0), 0)
ok('the lobby page lists every task', (await page.locator('.task').count()) === allTasks, `${await page.locator('.task').count()} of ${allTasks}`)
ok('a section per topic', (await page.locator('section.topic').count()) === lobby.topics.length)
ok('the intro is there', (await page.locator('#intro p').count()) >= 2)
ok('answers start sealed', (await page.locator('details[open]').count()) === 0)
ok('"What this lobby covers" links to topics', (await page.locator('.covers a[href^="#t-"]').count()) >= lobby.topics.length)
await page.getByRole('button', { name: 'Suomi' }).click()
ok('Suomi shows the Finnish statements', /Ratkaise|Kehitä|Määritä|Sievennä|Laske/.test(await page.locator('main').innerText()))
ok('"Add" points at the notebook', (await page.getAttribute('#add', 'href')) === '../?lobby=algebra-1')
ok('each topic has its own add link', (await page.locator(`a[href="../?lobby=algebra-1&topic=quadratic"]`).count()) === 1)
await page.setViewportSize({ width: 390, height: 844 })
ok('the lobby page fits a phone', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
await page.screenshot({ path: SHOTS + '/public-phone.png' })
await page.setViewportSize({ width: 1300, height: 900 })

// ---------------------------------------------------------------- 2. home and the lobby view
await page.goto(APP + '/#lobbies', { waitUntil: 'networkidle' })
await page.waitForSelector('.lobby-card')
ok('the Lobbies page is the lobby grid', (await page.locator('.lobby-card').count()) === catalog.length)
const purple = catalog.filter((l) => l.kind === 'purple').length
ok('purple lobbies carry the purple dot', (await page.locator('.lobby-card.purple .ldot.purple').count()) === purple)
await page.click('.lobby-card[data-lobby="algebra-1"]')
await page.waitForSelector('.ltopic')
ok('the lobby view has a row per topic', (await page.locator('.ltopic').count()) === lobby.topics.length)
const sets = lobby.topics.reduce((a, tp) => a + tp.sets.length, 0)
ok('a cell per level set; a level without tasks shows nothing', (await page.locator('.lcell').count()) === sets, `${await page.locator('.lcell').count()} of ${sets}`)
ok('the address names the lobby', page.url().endsWith('#lobby=algebra-1'))
ok('"Add whole lobby" while none of it is here', await page.locator('[data-ladd=""]').filter({ hasText: 'Add whole lobby' }).isVisible())
await page.screenshot({ path: SHOTS + '/lobby-view.png' })

// ---------------------------------------------------------------- 3. adding a topic from the link
dialogs.length = 0
await page.goto(APP + '/?lobby=algebra-1&topic=quadratic', { waitUntil: 'networkidle' })
await toastHas(/Added/)
ok('it asked first, counting sets and tasks', new RegExp(`${quad.sets.length} sets with ${quadTasks} tasks`).test(dialogs.at(-1) || ''), dialogs.at(-1))
ok('signed out, the question says where they are kept', !SIGNED_OUT || /stay in this browser/.test(dialogs.at(-1) || ''))
ok('the ?lobby= is gone from the address', !page.url().includes('lobby=algebra-1&'))
const nb = () =>
  page.evaluate(async (signedOut) => {
    if (!signedOut) {
      const [ts, ss] = await Promise.all([fetch('/api/tasks').then((r) => r.json()), fetch('/api/sets').then((r) => r.json())])
      const full = await Promise.all(ts.map((t) => fetch('/api/tasks/' + t.id).then((r) => r.json())))
      return { tasks: full, sets: ss }
    }
    const db = await new Promise((res) => (indexedDB.open('desq', 3).onsuccess = (e) => res(e.target.result)))
    const all = (store) => new Promise((res) => (db.transaction(store).objectStore(store).getAll().onsuccess = (e) => res(e.target.result)))
    const out = { tasks: (await all('tasks')).filter((t) => !t.deletedAt && !t.trashedAt), sets: (await all('sets')).filter((s) => !s.deletedAt && !s.trashedAt) }
    db.close()
    return out
  }, SIGNED_OUT)
let n = await nb()
const mine = n.sets.filter((s) => s.lobby === 'algebra-1' && s.topic === 'quadratic')
ok('one set per level set of the topic', mine.length === quad.sets.length, mine.map((s) => s.title).join(' | '))
const names = { 1: 'Quadratic equations I', 2: 'Quadratic equations II', pink: 'Quadratic equations III', m: 'Quadratic equations · mechanical' }
ok('sets are named by difficulty', mine.every((s) => s.title === names[s.level] || s.title.startsWith(names[s.level] + ' · set')), mine.map((s) => `${s.level}:${s.title}`).join(' | '))
const byId = new Map(n.tasks.map((t) => [t.id, t]))
let orderOk = true
let modeOk = true
for (const ps of quad.sets) {
  const s = mine.find((x) => x.level === ps.level && (x.setNo || 1) === (ps.setNo || 1))
  const refs = (s?.taskIds || []).map((id) => byId.get(id)?.packRef)
  if (JSON.stringify(refs) !== JSON.stringify(ps.tasks.map((t) => t.packRef))) orderOk = false
  for (const id of s?.taskIds || []) if ((byId.get(id)?.gradingMode || 'drill') !== (ps.level === '2' ? 'scored' : 'drill')) modeOk = false
}
ok('every task has its packRef, in the pack order', orderOk)
ok('level II is scored, the other levels drill', modeOk)
const t0 = byId.get(mine[0].taskIds[0])
ok('tasks have both languages and guidelines', Boolean(t0.promptHtml && t0.promptHtmlFi && /^Answer/.test(t0.guidelines)))
ok('the lobby view shows the topic as added', await page.locator('#lt-quadratic .lcell[data-lopen]').first().isVisible())

// ---------------------------------------------------------------- 4. adding again: nothing doubles
dialogs.length = 0
await page.goto(APP + '/?lobby=algebra-1&topic=quadratic', { waitUntil: 'networkidle' })
await toastHas(/already in your notebook/)
ok('a second add asks nothing and says it is there', dialogs.length === 0)
const before = n.tasks.length
n = await nb()
ok('no duplicate tasks or sets', n.tasks.length === before && n.sets.filter((s) => s.lobby === 'algebra-1').length === mine.length, `${before} → ${n.tasks.length}`)

// ---------------------------------------------------------------- 5. sidebar tree, breadcrumbs, previous/next
const level1 = mine.find((s) => s.level === '1')
await page.evaluate((id) => (location.hash = 'set=' + id), level1.id)
await page.waitForSelector('#set-view:not(.hidden)')
ok('the set view has a breadcrumb', /Lobbies\s*›\s*Algebra I\s*›\s*Quadratic equations\s*›\s*I/.test(await page.locator('#set-crumbs').innerText()), await page.locator('#set-crumbs').innerText())
ok('the sidebar tree shows Lobby › Topic', (await page.locator('#task-list li.lobby-node').count()) === 1 && (await page.locator('#task-list li.topic-node').count()) === 1)
ok('the current set is unfolded', (await page.locator(`#task-list li[data-in-set="${level1.id}"][data-id]`).count()) === level1.taskIds.length)
await page.click(`#task-list li[data-in-set="${level1.id}"][data-id] >> nth=1`)
await page.waitForSelector('#editor-view:not(.hidden)')
const crumb = (await page.locator('#set-nav').innerText()).replace(/\s+/g, ' ')
ok('a task shows Lobby › Topic › I · task 2 of N', new RegExp(`Algebra I › Quadratic equations › I · task 2 of ${level1.taskIds.length}`).test(crumb), crumb)
await page.click('#prev-task')
await page.waitForFunction((id) => location.hash === '#' + id, level1.taskIds[0])
ok('previous stays in the set', true)
ok('the first task of a set has no previous', await page.locator('#prev-task').isDisabled())
await page.screenshot({ path: SHOTS + '/task-crumbs.png' })
await page.click('#set-nav-crumbs a:has-text("Quadratic equations")')
await page.waitForSelector('#lobby-view:not(.hidden)')
ok('the topic crumb opens the lobby at that topic', page.url().endsWith('#lobby=algebra-1/quadratic'))

// ---------------------------------------------------------------- 6. update: only the missing task comes back, answers stay
const keep = level1.taskIds[0]
const gone = level1.taskIds[1]
const goneRef = byId.get(gone).packRef
await page.evaluate(
  async ([id, signedOut]) => {
    if (!signedOut) return fetch('/api/tasks/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answerHtml: '<p>my answer</p>', answerText: 'my answer' }) })
    const db = await new Promise((res) => (indexedDB.open('desq', 3).onsuccess = (e) => res(e.target.result)))
    const tx = db.transaction('tasks', 'readwrite')
    const st = tx.objectStore('tasks')
    const t = await new Promise((res) => (st.get(id).onsuccess = (e) => res(e.target.result)))
    st.put({ ...t, answerHtml: '<p>my answer</p>', answerText: 'my answer' })
    await new Promise((res) => (tx.oncomplete = res))
    db.close()
  },
  [keep, SIGNED_OUT],
)
await page.evaluate((id) => (location.hash = id), gone)
await page.waitForSelector('#editor-view:not(.hidden)')
await page.click('#delete-task')
await page.waitForFunction((id) => !document.querySelector(`#task-list li[data-id="${id}"]`), gone)
await page.evaluate(() => (location.hash = 'lobby=algebra-1'))
await page.waitForSelector('#lt-quadratic button:has-text("Update")')
ok('the topic offers Update for the missing task', true)
dialogs.length = 0
await page.click('#lt-quadratic button:has-text("Update")')
await toastHas(/Added 1 task/)
ok('Update asked about 1 task and said answers stay', /1 task of .* answers and gradings stay/.test(dialogs.at(-1) || ''), dialogs.at(-1))
n = await nb()
const l1 = n.sets.find((s) => s.id === level1.id)
const refsNow = l1.taskIds.map((id) => n.tasks.find((t) => t.id === id)?.packRef)
ok('the missing task is back in its place', refsNow[1] === goneRef && refsNow.length === level1.taskIds.length, refsNow.join(','))
ok('the other task keeps its answer', /my answer/.test(n.tasks.find((t) => t.id === keep)?.answerText || ''))
ok('still no duplicates', new Set(n.tasks.map((t) => t.packRef).filter(Boolean)).size === n.tasks.filter((t) => t.packRef).length)

// ---------------------------------------------------------------- 7. palette jump
await page.evaluate(() => (location.hash = ''))
await page.waitForSelector('#empty:not(.hidden)')
await page.keyboard.press('Control+k')
await page.keyboard.type('Trigonometry I')
await page.waitForTimeout(300)
await page.keyboard.press('Enter')
await page.waitForSelector('#lobby-view:not(.hidden)')
ok('the palette jumps to a lobby', /#lobby=trig-1/.test(page.url()), page.url())
await page.screenshot({ path: SHOTS + '/palette-lobby.png' })

ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(fails ? `${fails} FAILED` : 'ALL PASS')
process.exit(fails ? 1 : 0)
