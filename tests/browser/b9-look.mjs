// B9 + B10: dark mode (system, toggle, palette, no flash, formulas and editors in the dark, print stays light),
// focus rings, Undo for reordering (presses close together are one undo), skeletons while loading and grading,
// empty states that say what to do, the meta row that does not jump, tabs as a tab list, labelled editors,
// an axe audit (WCAG 2.1 AA + best practice) of the main views in both themes, and phone width.
// APP (default the local Worker), NAME, SIGNED_OUT=1.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { OUT, AXE } from './lib.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP || 'http://localhost:8787'
const NAME = process.env.NAME || 'worker'
const SIGNED_OUT = process.env.SIGNED_OUT === '1'
const SHOTS = `${OUT}/shots-b9-${NAME}`
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString()
const m = (tex) => `<img src="/math.svg?latex=${encodeURIComponent(tex)}" alt="${tex}">`
const T = (id, title, extra = {}) => ({ id, title, subject: 'Mathematics (long)', source: 'K2025 5', maxPoints: 12, promptHtml: `<p>Find the extremes of ${m('x^3-3x')}</p>`, promptHtmlFi: '', guidelines: '', answerHtml: `<p>Derivative ${m("3x^2-3")}</p>`, answerText: 'd', createdAt: ago(3), updatedAt: ago(1), gradings: [], lastCheck: null, ...extra })
const A = '2026-12-07-lk000a', B = '2026-12-07-lk000b', C = '2026-12-07-lk000c', D = '2026-12-07-lk000d'
const SET = '2026-12-07-lks001'
const tasks = [T(A, 'Look A', { setId: SET }), T(B, 'Look B', { setId: SET }), T(C, 'Look C', { setId: SET }), T(D, 'Look loose')]
const sets = [{ id: SET, title: 'Look set', subject: 'Mathematics (long)', course: 'MAA06', mode: 'practice', taskIds: [A, B, C], createdAt: ago(3), updatedAt: ago(3), exam: null }]
if (!SIGNED_OUT) ok('setup: import', (await fetch(APP + '/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks, sets }) })).ok)

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: 'dark' })
const page = await ctx.newPage()
await page.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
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
await page.waitForSelector(`#task-list li[data-id="${A}"]`)
const theme = () => page.evaluate(() => document.documentElement.dataset.theme)
const bg = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)

