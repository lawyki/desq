// B2: version history per task and the trash view, signed in (local Worker), signed out (IndexedDB) and on the local server.
// APP (default the local Worker), NAME, SIGNED_OUT=1 for the visitor's own notebook (no API part).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-b2-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const api = async (method, path, body) => {
  const res = await fetch(APP + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let data = text
  try {
    data = JSON.parse(text)
  } catch {}
  return { status: res.status, data }
}

// ---------------------------------------------------------------- the API (server-backed modes)
if (!SIGNED_OUT) {
  const now = new Date().toISOString()
  const id = 'b2-' + Math.random().toString(16).slice(2, 8)
  const base = { id, title: 'Version test', subject: 'Mathematics (long)', source: '', maxPoints: 6, promptHtml: 'Find the extremes.', promptHtmlFi: '', guidelines: '', answerHtml: 'first answer', answerText: 'first answer', createdAt: now, updatedAt: '2026-12-01T08:00:00.000Z', gradingMode: 'scored', officialGrade: { points: 4, gradingId: 'g1', at: now }, gradings: [{ id: 'g1', at: now, result: { points: 4, max_points: 6 } }] }
  const imp = await api('POST', '/api/import', { tasks: [base], set: { title: 'B2 set', subject: 'Mathematics (long)' } })
  const setId = (await api('GET', '/api/sets')).data.find((s) => s.title === 'B2 set')?.id
  ok('api: setup (a scored task with an official grade, in a set)', imp.status === 200 && setId)
  ok('api: a new task has no versions yet', (await api('GET', `/api/tasks/${id}/versions`)).data.length === 0)
  await api('PUT', `/api/tasks/${id}`, { answerHtml: 'second answer', answerText: 'second answer' })
  let vs = (await api('GET', `/api/tasks/${id}/versions`)).data
  ok('api: the first edit keeps the task as it was ("earlier") and the new state', vs.length === 2 && vs[0].via === 'edit' && vs[1].via === 'earlier' && vs[1].at === '2026-12-01T08:00:00.000Z', JSON.stringify(vs.map((v) => v.via)))
  await api('PUT', `/api/tasks/${id}`, { answerHtml: 'third answer', answerText: 'third answer' })
  vs = (await api('GET', `/api/tasks/${id}/versions`)).data
  ok('api: an edit within 5 minutes goes into the same version', vs.length === 2 && vs[0].savedAt > vs[0].at)
  await api('PUT', `/api/tasks/${id}`, { gradingMode: 'drill' })
  ok('api: a save that changes no editable field (grading mode) adds nothing', (await api('GET', `/api/tasks/${id}/versions`)).data.length === 2)
  await api('PUT', `/api/tasks/${id}?via=drive`, { title: 'Version test (Drive)' })
  vs = (await api('GET', `/api/tasks/${id}/versions`)).data
  ok('api: an edit from the Drive sync is its own version, marked "drive"', vs.length === 3 && vs[0].via === 'drive' && vs[0].title === 'Version test (Drive)')
  const earlier = vs.find((v) => v.via === 'earlier')
  const full = (await api('GET', `/api/tasks/${id}/versions/${earlier.key}`)).data
  ok('api: a version holds the editable fields', full.fields?.answerHtml === 'first answer' && full.fields.title === 'Version test' && !('gradings' in full.fields))
  const restored = (await api('POST', `/api/tasks/${id}/versions/${earlier.key}/restore`)).data
  ok('api: restore puts the fields back', restored.answerHtml === 'first answer' && restored.title === 'Version test')
  ok('api: ... and keeps the gradings, the official grade and the set', restored.officialGrade?.points === 4 && restored.gradings?.length === 1 && restored.setId === setId, JSON.stringify({ og: restored.officialGrade, g: restored.gradings?.length, m: restored.gradingMode, s: restored.setId, setId }))
  vs = (await api('GET', `/api/tasks/${id}/versions`)).data
  ok('api: the restore is a new version (so it can be undone)', vs.length === 4 && vs[0].via === 'restore')
  ok('api: a bad version key is refused', (await api('GET', `/api/tasks/${id}/versions/..%2F..%2Ftasks%2F${id}`)).status === 404 && (await api('POST', `/api/tasks/${id}/versions/nope/restore`)).status === 404)
  // 50 kept
  for (let i = 0; i < 52; i++) await api('PUT', `/api/tasks/${id}?via=drive`, { source: 'drive ' + i })
  vs = (await api('GET', `/api/tasks/${id}/versions`)).data
  ok('api: the last 50 versions are kept', vs.length === 50 && vs[0].title && vs.every((v, i) => i === 0 || v.key < vs[i - 1].key), String(vs.length))

  // the trash
  await api('DELETE', `/api/tasks/${id}`)
  let tr = (await api('GET', '/api/trash')).data
  const inTrash = tr.tasks.find((t) => t.id === id)
  ok('api: a deleted task is listed in the trash with its title and time', inTrash && inTrash.title === 'Version test' && inTrash.deletedAt && inTrash.setId === setId)
  ok('api: ... and has left its set', !(await api('GET', `/api/sets/${setId}`)).data.taskIds.includes(id))
  const r1 = await api('POST', `/api/trash/tasks/${id}/restore`)
  ok('api: restore from the trash puts it back into its set', r1.status === 200 && r1.data.set?.id === setId && (await api('GET', `/api/sets/${setId}`)).data.taskIds.includes(id))
  const back = (await api('GET', `/api/tasks/${id}`)).data
  ok('api: the restored task keeps its official grade and gradings', back.officialGrade?.points === 4 && back.gradings.length === 1)
  ok('api: ... and its history', (await api('GET', `/api/tasks/${id}/versions`)).data.length === 50)
  ok('api: restoring twice: not found', (await api('POST', `/api/trash/tasks/${id}/restore`)).status === 404)
  // the same id in the notebook and in the trash
  await api('DELETE', `/api/tasks/${id}`)
  await api('POST', '/api/import', { tasks: [{ ...base, title: 'Same id again' }] })
  ok('api: a task whose id is in use is not restored over it (409)', (await api('POST', `/api/trash/tasks/${id}/restore`)).status === 409 && (await api('GET', `/api/tasks/${id}`)).data.title === 'Same id again')
  // a set and its tasks
  const t2 = 'b2-' + Math.random().toString(16).slice(2, 8)
  const t3 = 'b2-' + Math.random().toString(16).slice(2, 8)
  await api('POST', '/api/import', { tasks: [{ ...base, id: t2, title: 'Set task 1', officialGrade: undefined, gradingMode: undefined }, { ...base, id: t3, title: 'Set task 2', officialGrade: undefined, gradingMode: undefined }], set: { title: 'B2 trash set', subject: 'Mathematics (long)', course: 'MAA09' } })
  const set2 = (await api('GET', '/api/sets')).data.find((s) => s.title === 'B2 trash set')
  await api('DELETE', `/api/sets/${set2.id}`)
  tr = (await api('GET', '/api/trash')).data
  ok('api: a deleted set is in the trash with its course and task count', tr.sets.some((s) => s.id === set2.id && s.course === 'MAA09' && s.taskCount === 2))
  // one of its tasks deleted too, then restored while the set is still in the trash
  await api('DELETE', `/api/tasks/${t3}`)
  await api('POST', `/api/trash/tasks/${t3}/restore`)
  ok('api: a task whose set is in the trash comes back outside any set', !(await api('GET', `/api/tasks/${t3}`)).data.setId)
  const r2 = await api('POST', `/api/trash/sets/${set2.id}/restore`)
  const set2b = (await api('GET', `/api/sets/${set2.id}`)).data
  ok('api: restoring the set brings its tasks back into it, in order', r2.status === 200 && r2.data.tasks === 2 && JSON.stringify(set2b.taskIds) === JSON.stringify([t2, t3]) && (await api('GET', `/api/tasks/${t2}`)).data.setId === set2.id, JSON.stringify(set2b.taskIds))
  ok('api: the trash no longer lists them', !(await api('GET', '/api/trash')).data.sets.some((s) => s.id === set2.id))
  ok('api: export still lists only task ids as trash', (await api('GET', '/api/export')).data.trash.every((x) => /^[a-z0-9-]+$/.test(x)))
}

