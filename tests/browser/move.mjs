// The move to a new address (desq.lwyki.com -> desqlab.com), on tests/browser/start.sh move: 127.0.0.1:8787 plays the
// old address and localhost:8787 the new one, two origins with their own IndexedDB and localStorage.
// Checked: a notebook kept only in the old browser (tasks, a set, trash, versions, a save not sent yet, preferences)
// comes over once and lands on the same path with its query (?lobby=); a task that exists on both sides keeps the newer
// copy and the other becomes a version; the old copy stays; the next visit goes straight on (301); the other old
// pages (/lobby/<id>, /packs/<id>, /lobbies, /privacy.html) go to the same path; /api still answers on the old
// address; a used token is gone (the page says so); an empty browser goes straight on without handing anything over;
// only the old address accepts a handoff; the file fallback (handoff.html without a token) brings a download in.
// OLD, NEW (origins), CHROME.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const OLD = process.env.OLD || 'http://127.0.0.1:8787'
const NEW = process.env.NEW || 'http://localhost:8787'
const SHOTS = `${OUT}/shots-move`
fs.mkdirSync(SHOTS, { recursive: true })
let fails = 0
const ok = (n, c, x = '') => {
  if (!c) fails++
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const now = Date.now()
const iso = (daysAgo) => new Date(now - daysAgo * 864e5).toISOString()
const task = (id, title, daysAgo, extra = {}) => ({ id, title, subject: 'Mathematics (long)', source: 'MAA02', maxPoints: 6, promptHtml: `<p>${title}</p>`, promptHtmlFi: '', guidelines: '', answerHtml: `answer of ${title}`, answerText: `answer of ${title}`, gradings: [], createdAt: iso(30), updatedAt: iso(daysAgo), ...extra })
const OLD_DATA = {
  tasks: [task('2026-12-01-mv0001', 'Moved task one', 3), task('2026-12-01-mv0002', 'Moved task two', 2), task('2026-12-01-both01', 'On both, newer on the old address', 1)],
  sets: [{ id: '2026-12-01-mvset1', title: 'My moved set', subject: 'Mathematics (long)', course: 'MAA02', mode: 'practice', taskIds: ['2026-12-01-mv0001', '2026-12-01-mv0002'], createdAt: iso(30), updatedAt: iso(2), exam: null }],
  trash: [task('2026-12-01-mvtrsh', 'A task in the trash', 5, { deletedAt: iso(4) })],
  history: [{ taskId: '2026-12-01-mv0001', key: '2026-12-02T10-00-00-000Z', at: '2026-12-02T10:00:00.000Z', savedAt: '2026-12-02T10:00:00.000Z', via: 'edit', hash: 'abc', fields: { title: 'Moved task one (earlier)' }, title: 'Moved task one (earlier)' }],
}
const NEW_DATA = { tasks: [task('2026-12-01-both01', 'On both, older on the new address', 6)] }
const UNSAVED = { owner: 'browser', beat: now - 60e3, entries: [{ kind: 'task', id: '2026-12-01-mv0002', title: 'Moved task two', body: { answerHtml: 'typed just before the move' }, base: '', at: iso(0) }] }

// IndexedDB of one origin, opened the way the app does (a plain asset of that origin as the page)
async function seed(page, origin, data, ls = {}) {
  await page.goto(origin + '/favicon.svg')
  await page.evaluate(
    async ({ data, ls }) => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('desq', 3)
        r.onupgradeneeded = () => {
          for (const n of ['tasks', 'trash', 'moved', 'sets', 'setTrash', 'movedSets']) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath: 'id' })
          if (!r.result.objectStoreNames.contains('history')) r.result.createObjectStore('history', { keyPath: ['taskId', 'key'] })
        }
        r.onsuccess = () => res(r.result)
        r.onerror = () => rej(r.error)
      })
      for (const [name, rows] of Object.entries(data)) {
        await new Promise((res, rej) => {
          const tx = db.transaction(name, 'readwrite')
          for (const row of rows) tx.objectStore(name).put(row)
          tx.oncomplete = res
          tx.onerror = () => rej(tx.error)
        })
      }
      db.close()
      for (const [k, v] of Object.entries(ls)) localStorage.setItem(k, v)
    },
    { data, ls },
  )
}
async function read(page, origin) {
  await page.goto(origin + '/favicon.svg')
  return page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('desq', 3)
      r.onsuccess = () => res(r.result)
      r.onerror = () => rej(r.error)
    })
    const out = {}
    for (const n of db.objectStoreNames) {
      out[n] = await new Promise((res) => {
        const q = db.transaction(n, 'readonly').objectStore(n).getAll()
        q.onsuccess = () => res(q.result)
      })
    }
    db.close()
    return { db: out, ls: Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])) }
  })
}

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {})
const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())