// ---- theme
ok('the system is dark: the page is dark', (await theme()) === 'dark' && (await bg()) === 'rgb(18, 20, 23)', await bg())
// the header button flips between light and dark; Settings keeps "System" as a third choice
ok('the header toggle offers the light theme', /light/.test(await page.getAttribute('#theme-btn', 'aria-label')))
await page.click('#theme-btn')
ok('the toggle: dark, then light', (await theme()) === 'light' && (await page.evaluate(() => localStorage.getItem('desq-theme'))) === 'light')
await page.click('#theme-btn')
ok('then dark', (await theme()) === 'dark' && (await page.evaluate(() => localStorage.getItem('desq-theme'))) === 'dark')
await page.evaluate(() => (location.hash = 'settings'))
await page.waitForSelector('#settings-view:not(.hidden)')
await page.click('#theme-seg [data-theme-choice="system"]')
ok('Settings: back to the system', (await theme()) === 'dark' && (await page.evaluate(() => localStorage.getItem('desq-theme'))) === null && (await page.getAttribute('#theme-seg [data-theme-choice="system"]', 'aria-pressed')) === 'true')
await page.evaluate(() => (location.hash = ''))
await sleep(200)
// the palette
const palette = async (q) => {
  await page.keyboard.press('Control+k')
  await page.fill('.palette:not(.sheet) .palette-input', q)
  await sleep(150)
  const labels = await page.locator('.palette-item .palette-label').allTextContents()
  return labels
}
let labels = await palette('theme')
ok('the palette offers dark and light, not the current choice', labels.includes('Dark theme') && labels.includes('Light theme') && !labels.includes('Theme: follow the system'), labels.join(' / '))
await page.fill('.palette:not(.sheet) .palette-input', 'light theme')
await sleep(150)
await page.keyboard.press('Enter')
await sleep(100) // a palette command runs in a task of its own, right after the key
ok('"Light theme" from the palette', (await theme()) === 'light' && (await page.evaluate(() => localStorage.getItem('desq-theme'))) === 'light')
labels = await palette('theme')
ok('then it offers "follow the system"', labels.includes('Theme: follow the system') && !labels.includes('Light theme'))
await page.keyboard.press('Escape')
// a saved choice beats the system, before any script of the app runs (no flash)
await page.route('**/app.js', (r) => r.abort())
await page.reload()
await sleep(300)
ok('the saved light theme is there before app.js (no dark flash)', (await theme()) === 'light' && (await bg()) === 'rgb(246, 246, 243)')
await page.evaluate(() => localStorage.setItem('desq-theme', 'dark'))
await page.reload()
await sleep(300)
ok('a saved dark theme is set before app.js too', (await theme()) === 'dark')
ok('the task list shows skeleton rows until the tasks are loaded', (await page.locator('#task-list li.skeleton').count()) >= 3 && (await page.getAttribute('#task-list', 'aria-busy')) === 'true')
await page.unroute('**/app.js')
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector(`#task-list li[data-id="${A}"]`)
ok('skeletons gone once loaded, aria-busy removed', (await page.locator('#task-list li.skeleton').count()) === 0 && (await page.getAttribute('#task-list', 'aria-busy')) === null)
// another tab changing the theme
await page.evaluate(() => {
  localStorage.setItem('desq-theme', 'light')
  window.dispatchEvent(new StorageEvent('storage', { key: 'desq-theme', newValue: 'light' }))
})
ok('a change in another tab follows here', (await theme()) === 'light' && /dark/.test(await page.getAttribute('#theme-btn', 'aria-label')))
await page.evaluate(() => localStorage.removeItem('desq-theme'))
await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'desq-theme', newValue: null })))
// following the system when it changes
await page.emulateMedia({ colorScheme: 'light' })
await sleep(100)
ok('the system turns light: the page follows', (await theme()) === 'light')
await page.emulateMedia({ colorScheme: 'dark' })
await sleep(100)
ok('and dark again', (await theme()) === 'dark')

// ---- in the dark: formulas, editors, print
await page.click(`#task-list li[data-id="${A}"]`)
await page.waitForSelector('#answer-host img[src*="/math.svg"]')
await sleep(500)
const filt = (sel) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).filter, sel)
ok('formula images are inverted in the dark', /invert/.test(await filt('#answer-host img[src*="/math.svg"]')), await filt('#answer-host img[src*="/math.svg"]'))
await page.emulateMedia({ media: 'print', colorScheme: 'dark' })
ok('but not when printing', (await filt('#answer-host img[src*="/math.svg"]')) === 'none')
await page.emulateMedia({ media: 'screen', colorScheme: 'dark' })
ok('the editors are labelled for screen readers', (await page.getAttribute('#answer-host .rich-text-editor', 'aria-label')) === 'Your answer' && (await page.getAttribute('#prompt-host .rich-text-editor', 'aria-label')) === 'Task statement')
await page.click('#answer-host [contenteditable]')
await page.keyboard.press('Control+End')
await page.keyboard.press('Control+e')
await page.waitForSelector('.math-editor-equation-field', { timeout: 5000 }).catch(() => {})
await page.keyboard.type('x+1')
const eq = await page.evaluate(() => {
  const el = document.querySelector('.math-editor-equation-field')
  if (!el) return null
  const cs = getComputedStyle(el)
  return { bg: cs.backgroundColor, color: cs.color }
})
ok('the formula field is dark with light text', eq && eq.bg !== 'rgb(255, 255, 255)' && eq.color === 'rgb(231, 233, 236)', JSON.stringify(eq))
await page.waitForSelector('.rich-text-editor-toolbar-root [data-testid="toolbar"]', { state: 'attached', timeout: 4000 }).catch(() => {})
const tb = await page.evaluate(() => {
  const el = document.querySelector('.rich-text-editor-toolbar-root [data-testid="toolbar"]')
  return el ? getComputedStyle(el).filter : 'no toolbar'
})
ok('the formula toolbar follows the dark theme', /invert/.test(tb), tb)
await page.screenshot({ path: `${SHOTS}/dark-formula-editor.png` })
await page.keyboard.press('Escape')
await page.keyboard.press('Escape')
await page.click('#title')
await sleep(1500)

