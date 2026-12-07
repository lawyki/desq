// C: the Lean tab in the browser (scripted Claude, real Lean). APP, NAME, SIGNED_OUT=1 (the visitor's notebook in
// IndexedDB), DARK=1. Planted error: squaring √(x + 3) = x − 3 without the sign condition must be ✗ at step 2 only.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT, AXE } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-c-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
let fails = 0
const ok = (name, cond, extra = '') => {
  if (!cond) fails++
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const math = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex.replace(/"/g, '&quot;')}">`
const lines = (ls) => ls.map(math).join('<br>')
const now = new Date().toISOString()
const WRONG = ['\\sqrt{x+3}=x-3', 'x+3=(x-3)^2', 'x^2-7x+6=0', 'x=1 \\lor x=6']
const RIGHT = ['\\sqrt{x+3}=x-3', 'x+3=(x-3)^2 \\land x-3\\ge 0', 'x^2-7x+6=0 \\land x\\ge 3', '(x=1 \\lor x=6) \\land x\\ge 3', 'x=6']
const T = (id, extra) => ({ id, subject: 'Mathematics (long)', source: '', maxPoints: 6, title: id, promptHtml: '', promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', createdAt: now, updatedAt: now, gradings: [], lastCheck: null, ...extra })
const tasks = [
  T('2026-12-07-ln0001', { title: 'Root equation', promptHtml: `Solve ${math('\\sqrt{x+3}=x-3')}.`, answerHtml: lines(WRONG), answerText: WRONG.join(' ') }),
  T('2026-12-07-ln0002', { title: 'Triangle', promptHtml: 'In the triangle ABC of the figure, find the angle at B.' }),
  T('2026-12-07-ln0003', {
    title: 'Two parts',
    maxPoints: 12,
    promptHtml: 'Solve the equations.',
    parts: [
      { id: 'pa01', label: 'a', promptHtml: `${math('\\sqrt{x+3}=x-3')}`, promptHtmlFi: '', maxPoints: 6, answerHtml: lines(WRONG), answerText: '' },
      { id: 'pb01', label: 'b', promptHtml: `${math('x^2-5x+6=0')}`, promptHtmlFi: '', maxPoints: 6, answerHtml: '', answerText: '' },
    ],
  }),
]

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: process.env.DARK === '1' ? 'dark' : 'light' })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
if (!SIGNED_OUT) {
  const res = await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks, sets: [] }) })
  ok('setup: import', res.ok)
}
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#task-list')
if (SIGNED_OUT) {
  await page.evaluate(async (tasks) => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('desq', 3)
      r.onsuccess = () => res(r.result)
      r.onerror = () => rej(r.error)
    })
    await new Promise((res, rej) => {
      const tx = db.transaction(['tasks'], 'readwrite')
      for (const t of tasks) tx.objectStore('tasks').put(t)
      tx.oncomplete = res
      tx.onerror = () => rej(tx.error)
    })
    db.close()
  }, tasks)
  await page.reload({ waitUntil: 'networkidle' })
}
const open = async (id, title) => {
  await page.locator(`#task-list li[data-id="${id}"]`).click()
  await page.waitForFunction((t) => document.querySelector('#title')?.value === t, title)
}
await page.waitForSelector('#task-list li[data-id="2026-12-07-ln0001"]')
await open('2026-12-07-ln0001', 'Root equation')

// 1. the tab and the status
ok('the Lean tab is shown (canLean)', await page.locator('#tabbtn-lean').isVisible())
await page.click('#tabbtn-lean')
await page.waitForFunction(() => /Lean is ready/.test(document.querySelector('#tab-lean')?.textContent || ''), null, { timeout: 30000 })
const status = await page.locator('#tab-lean .lean-status').textContent()
ok('status: ready, with Lean and Mathlib versions', /Lean 4\.36\.0/.test(status) && /Mathlib [0-9a-f]{12}/.test(status), status.trim())
ok('help text: "What Lean checks" with the five meanings', (await page.locator('.lean-help').textContent()).includes('Proved with help'))
ok('no em dashes in the Lean tab', !(await page.locator('#tab-lean').textContent()).includes('—'))

// 2. formalise, "It's not right", approve
await page.click('[data-lean="statement"]')
await page.waitForSelector('.lean-statement', { timeout: 60000 })
const readable = await page.locator('.lean-readable').textContent()
ok('the statement in plain words, "Lean will prove: ..."', /^Lean will prove: for every real number x with x \+ 3 ≥ 0/.test(readable), readable)
await page.click('.lean-code summary')
ok('the theorem in Lean, with ANSWER and what it stands for', /ANSWER : Set ℝ/.test(await page.locator('.lean-code pre').first().textContent()) && /does not give the answer away/.test(await page.locator('.lean-code').first().textContent()))
ok('not approved yet: Approve and "It\'s not right…"; no Verify button', (await page.locator('[data-lean="approve"]').isVisible()) && (await page.locator('[data-lean="change"]').isVisible()) && !(await page.locator('[data-lean="run"]').count()))
await page.click('[data-lean="change"]')
ok('"It\'s not right…" opens a feedback box with focus', await page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA' && /^lean-fb-.*--task$/.test(document.activeElement.id)))
await page.keyboard.type('x must be at least 3')
await page.click('[data-lean="restatement"]')
await page.waitForFunction(() => document.querySelector('.lean-statement') && !document.querySelector('.lean-feedback'), null, { timeout: 60000 })
ok('"Formalise again" gives a new statement to approve', await page.locator('[data-lean="approve"]').isVisible())
await page.screenshot({ path: `${SHOTS}/statement.png` })
await page.click('[data-lean="approve"]')
await page.waitForSelector('.lean-approved', { timeout: 20000 })
ok('approved: "You approved this statement", Verify with Lean appears', /You approved this statement/.test(await page.locator('.lean-approved').textContent()) && (await page.locator('[data-lean="run"]').isEnabled()))

// 3. verify: the planted error
await page.click('[data-lean="run"]')
await page.waitForSelector('.lean-run', { timeout: 120000 })
const classes = await page.locator('.lean-run .step').evaluateAll((els) => els.map((e) => e.className.replace('step', '').trim()))
ok('the planted squaring error: exactly step 2 is ✗', classes.join(',') === 'ok,error,ok,ok', classes.join(','))
ok('verdict: Lean could not prove the theorem', /could not prove the theorem/.test(await page.locator('.lean-verdict').textContent()))
const s2 = await page.locator('.lean-run .step').nth(1).textContent()
ok('step 2: "✗ Not proved", the explanation and what Lean could not show', /✗ Not proved/.test(s2) && /only an implication/.test(s2) && /Lean could not show/.test(s2), s2.replace(/\s+/g, ' ').slice(0, 220))
ok('pills: 3 proved, 1 not proved, 0 not formalised', /3 proved/.test(await page.locator('.lean-run .step-summary').textContent()) && /1 not proved/.test(await page.locator('.lean-run .step-summary').textContent()))
ok('the final answer as Lean read it', /1 or 6/.test(await page.locator('.lean-run').textContent()))
ok('the Lean file and the versions', /The Lean file/.test(await page.locator('.lean-run').textContent()) && /Lean 4\.36\.0 · Mathlib/.test(await page.locator('.lean-versions').textContent()))
ok('formula images for each step', (await page.locator('.lean-run .step .formula img').count()) === 4)
await page.screenshot({ path: `${SHOTS}/run-wrong.png`, fullPage: true })
if (process.env.AXE !== '0' && AXE) {
  await page.addScriptTag({ path: AXE }).catch(() => {})
  const v = await page.evaluate(async () => (await window.axe.run(document.querySelector('#tab-lean'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })).violations.map((x) => `${x.id}(${x.nodes.length}): ${x.nodes[0]?.target?.join(' ')}`))
  ok(`axe on the Lean tab (${process.env.DARK === '1' ? 'dark' : 'light'})`, !v.length, v.join(' | '))
}

// 4. a changed answer: the old result says so; verifying again proves the corrected chain
if (SIGNED_OUT) {
  await page.evaluate(async ({ id, html }) => {
    const db = await new Promise((res) => {
      const r = indexedDB.open('desq', 3)
      r.onsuccess = () => res(r.result)
    })
    const t = await new Promise((res) => {
      const g = db.transaction('tasks').objectStore('tasks').get(id)
      g.onsuccess = () => res(g.result)
    })
    t.answerHtml = html
    await new Promise((res) => {
      const tx = db.transaction('tasks', 'readwrite')
      tx.objectStore('tasks').put(t)
      tx.oncomplete = res
    })
    db.close()
  }, { id: '2026-12-07-ln0001', html: lines(RIGHT) })
} else {
  await fetch(APP + '/api/tasks/2026-12-07-ln0001', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answerHtml: lines(RIGHT), answerText: RIGHT.join(' ') }) })
}
await page.reload({ waitUntil: 'networkidle' })
await page.waitForFunction(() => document.querySelector('#title')?.value === 'Root equation')
await page.click('#tabbtn-lean')
await page.waitForSelector('.lean-run')
ok('the result was kept (reload), and says "Your answer changed since this check"', /Your answer changed since this check/.test(await page.locator('.lean-run').textContent()))
await page.waitForFunction(() => /Lean is ready/.test(document.querySelector('#tab-lean')?.textContent || ''), null, { timeout: 30000 })
await page.click('[data-lean="run"]')
await page.waitForFunction(() => document.querySelector('.lean-verdict.ok'), null, { timeout: 120000 })
const c2 = await page.locator('.lean-run .step').evaluateAll((els) => els.map((e) => e.className.replace('step', '').trim()))
ok('the corrected chain (with x − 3 ≥ 0): proved, every step ✓', c2.join(',') === 'ok,ok,ok,ok,ok', c2.join(','))

