// Lobbies part 2: "Sort my tasks into lobbies" (a preview, then tasks that match a pack task by their English
// statement get its packRef and move into its level set with answers, gradings and the official score kept; the
// rest stays; Undo puts everything back), the progress page by lobby › topic › level, and the Review lobby filter.
// APP, NAME, SIGNED_OUT=1 (the visitor's notebook, seeded into IndexedDB), CHROME.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-lobbies-sort-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
let fails = 0
const ok = (n, c, x = '') => {
  if (!c) fails++
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
}

const lobby = await (await fetch(APP + '/lobby-data/algebra-1.json')).json()
const quad = lobby.topics.find((t) => t.id === 'quadratic')
const A = quad.sets.find((s) => s.level === '1').tasks[0]
const B = quad.sets.find((s) => s.level === '2').tasks[0]
const C = lobby.topics.find((t) => t.id !== 'quadratic').sets[0].tasks[0]
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString()
const g = (points, max, at, extra = {}) => ({ id: 'g' + Math.random().toString(16).slice(2, 6), at, model: 'mock', result: { points, max_points: max, verdict: 'ok', criteria: [] }, ...extra })
const T = (id, extra) => ({ id, subject: 'Mathematics (long)', source: '', maxPoints: 12, promptHtml: '', promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', createdAt: ago(40), updatedAt: ago(3), gradings: [], lastCheck: null, ...extra })
const official = g(4, 12, ago(3), { official: true })
const SET = '2026-12-09-so0001'
// the same statements as the pack, laid out differently (a paragraph, extra spaces)
const relaid = (html) => `<p>${html.replace(/ /g, '  ')}</p>`
const tasks = [
  T('2026-12-09-st0001', { title: 'My quadratic', gradingMode: 'scored', promptHtml: relaid(A.promptHtml), answerHtml: 'my answer A', answerText: 'my answer A', gradings: [official], officialGrade: { points: 4, max_points: 12, at: official.at, answerHtml: 'my answer A', answerText: 'my answer A', gradingId: official.id }, setId: SET }),
  T('2026-12-09-st0002', { title: 'My harder one', promptHtml: B.promptHtml, answerHtml: 'b', answerText: 'b', gradings: [g(12, 12, ago(1))], setId: SET }),
  T('2026-12-09-st0003', { title: 'Something of my own', promptHtml: 'Prove that the sum of two odd numbers is even, in a way of my own.', answerHtml: 'own', answerText: 'own', gradings: [g(3, 12, ago(2))], setId: SET }),
  T('2026-12-09-st0004', { title: 'Loose match', promptHtml: C.promptHtml, ...(C.parts?.length ? { parts: C.parts.map((p) => ({ label: p.label, maxPoints: p.maxPoints, promptHtml: p.promptHtml, promptHtmlFi: p.promptHtmlFi, answerHtml: '', answerText: '' })) } : {}) }),
]
const sets = [{ id: SET, title: 'My MAA02 session', subject: 'Mathematics (long)', course: 'MAA02', mode: 'practice', taskIds: tasks.slice(0, 3).map((t) => t.id), createdAt: ago(40), updatedAt: ago(40), exam: null }]
if (!SIGNED_OUT) {
  const res = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks, sets }) })
  ok('setup: import', res.ok)
}

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {})
const page = await browser.newPage({ viewport: { width: 1300, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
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
await page.waitForSelector(`#task-list li[data-id="${tasks[0].id}"]`)
const nb = () =>
  page.evaluate(async (signedOut) => {
    if (!signedOut) {
      const [ts, ss] = await Promise.all([fetch('/api/tasks').then((r) => r.json()), fetch('/api/sets').then((r) => r.json())])
      return { tasks: await Promise.all(ts.map((t) => fetch('/api/tasks/' + t.id).then((r) => r.json()))), sets: ss }
    }
    const db = await new Promise((res) => (indexedDB.open('desq', 3).onsuccess = (e) => res(e.target.result)))
    const all = (store) => new Promise((res) => (db.transaction(store).objectStore(store).getAll().onsuccess = (e) => res(e.target.result)))
    const out = { tasks: await all('tasks'), sets: await all('sets') }
    db.close()
    return out
  }, SIGNED_OUT)
const before = await nb()
const keep = (t) => JSON.stringify({ a: t.answerHtml, g: t.gradings, o: t.officialGrade, m: t.gradingMode || 'drill' })

// ---------------------------------------------------------------- 1. the preview
await page.evaluate(() => (location.hash = 'lobbies')) // the sort is offered on the Lobbies page
await page.waitForSelector('#lobbies-view:not(.hidden)')
await page.waitForTimeout(400)
ok('the Lobbies page offers the sort', await page.locator('#sort-offer:not(.hidden)').isVisible())
await page.click('#sort-open')
await page.waitForSelector('#sort-go:not([disabled])', { timeout: 30000 })
const preview = (await page.locator('#sort-body').innerText()).replace(/\s+/g, ' ')
ok('the preview counts the matches', /3 tasks match lobby tasks/.test(preview), preview.slice(0, 160))
ok('it names where they go', /Algebra I › Quadratic equations › I/.test(preview) && /Algebra I › Quadratic equations › II/.test(preview))
ok('and what stays', /1 task matches nothing/.test(preview))
await page.screenshot({ path: SHOTS + '/preview.png' })
let n = await nb()
ok('nothing moved before Move', JSON.stringify(n.sets.map((s) => s.taskIds)) === JSON.stringify(before.sets.map((s) => s.taskIds)))

// ---------------------------------------------------------------- 2. moving, and undo right after
const move = async () => {
  await page.evaluate(() => (document.querySelector('#toast').textContent = ''))
  await page.click('#sort-go')
  await page.waitForFunction(() => /Moved 3 tasks/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 30000 })
  return nb()
}
n = await move()
const byId = (id) => n.tasks.find((t) => t.id === id)
const setOf = (id) => n.sets.find((s) => (s.taskIds || []).includes(id))
ok('matched tasks have the pack task’s packRef', byId(tasks[0].id).packRef === A.packRef && byId(tasks[1].id).packRef === B.packRef && byId(tasks[3].id).packRef === C.packRef)
ok('the quadratic goes to Quadratic equations I', setOf(tasks[0].id)?.title === 'Quadratic equations I' && setOf(tasks[0].id)?.level === '1')
ok('the harder one to Quadratic equations II', setOf(tasks[1].id)?.level === '2' && setOf(tasks[1].id)?.topic === 'quadratic')
ok('the loose one to its own topic', setOf(tasks[3].id)?.lobby === 'algebra-1' && setOf(tasks[3].id)?.topic !== 'quadratic')
ok('answers, gradings and the official score stay', [0, 1].every((i) => keep(byId(tasks[i].id)) === keep(before.tasks.find((t) => t.id === tasks[i].id))))
ok('the unmatched task stays in its set', JSON.stringify(n.sets.find((s) => s.id === SET).taskIds) === JSON.stringify([tasks[2].id]))
ok('it shows under Other sets in the sidebar', (await page.locator('#task-list li.loose-head', { hasText: 'Other sets' }).count()) === 1)
await page.screenshot({ path: SHOTS + '/moved.png' })
await page.click('#toast-undo')
// the undo is done when no lobby set is left and no task has a packRef
for (let i = 0; i < 80; i++) {
  n = await nb()
  if (!n.sets.some((s) => s.lobby && !s.deletedAt) && !n.tasks.some((t) => t.packRef)) break
  await page.waitForTimeout(250)
}
n = await nb()
const live = n.sets.filter((s) => !s.deletedAt)
ok('undo clears the packRefs', tasks.every((t) => !byId(t.id).packRef))
ok('undo puts the tasks back in their set', JSON.stringify(live.find((s) => s.id === SET)?.taskIds) === JSON.stringify(sets[0].taskIds))
ok('undo moves the sets it made to the Trash', live.filter((s) => s.lobby).length === 0, JSON.stringify(live.map((s) => [s.title, s.lobby, s.taskIds.length])))
ok('the loose task is loose again', !live.some((s) => (s.taskIds || []).includes(tasks[3].id)))
ok('answers and gradings untouched by the undo', [0, 1].every((i) => keep(byId(tasks[i].id)) === keep(before.tasks.find((t) => t.id === tasks[i].id))))

// sort again for the rest
await page.click('#sort-open')
await page.waitForSelector('#sort-go:not([disabled])', { timeout: 30000 })
n = await move()

if (process.env.DEBUG) console.log('DEBUG', JSON.stringify(n.tasks.map((t) => [t.id.slice(-4), t.setId?.slice(-6), t.packRef])), JSON.stringify(n.sets.map((s) => [s.id.slice(-6), s.title, s.taskIds.map((x) => x.slice(-4))])))
// ---------------------------------------------------------------- 3. progress and review
await page.evaluate(() => (location.hash = 'progress'))
await page.waitForSelector('#progress-body .stats', { timeout: 15000 })
await page.evaluate(() => document.querySelector('#progress-body .pg-more')?.setAttribute('open', '')) // every topic and set is under "More"
await page.waitForSelector('#progress-body .pg-lobby', { timeout: 15000 }).catch(async (e) => { await page.screenshot({ path: SHOTS + '/progress-fail.png' }); console.log('URL', page.url(), (await page.locator('#progress-body').innerText()).slice(0, 300)); throw e })
const prog = await page.locator('#progress-body').innerText()
ok('progress groups by lobby, topic and level', /By lobby, topic and level/i.test(prog) && /Algebra I/.test(prog) && /Quadratic equations/.test(prog))
ok('other sets stay by course', /Other sets, by course/i.test(prog) && /My MAA02 session/.test(prog))
await page.screenshot({ path: SHOTS + '/progress.png', fullPage: true })
await page.evaluate(() => (location.hash = 'review'))
await page.waitForSelector('#review-filter-wrap:not(.hidden)')
const titles = () => page.locator('#review-list .rv-title').allTextContents()
ok('review shows both low tasks', (await titles()).length === 2, (await titles()).join(' | '))
await page.selectOption('#review-lobby', 'algebra-1')
ok('the Algebra I filter keeps the lobby task', JSON.stringify(await titles()) === JSON.stringify(['My quadratic']), (await titles()).join(' | '))
await page.selectOption('#review-lobby', 'none')
ok('"Not in a lobby" keeps the other', JSON.stringify(await titles()) === JSON.stringify(['Something of my own']), (await titles()).join(' | '))
await page.screenshot({ path: SHOTS + '/review.png' })

ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(fails ? `${fails} FAILED` : 'ALL PASS')
process.exit(fails ? 1 : 0)