// ---- focus rings
await page.click('#title')
await page.keyboard.press('Tab')
const ring = async () => page.evaluate(() => {
  const el = document.activeElement
  const cs = getComputedStyle(el)
  return { tag: el.tagName, id: el.id, style: cs.outlineStyle, width: cs.outlineWidth, shadow: cs.boxShadow }
})
let r = await ring()
ok('a focused control has a visible ring', r.style === 'solid' && r.width === '2px', JSON.stringify(r))
await page.focus('#print-task')
await page.keyboard.press('Shift+Tab')
await page.keyboard.press('Tab')
r = await ring()
ok('a button reached by Tab has the ring', r.id === 'print-task' && r.style === 'solid' && r.width === '2px', JSON.stringify(r))
await page.focus('#title')
await page.keyboard.press('Shift+Tab')
await page.keyboard.press('Tab')
r = await ring()
ok('the title shows an underline instead of a box', r.id === 'title' && r.style === 'none' && /2px/.test(r.shadow), JSON.stringify(r))

// ---- tabs as a tab list
const tabSel = () => page.evaluate(() => [...document.querySelectorAll('.tabs [role="tab"]')].map((b) => `${b.dataset.tab}:${b.getAttribute('aria-selected')}:${b.tabIndex}`).join(' '))
ok('tabs have tab roles and one is selected', /^steps:true:0( \w+:false:-1)+$/.test(await tabSel()), await tabSel())
await page.focus('#tabbtn-steps')
await page.keyboard.press('ArrowRight')
ok('→ selects the next tab and shows its panel', (await tabSel()).startsWith('steps:false:-1 grade:true:0') && !(await page.locator('#tab-grade').evaluate((e) => e.classList.contains('hidden'))) && (await page.evaluate(() => document.activeElement.id)) === 'tabbtn-grade')
await page.keyboard.press('End')
ok('End goes to the last tab', (await tabSel()).endsWith('versions:true:0'))
await page.keyboard.press('ArrowRight')
ok('→ wraps around to the first', (await tabSel()).startsWith('steps:true:0'))
ok('panels are tab panels you can reach', (await page.evaluate(() => [...document.querySelectorAll('.tab-body')].every((p) => p.getAttribute('role') === 'tabpanel' && p.tabIndex === 0))))

// ---- the meta row does not jump while saving or grading
const pos = () => page.evaluate(() => ['#delete-task', '#print-task'].map((s) => { const b = document.querySelector(s).getBoundingClientRect(); return `${Math.round(b.x)},${Math.round(b.y)}` }).join(' '))
const before = await pos()
await page.click('#source')
await page.keyboard.type(' x')
await sleep(100)
const editing = await page.textContent('#save-state')
const during = await pos()
await sleep(2500)
const after = await pos()
ok('typing ("Editing…") and saving do not move the buttons', before === during && during === after && /Editing/.test(editing), `${before} | ${during} | ${after}`)
// grading: a skeleton while it runs, and the row stays put
const canGrade = await page.evaluate(() => !document.querySelector('#grade-btn').disabled)
if (canGrade) {
  await page.route('**/grade', async (route) => {
    await sleep(1500)
    await route.continue()
  })
  await page.click('#grade-btn')
  await sleep(500)
  ok('a skeleton in the Grade tab while grading', (await page.locator('#tab-grade .skel-block .skel').count()) >= 3 && /grading/i.test(await page.textContent('#tab-grade [role="status"]')))
  await page.waitForSelector('#tab-grade .score, #tab-grade .num, #tab-grade .grade-error, #tab-grade p.err', { timeout: 20000 }).catch(() => {})
  await sleep(500)
  ok('the skeleton is gone when the grading is in', (await page.locator('#tab-grade .skel-block').count()) === 0)
  ok('a grading coming in does not move the buttons', (await pos()) === after, `${after} → ${await pos()}`)
  await page.unroute('**/grade')
} else ok('grading is not available here (no key): skeleton check skipped', true)