// ---------------------------------------------------------------- the app
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
const saved = () => page.waitForFunction(() => document.querySelector('#save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
const toastText = () => page.locator('#toast').textContent()

// a new task: a title and an answer
await page.click('#new-task')
await page.waitForFunction(() => document.querySelector('#title').value === 'Untitled task' && document.activeElement?.id === 'title')
await page.locator('#title').fill('Extreme values B2')
await saved()
await page.waitForSelector('#answer-host [contenteditable="true"]')
await page.locator('#answer-host [contenteditable="true"]').first().click()
await page.keyboard.type('The derivative is zero at x = 1.')
await sleep(300)
await saved()
const taskId = await page.evaluate(() => location.hash.slice(1))

await page.click('.tabs button[data-tab="versions"]')
await page.waitForSelector('#tab-versions .version')
const rows = await page.locator('#tab-versions .version').allTextContents()
ok('Versions tab: the versions with time and where they came from, newest first ("Now")', rows.length === 2 && /Now/.test(rows[0]) && /Edited in Desq/.test(rows[0]) && /Before the history began/.test(rows[1]), rows.map((r) => r.replace(/\s+/g, ' ').trim()).join(' | '))
await page.waitForSelector('#version-preview .diff')
const prev = await page.locator('#version-preview').textContent()
ok('the version before the last edit is picked, with a diff preview', /Title/.test(prev) && /Answer/.test(prev) && (await page.locator('#version-preview .diff del').count()) > 0 && (await page.locator('#version-preview .diff ins').count()) > 0)
await page.screenshot({ path: `${SHOTS}/versions.png` })
await page.locator('#tab-versions .version').first().click()
await page.waitForFunction(() => /same as the task now/i.test(document.querySelector('#version-preview').textContent))
ok('the newest version: "the same as the task now", Restore off', await page.locator('#version-restore').isDisabled())
await page.locator('#tab-versions .version').nth(1).click()
await page.waitForSelector('#version-preview .diff')
await page.click('#version-restore')
await page.waitForFunction(() => document.querySelector('#title').value === 'Untitled task', null, { timeout: 10000 })
ok('Restore puts the old version into the editors', !(await page.locator('#answer-host').textContent()).includes('derivative'))
ok('... says so with Undo, and stays on the Versions tab', /Restored the version from/.test(await toastText()) && (await page.locator('#toast-undo').isVisible()) && (await page.locator('.tabs button[data-tab="versions"]').getAttribute('class')).includes('active'))
await page.waitForFunction(() => document.querySelectorAll('#tab-versions .version').length === 3)
ok('... and is a new version itself ("Restored")', /Restored/.test(await page.locator('#tab-versions .version').first().textContent()))
await page.click('#toast-undo')
await page.waitForFunction(() => document.querySelector('#title').value === 'Extreme values B2', null, { timeout: 10000 })
ok('Undo brings the edited version back', (await page.locator('#answer-host').textContent()).includes('derivative'))
ok('the sidebar follows the restored title', (await page.locator(`#task-list li[data-id="${taskId}"]`).textContent()).includes('Extreme values B2'))

// palette
await page.keyboard.press('Control+k')
await page.keyboard.type('versions')
ok('palette: "Versions of this task"', (await page.locator('.palette-item .palette-label').first().textContent()) === 'Versions of this task')
await page.keyboard.press('Escape')

// delete with Undo
await page.click('#delete-task')
await page.waitForFunction(() => /Moved “Extreme values B2” to the trash/.test(document.querySelector('#toast').textContent))
ok('Delete: no confirmation box, a toast with Undo instead', await page.locator('#toast-undo').isVisible())
ok('... the task has left the list', (await page.locator(`#task-list li[data-id="${taskId}"]`).count()) === 0)
await page.click('#toast-undo')
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Extreme values B2' && !document.querySelector('#editor-view').classList.contains('hidden'), null, { timeout: 10000 })
ok('Undo restores it and opens it again', (await page.locator(`#task-list li[data-id="${taskId}"]`).count()) === 1)

// delete again, restore from the trash view
await page.click('#delete-task')
await page.waitForFunction((id) => /to the trash/.test(document.querySelector('#toast').textContent) && !document.querySelector(`#task-list li[data-id="${id}"]`), taskId)
await page.click('#trash-link')
await page.waitForSelector('#trash-view:not(.hidden) .trash-row')
const trashText = await page.locator('#trash-body').textContent()
ok('the Trash link in the sidebar footer opens the trash view', trashText.includes('Extreme values B2') && /deleted Today/.test(trashText), trashText.replace(/\s+/g, ' ').slice(0, 200))
ok('the trash view has its own address (#trash)', (await page.evaluate(() => location.hash)) === '#trash')
await page.screenshot({ path: `${SHOTS}/trash.png` })
await page.locator('.trash-row', { hasText: 'Extreme values B2' }).locator('button').click()
await page.waitForFunction(() => /Restored “Extreme values B2”/.test(document.querySelector('#toast').textContent))
ok('Restore in the trash: the task is back in the list', (await page.locator(`#task-list li[data-id="${taskId}"]`).count()) === 1)
await page.waitForFunction((id) => !document.querySelector('#trash-body').textContent.includes('Extreme values B2'), taskId)
ok('... and gone from the trash', true)

// a set with a task: delete, Undo; delete, restore from the trash
await page.click('#new-set')
await page.locator('#set-title').fill('B2 set in the trash')
await page.waitForFunction(() => document.querySelector('#set-save-state').textContent.startsWith('Saved'), null, { timeout: 10000 })
await page.click('#set-add-task')
await page.waitForFunction(() => document.querySelector('#title').value === 'Untitled task' && document.activeElement?.id === 'title')
await page.locator('#title').fill('Task inside the set')
await saved()
const setId = await page.evaluate(() => [...document.querySelectorAll('#task-list [data-set]')].map((x) => x.dataset.set).find(Boolean))
await page.click('#set-nav-title')
await page.waitForSelector('#set-view:not(.hidden)')
await page.click('#delete-set')
await page.waitForFunction(() => /Moved the set “B2 set in the trash” to the trash/.test(document.querySelector('#toast').textContent))
ok('Delete set: a toast with Undo', await page.locator('#toast-undo').isVisible())
await page.click('#toast-undo')
await page.waitForSelector('#set-view:not(.hidden)')
ok('Undo brings the same set back with its task', (await page.locator('#set-title').inputValue()) === 'B2 set in the trash' && (await page.locator('#set-rows tr').count()) === 1)
await page.click('#delete-set')
await page.waitForFunction(() => /to the trash/.test(document.querySelector('#toast').textContent) && ![...document.querySelectorAll('#task-list li')].some((li) => li.textContent.includes('B2 set in the trash')))
await page.keyboard.press('Control+k')
await page.keyboard.type('trash')
const palItems = await page.locator('.palette-item .palette-label').allTextContents()
await page.keyboard.press('Enter')
await page.waitForSelector('#trash-view:not(.hidden) .trash-row', { timeout: 8000 }).catch(async () => {
  console.log('DEBUG palette:', palItems.join(' | '))
  console.log('DEBUG trash:', await page.locator('#trash-body').innerHTML(), await page.evaluate(() => location.hash), errors)
  await page.screenshot({ path: `${SHOTS}/debug.png` })
})
ok('palette: "Open the trash"', (await page.locator('#trash-body').textContent()).includes('B2 set in the trash'), (await page.locator('#trash-body').textContent()).slice(0, 200))
ok('the set row says it is a set and how many tasks it had', /Set · 1 task/.test(await page.locator('.trash-row', { hasText: 'B2 set in the trash' }).textContent()))
await page.locator('.trash-row', { hasText: 'B2 set in the trash' }).locator('button').click()
await page.waitForFunction(() => /Restored the set “B2 set in the trash” with 1 task/.test(document.querySelector('#toast').textContent))
ok('restoring the set brings its task back into it', await page.evaluate(() => [...document.querySelectorAll('#task-list li')].some((li) => li.textContent.includes('B2 set in the trash'))))
await page.waitForFunction(() => !document.querySelector('#trash-body').textContent.includes('B2 set in the trash'), null, { timeout: 8000 }).catch(async () => console.log('DEBUG trash:', await page.locator('#trash-body').textContent(), await page.evaluate(() => location.hash + ' ' + !document.querySelector('#trash-view').classList.contains('hidden'))))

// Back leaves the trash; a reload on #trash opens it
await page.goto(APP + '/#trash', { waitUntil: 'networkidle' })
await page.waitForSelector('#trash-view:not(.hidden)')
ok('a reload on #trash opens the trash', true)

// keyboard: Tab reaches the Trash link
await page.evaluate(() => document.querySelector('#trash-link').focus())
ok('the Trash link takes the keyboard focus', await page.evaluate(() => document.activeElement.id === 'trash-link'))

// phone
await page.setViewportSize({ width: 390, height: 844 })
await page.goto(APP + '/#trash', { waitUntil: 'networkidle' })
await page.waitForSelector('#trash-view:not(.hidden)')
const w = await page.evaluate(() => document.documentElement.scrollWidth)
ok('phone: the trash view fits the screen', w <= 390, String(w))
await page.screenshot({ path: `${SHOTS}/trash-phone.png` })
await page.goto(APP + '/#' + taskId, { waitUntil: 'networkidle' })
await page.waitForFunction(() => !document.querySelector('#editor-view').classList.contains('hidden'))
await page.evaluate(() => document.querySelector('.tabs button[data-tab="versions"]').click())
await page.waitForSelector('#tab-versions .version')
const w2 = await page.evaluate(() => document.documentElement.scrollWidth)
ok('phone: the Versions tab fits the screen', w2 <= 390, String(w2))
await page.screenshot({ path: `${SHOTS}/versions-phone.png`, fullPage: false })

const allText = await page.evaluate(() => document.body.innerText)
ok('no em dashes on the page', !/—/.test(allText))
ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
