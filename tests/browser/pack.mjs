// The free Algebra I pack: its public page lists the 26 tasks with an EN/FI switch and sealed answers;
// "Add to my Desq notebook" (/?pack=algebra-1), the start-screen button and the palette copy the four sets into
// the notebook in order, with T1 tasks scored; adding again makes no duplicates.
// APP, NAME, SIGNED_OUT=1 (IndexedDB notebook), CHROME (a browser to use instead of Playwright's own).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-pack-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
let fails = 0
const ok = (n, c, x = '') => {
  if (!c) fails++
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
}
const pack = JSON.parse(fs.readFileSync(new URL('../../public/packs/algebra-1.json', import.meta.url), 'utf8'))
const counts = pack.sets.map((s) => s.tasks.length)

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {})
const page = await browser.newPage({ viewport: { width: 1300, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const dialogs = []
page.on('dialog', (d) => {
  dialogs.push(d.message())
  d.accept()
})

// 1. the public page
await page.goto(APP + '/packs/algebra-1.html', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.task', { timeout: 20000 })
ok('the pack page lists every task', (await page.locator('.task').count()) === counts.reduce((a, b) => a + b, 0), String(await page.locator('.task').count()))
ok('the map has a column per set', (await page.locator('.map .col').count()) === pack.sets.length)
ok('answers start sealed', (await page.locator('#sets details[open]').count()) === 0)
await page.click('#l-fi')
ok('Suomi shows the Finnish statements', /Ratkaise|Kehitä|Määritä|Sievennä/.test(await page.locator('#sets').innerText()))
await page.click('#all')
ok('"Open all answers" opens every answer', (await page.locator('#sets details[open]').count()) === (await page.locator('#sets details').count()))
await page.screenshot({ path: SHOTS + '/page.png' })
await page.setViewportSize({ width: 390, height: 844 })
ok('the page fits a phone', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
await page.setViewportSize({ width: 1300, height: 900 })
ok('the add button points at the notebook', (await page.getAttribute('#add', 'href')) === '../?pack=algebra-1')

// 2. adding it from the link
await page.goto(APP + '/?pack=algebra-1', { waitUntil: 'networkidle' })
await page.waitForFunction(() => /Added the Algebra I pack/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 60000 })
ok('it asked first, counting sets and tasks', /4 sets with 26 tasks/.test(dialogs.at(-1) || ''), dialogs.at(-1))
ok('signed out, the question says where they are kept', !SIGNED_OUT || /stay in this browser/.test(dialogs.at(-1) || ''))
ok('the ?pack= is gone from the address', !page.url().includes('pack='))
const sets = await page.evaluate(async (signedOut) => {
  if (!signedOut) return (await fetch('/api/sets').then((r) => r.json())).map((s) => ({ title: s.title, n: s.taskIds.length, ids: s.taskIds }))
  const db = await new Promise((res) => (indexedDB.open('desq', 3).onsuccess = (e) => res(e.target.result)))
  const all = await new Promise((res) => (db.transaction('sets').objectStore('sets').getAll().onsuccess = (e) => res(e.target.result)))
  db.close()
  return all.map((s) => ({ title: s.title, n: s.taskIds.length, ids: s.taskIds }))
}, SIGNED_OUT)
const mine = pack.sets.map((p) => sets.find((s) => s.title === p.title))
ok('all four sets are there', mine.every(Boolean), sets.map((s) => s.title).join(' | '))
ok('with their tasks', mine.every((s, i) => s && s.n === counts[i]), mine.map((s) => s?.n).join(','))
const getTask = (id) =>
  page.evaluate(async ([id, signedOut]) => {
    if (!signedOut) return fetch('/api/tasks/' + id).then((r) => r.json())
    const db = await new Promise((res) => (indexedDB.open('desq', 3).onsuccess = (e) => res(e.target.result)))
    const t = await new Promise((res) => (db.transaction('tasks').objectStore('tasks').get(id).onsuccess = (e) => res(e.target.result)))
    db.close()
    return t
  }, [id, SIGNED_OUT])
const firstOfSet2 = await getTask(mine[1].ids[0])
ok('tasks keep their order', firstOfSet2.title === pack.sets[1].tasks[0].title, firstOfSet2.title)
const t1 = await getTask(mine[0].ids[2])
ok('a T1 task is scored', t1.title.startsWith('T1') && t1.gradingMode === 'scored', `${t1.title} ${t1.gradingMode}`)
ok('with both languages and its guidelines', Boolean(t1.promptHtml && t1.promptHtmlFi && /^Answer/.test(t1.guidelines)))
ok('the first set opened', await page.locator('#set-view:not(.hidden)').isVisible())
await page.screenshot({ path: SHOTS + '/added.png' })

// 3. adding again: nothing doubles
dialogs.length = 0
await page.goto(APP + '/?pack=algebra-1', { waitUntil: 'networkidle' })
await page.waitForFunction(() => /already in your notebook/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 20000 })
ok('a second add asks nothing and says it is there', dialogs.length === 0)
const after = await page.evaluate(async (signedOut) => {
  if (!signedOut) return (await fetch('/api/sets').then((r) => r.json())).length
  const db = await new Promise((res) => (indexedDB.open('desq', 3).onsuccess = (e) => res(e.target.result)))
  const n = await new Promise((res) => (db.transaction('sets').objectStore('sets').count().onsuccess = (e) => res(e.target.result)))
  db.close()
  return n
}, SIGNED_OUT)
ok('no duplicate sets', after === sets.length, `${sets.length} → ${after}`)

ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(fails ? `${fails} FAILED` : 'ALL PASS')
process.exit(fails ? 1 : 0)