// ---- Undo for moving a task in its set (Alt+↑/↓)
const order = () => page.evaluate((sid) => [...document.querySelectorAll(`#task-list li[data-in-set="${sid}"][data-id]`)].map((li) => li.querySelector('.t-title')?.textContent || li.dataset.id), SET)
ok('the set starts A, B, C', JSON.stringify(await order()) === JSON.stringify(['Look A', 'Look B', 'Look C']), (await order()).join(', '))
await page.focus(`#task-list li[data-id="${A}"]`)
await page.keyboard.press('Alt+ArrowDown')
await sleep(250)
await page.focus(`#task-list li[data-id="${A}"]`)
await page.keyboard.press('Alt+ArrowDown')
await sleep(600)
ok('two presses move A to the end', JSON.stringify(await order()) === JSON.stringify(['Look B', 'Look C', 'Look A']))
const toastText = await page.textContent('#toast')
ok('a toast says so with Undo', /Moved “Look A” down/.test(toastText) && (await page.locator('#toast-undo').count()) === 1, toastText)
await page.click('#toast-undo')
await sleep(1000)
ok('one Undo puts back the order from before both presses', JSON.stringify(await order()) === JSON.stringify(['Look A', 'Look B', 'Look C']), (await order()).join(', '))
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector(`#task-list li[data-id="${A}"]`)
ok('the undone order is saved', JSON.stringify(await order()) === JSON.stringify(['Look A', 'Look B', 'Look C']), (await order()).join(', '))
// a press, a pause longer than 3 s, another press: Undo goes back one step only
await page.focus(`#task-list li[data-id="${C}"]`)
await page.keyboard.press('Alt+ArrowUp')
await sleep(3300)
await page.focus(`#task-list li[data-id="${C}"]`)
await page.keyboard.press('Alt+ArrowUp')
await sleep(600)
ok('C moved to the top in two separate moves', JSON.stringify(await order()) === JSON.stringify(['Look C', 'Look A', 'Look B']))
await page.keyboard.press('Control+z')
await sleep(1000)
ok('Ctrl+Z undoes only the last move', JSON.stringify(await order()) === JSON.stringify(['Look A', 'Look C', 'Look B']), (await order()).join(', '))
// up then down within 3 s: back where it was, nothing to undo
await page.focus(`#task-list li[data-id="${A}"]`)
await page.keyboard.press('Alt+ArrowDown')
await sleep(200)
await page.focus(`#task-list li[data-id="${A}"]`)
await page.keyboard.press('Alt+ArrowUp')
await sleep(600)
ok('down then up: back in the original order, said plainly', JSON.stringify(await order()) === JSON.stringify(['Look A', 'Look C', 'Look B']) && /Back in the original order/.test(await page.textContent('#toast')) && (await page.locator('#toast-undo').count()) === 0)

// ---- empty states
await page.fill('#search', 'zzqqxx')
await sleep(300)
const empty = await page.textContent('#task-list')
ok('nothing matches: says so, with the way out', /Nothing matches “zzqqxx” in Mathematics/.test(empty) && /clear the search and filter/.test(empty), empty.trim())
await page.click('#task-list [data-empty="clear"]')
await sleep(300)
ok('"clear the search and filter" brings the tasks back and focuses the search', (await page.inputValue('#search')) === '' && (await page.locator(`#task-list li[data-id="${A}"]`).count()) === 1 && (await page.evaluate(() => document.activeElement.id)) === 'search')
// the space switch is in the header
await page.click('#spaces button[data-space="physics"]')
await sleep(300)
const none = await page.textContent('#task-list')
ok('an empty space says what to do', /No physics tasks yet/.test(none) && /Press New task/.test(none), none.trim())
await page.screenshot({ path: `${SHOTS}/dark-empty.png` })
// the space switch is in the header
await page.click('#spaces button[data-space="math"]')
await sleep(300)
await page.selectOption('#course-filter', 'MAA06').catch(() => {})
const courseShown = await page.evaluate(() => !document.querySelector('#course-filter').classList.contains('hidden'))
ok('the course filter is there for a set with a course', courseShown)