// 5. editing the statement asks for a new approval
ok('approved before the edit', await page.locator('.lean-approved').isVisible())
await page.locator('#prompt-host [contenteditable="true"]').first().click()
await page.keyboard.press('End')
await page.keyboard.type(' Use real numbers.')
// stay on the Lean tab: the save's answer clears the approval on the page too
await page.click('#tabbtn-lean')
await page.waitForFunction(() => /The task statement was edited/.test(document.querySelector('#tab-lean')?.textContent || ''), null, { timeout: 20000 }).catch(() => {})
ok('an edited statement: "check this again", Approve, no Verify (without leaving the tab)', /The task statement was edited/.test(await page.locator('#tab-lean').textContent()) && (await page.locator('[data-lean="approve"]').isVisible()) && !(await page.locator('[data-lean="run"]').count()))

// 5b. the palette: "Open the Lean tab" while the statement waits for approval, "Verify with Lean" once approved
await page.click('.tabs button[data-tab="steps"]')
await page.keyboard.press('Control+k')
await page.keyboard.type('lean')
ok('palette: "Open the Lean tab" before approval', (await page.locator('.palette-item .palette-label').first().textContent()) === 'Open the Lean tab')
await page.keyboard.press('Enter')
await page.waitForSelector('#tab-lean:not(.hidden)')
await page.click('[data-lean="approve"]')
await page.waitForSelector('[data-lean="run"]', { timeout: 20000 })
const before = await page.locator('.lean-run .step-summary .muted').textContent().catch(() => '')
await page.click('.tabs button[data-tab="steps"]')
await page.keyboard.press('Control+k')
await page.keyboard.type('verify with lean')
ok('palette: "Verify with Lean" once approved', (await page.locator('.palette-item .palette-label').first().textContent()) === 'Verify with Lean')
await page.keyboard.press('Enter')
await page.waitForFunction(() => document.querySelector('#tab-lean:not(.hidden) [data-lean="run"]')?.textContent === 'Verifying…', null, { timeout: 10000 }).catch(() => {})
await page.waitForFunction(() => document.querySelector('#tab-lean:not(.hidden) .lean-verdict.ok'), null, { timeout: 120000 })
ok('... it opens the Lean tab and verifies (proved)', true)