// ---------------------------------------------------------------- 1. a notebook in the old browser comes over
await seed(page, OLD, OLD_DATA, { 'desq-theme': 'dark', 'desq-space': 'math', 'desq-unsaved:abc12345': JSON.stringify(UNSAVED) })
await seed(page, NEW, NEW_DATA)
const handoffPosts = []
page.on('request', (r) => {
  if (r.url().endsWith('/api/handoff') && r.method() === 'POST') handoffPosts.push(r.url())
})
const seen = []
page.on('framenavigated', (f) => {
  if (f === page.mainFrame()) seen.push(f.url())
})
await page.goto(OLD + '/?lobby=algebra-1')
// the new address asks before it adds a notebook to this browser (a link could carry anyone's)
await page.waitForSelector('#bring', { state: 'visible', timeout: 30000 })
ok('the new address asks before bringing the notebook in', /waiting: \d+ tasks?/.test(await page.textContent('#text')), await page.textContent('#text'))
await page.click('#bring')
await page.waitForURL((u) => u.href.startsWith(NEW + '/?lobby=algebra-1'), { timeout: 30000 })
ok('the old app page hands the notebook over once', handoffPosts.length === 1 && handoffPosts[0].startsWith(OLD), handoffPosts.join(' '))
const isHandoff = (u) => /^[^?]*\/handoff(\.html)?\?t=/.test(u) && u.startsWith(NEW)
ok('... through handoff.html on the new address', seen.some(isHandoff), seen.join(' > '))
ok('... and lands on the same path with its query', page.url().startsWith(NEW + '/?lobby=algebra-1'), page.url())
await page.waitForSelector('#task-list', { timeout: 20000 })
await sleep(1500)
await page.screenshot({ path: `${SHOTS}/landed.png` })

const after = await read(page, NEW)
const ids = (rows) => (rows || []).map((r) => r.id).sort()
ok('tasks came over', ['2026-12-01-mv0001', '2026-12-01-mv0002'].every((id) => ids(after.db.tasks).includes(id)), ids(after.db.tasks).join(','))
ok('the set came over', ids(after.db.sets).includes('2026-12-01-mvset1'))
ok('the trash came over', ids(after.db.trash).includes('2026-12-01-mvtrsh'))
ok('versions came over', after.db.history.some((h) => h.taskId === '2026-12-01-mv0001' && h.key === '2026-12-02T10-00-00-000Z'))
const both = after.db.tasks.find((t) => t.id === '2026-12-01-both01')
ok('a task on both sides keeps the newer copy', both?.title === 'On both, newer on the old address', both?.title)
ok('... and the other copy becomes a version', after.db.history.some((h) => h.taskId === '2026-12-01-both01' && h.via === 'import' && h.title === 'On both, older on the new address'))
ok('preferences came over', after.ls['desq-theme'] === 'dark')
ok('the save not sent yet came over', Object.entries(after.ls).some(([k, v]) => k.startsWith('desq-unsaved:') && v.includes('typed just before the move')))

const before = await read(page, OLD)
ok('the old address keeps its copy', ids(before.db.tasks).length === 3 && ids(before.db.sets).length === 1, ids(before.db.tasks).join(','))