// ---- axe on the main views, in both themes
const axe = async (label) => {
  if (!AXE) return console.log(`SKIP  axe in ${label}: axe-core is not installed (npm install --no-save axe-core)`)
  await page.addScriptTag({ path: AXE }).catch(() => {})
  const v = await page.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] }, rules: { region: { enabled: false } } })
    return res.violations.map((x) => `${x.id}: ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')}`)
  })
  ok(`axe: no violations in ${label}`, v.length === 0, v.join(' | '))
}
await page.selectOption('#course-filter', '').catch(() => {})
for (const t of ['dark', 'light']) {
  await page.evaluate((x) => localStorage.setItem('desq-theme', x), t)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector(`#task-list li[data-id="${A}"]`)
  await axe(`${t}: home`)
  await page.click(`#task-list li[data-id="${A}"]`)
  await sleep(1200)
  await axe(`${t}: task`)
  await page.click('#formula-btn')
  await sleep(1000)
  await axe(`${t}: formula sheet`)
  await page.click('#fs-close')
  await page.click(`#task-list li.set-head[data-set="${SET}"]`)
  await sleep(600)
  await axe(`${t}: set`)
  await page.click('#print-set')
  await sleep(300)
  await axe(`${t}: print dialog`)
  await page.click('#print-cancel')
  await page.click('#progress-link')
  await sleep(600)
  await axe(`${t}: progress`)
  await page.click('#review-link')
  await sleep(500)
  await axe(`${t}: review`)
  await page.keyboard.press('Control+k')
  await sleep(300)
  await axe(`${t}: palette`)
  await page.keyboard.press('Escape')
  await page.click(`#task-list li[data-id="${B}"]`)
  await sleep(800)
  await page.keyboard.press('Alt+ArrowDown')
  await sleep(500)
  await axe(`${t}: toast with Undo`)
  await page.keyboard.press('Control+z')
  await sleep(800)
}
await page.evaluate(() => localStorage.removeItem('desq-theme'))

// ---- phone width, both themes
for (const scheme of ['light', 'dark']) {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true })
  const pp = await phone.newPage()
  await pp.addInitScript(() => localStorage.setItem('desq-details', '1')) // the task's Details open, as these checks use its fields
  pp.on('pageerror', (e) => errors.push(e.message))
  await pp.goto(APP + '/', { waitUntil: 'networkidle' })
  if (SIGNED_OUT) {
    // a fresh context has its own IndexedDB: an empty notebook
    const t = await pp.textContent('#task-list')
    ok(`phone (${scheme}): the empty notebook says what to do`, /No mathematics (tasks|pages)/.test(t), t.trim())
  } else {
    await pp.waitForSelector(`#task-list li[data-id="${A}"]`, { state: 'attached' }) // the list is in the closed overlay
  }
  ok(`phone (${scheme}): theme follows the system`, (await pp.evaluate(() => document.documentElement.dataset.theme)) === scheme)
  const btn = await pp.locator('#theme-btn').boundingBox()
  ok(`phone (${scheme}): the theme button is on screen`, btn && btn.x >= 0 && btn.x + btn.width <= 390, JSON.stringify(btn))
  if (!SIGNED_OUT) {
    await pp.tap('#tabbar [data-tb="tasks"]') // the list is an overlay on a phone
    await sleep(300)
    await pp.tap(`#task-list li[data-id="${A}"]`)
    await sleep(1500)
    const wide = await pp.evaluate(() => document.documentElement.scrollWidth)
    const acts = await pp.locator('.meta-actions').boundingBox()
    ok(`phone (${scheme}): the task fits the width, buttons included`, wide <= 392 && acts && acts.x >= 0 && acts.x + acts.width <= 392, `scrollWidth ${wide} · ${JSON.stringify(acts)}`)
  }
  await pp.screenshot({ path: `${SHOTS}/phone-${scheme}.png` })
  await phone.close()
}

ok('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
await browser.close()
const failed = results.filter((x) => !x.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