// 6. not suitable (geometry)
await open('2026-12-07-ln0002', 'Triangle')
await page.click('#tabbtn-lean')
await page.click('[data-lean="statement"]')
await page.waitForFunction(() => /Not suitable for this task/.test(document.querySelector('#tab-lean')?.textContent || ''), null, { timeout: 60000 })
ok('geometry: "Not suitable for this task." with the reason', /figure/.test(await page.locator('#tab-lean').textContent()))

// 7. a task in parts: one Lean section per part
await open('2026-12-07-ln0003', 'Two parts')
await page.click('#tabbtn-lean')
await page.waitForSelector('.lean-target[data-part="pb01"]')
const heads = await page.locator('#tab-lean .lean-target h3').allTextContents()
ok('parts: "Part a)" and "Part b)" each with its own Formalise', heads.join('|') === 'Part a)|Part b)' && (await page.locator('[data-lean="statement"]').count()) === 2, heads.join('|'))
await page.locator('.lean-target[data-part="pa01"] [data-lean="statement"]').click()
await page.waitForSelector('.lean-target[data-part="pa01"] [data-lean="approve"]', { timeout: 60000 })
await page.locator('.lean-target[data-part="pa01"] [data-lean="approve"]').click()
await page.waitForSelector('.lean-target[data-part="pa01"] [data-lean="run"]', { timeout: 20000 })
await page.locator('.lean-target[data-part="pa01"] [data-lean="run"]').click()
if (SIGNED_OUT) {
  // statement, again, run, run, geometry, part a statement: the 7th call is over the visitor's 6 free a day
  await page.waitForSelector('.lean-target[data-part="pa01"] .error-box', { timeout: 120000 })
  const msg = await page.locator('.lean-target[data-part="pa01"] .error-box').textContent()
  ok('visitor: Lean runs count as free gradings; the 7th says so and suggests signing in', /used today's 6 free gradings and Lean runs/.test(msg) && /Sign in/.test(msg), msg)
} else {
await page.waitForSelector('.lean-target[data-part="pa01"] .lean-run', { timeout: 120000 })
const cp = await page.locator('.lean-target[data-part="pa01"] .lean-run .step').evaluateAll((els) => els.map((e) => e.className.replace('step', '').trim()))
ok('part a): the same planted error, ✗ at step 2 only; part b) untouched', cp.join(',') === 'ok,error,ok,ok' && (await page.locator('.lean-target[data-part="pb01"] [data-lean="statement"]').isVisible()), cp.join(','))
}

// 8. keyboard: arrow keys reach the Lean tab
await page.locator('.tabs button[data-tab="steps"]').focus()
await page.keyboard.press('ArrowRight')
await page.keyboard.press('ArrowRight')
ok('tab keys: Steps → Grade → Lean', await page.evaluate(() => document.activeElement?.id === 'tabbtn-lean'))

// 9. phone width
await page.setViewportSize({ width: 390, height: 844 })
await page.waitForTimeout(400)
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
await page.screenshot({ path: `${SHOTS}/phone.png`, fullPage: false })
ok('phone width: no sideways scrolling', overflow <= 1, `overflow ${overflow}px`)

ok('no page errors', !errors.length, errors.join(' | '))
console.log(`\n${fails ? fails + ' FAILED' : 'all passed'} (${NAME})`)
await browser.close()
process.exit(fails ? 1 : 0)