// ---------------------------------------------------------------- 2. the next visit goes straight on
const hops = []
const onResp = (r) => {
  if (r.request().isNavigationRequest()) hops.push(`${r.status()} ${r.url()}`)
}
page.on('response', onResp)
await page.goto(OLD + '/?pack=algebra-1')
await page.waitForURL((u) => u.href.startsWith(NEW), { timeout: 15000 })
page.off('response', onResp)
ok('a second visit to the old app page is a 301 to the same path', hops[0]?.startsWith('301 ' + OLD) && page.url().startsWith(NEW + '/?pack=algebra-1'), hops.join(' > '))
ok('... with no second handoff', handoffPosts.length === 1)

// ---------------------------------------------------------------- 3. the other old pages, the API, and the token
const fresh = await browser.newContext()
const req = fresh.request
const loc = async (path) => {
  const r = await req.get(OLD + path, { maxRedirects: 0 })
  return `${r.status()} ${r.headers().location || ''}`
}
for (const [path, to] of [
  ['/lobby/algebra-1', NEW + '/lobby/algebra-1'],
  ['/lobbies', NEW + '/lobbies'],
  ['/privacy.html', NEW + '/privacy.html'],
  ['/packs/algebra-1', NEW + '/packs/algebra-1'],
  ['/lobby/algebra-1?topic=quadratic', NEW + '/lobby/algebra-1?topic=quadratic'],
]) {
  const got = await loc(path)
  ok(`old ${path} is a 301 to the same path`, got === `301 ${to}`, got)
}
const chain = await fresh.newPage()
await chain.goto(OLD + '/packs/algebra-1')
ok('an old /packs link still ends on the lobby page', chain.url() === NEW + '/lobby/algebra-1', chain.url())
const api = await req.get(OLD + '/api/config')
ok('the API still answers on the old address (open tabs keep saving)', api.status() === 200)
const asset = await req.get(OLD + '/app.js', { maxRedirects: 0 })
ok('scripts still load on the old address', asset.status() === 200)
const tokenUrl = seen.find(isHandoff)
const token = new URL(tokenUrl).searchParams.get('t')
ok('a used token is gone', (await req.get(`${NEW}/api/handoff/${token}`)).status() === 404)
await chain.goto(tokenUrl)
await chain.waitForURL((u) => !u.href.includes('/handoff'), { timeout: 10000 }).catch(() => {})
ok('... and its page says so and opens Desq', chain.url().startsWith(NEW + '/?lobby=algebra-1'), chain.url())
ok('only the old address accepts a handoff', (await req.post(NEW + '/api/handoff', { data: { stores: {} } })).status() === 404)
ok('a bad token is refused', (await req.get(`${NEW}/api/handoff/short`)).status() === 404)

// ---------------------------------------------------------------- 4. an empty browser goes straight on
const empty = await browser.newContext()
const ep = await empty.newPage()
const emptyPosts = []
ep.on('request', (r) => {
  if (r.url().endsWith('/api/handoff')) emptyPosts.push(r.url())
})
await ep.goto(OLD + '/')
await ep.waitForURL((u) => u.href.startsWith(NEW), { timeout: 15000 })
ok('an empty browser goes straight on, nothing handed over', ep.url() === NEW + '/' && emptyPosts.length === 0, `${ep.url()} ${emptyPosts.length}`)

// ---------------------------------------------------------------- 5. the file fallback
const fileCtx = await browser.newContext()
const fp = await fileCtx.newPage()
fp.on('pageerror', (e) => errors.push(e.message))
const bundlePath = `${SHOTS}/notebook.json`
fs.writeFileSync(bundlePath, JSON.stringify({ v: 1, stores: { tasks: [task('2026-12-01-file01', 'From a downloaded file', 1)] }, prefs: {}, unsaved: {} }))
await fp.goto(NEW + '/handoff.html')
await fp.setInputFiles('#file', bundlePath)
await fp.waitForURL((u) => !u.href.includes('/handoff'), { timeout: 10000 })
const viaFile = await read(fp, NEW)
ok('a downloaded notebook file can be brought in', ids(viaFile.db.tasks).includes('2026-12-01-file01'))

ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(fails ? `${fails} FAILED` : 'ALL PASS')
process.exit(fails ? 1 : 0)
