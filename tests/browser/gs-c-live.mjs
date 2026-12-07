// one grading of the parts task C live as a visitor, leaving and coming back while it runs; prints the Grade tab
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = 'https://desq.lwyki.com'
const math = (l) => `<img src="/math.svg?latex=${encodeURIComponent(l)}" alt="${l}">`
const now = new Date().toISOString()
const tag = Math.random().toString(16).slice(2, 6)
const T = (id, title, extra = {}) => ({ id, title, subject: 'Mathematics (long)', source: 'test', maxPoints: 12, guidelines: '', createdAt: now, updatedAt: now, gradings: [], lastCheck: null, promptHtml: `Solve ${math('x^2-5x+6=0')}.`, promptHtmlFi: '', answerHtml: math('x=2'), answerText: '', ...extra })
const A = T(`2026-12-07-gca${tag}`, 'Grade switch A')
const C = T(`2026-12-07-gcc${tag}`, 'Grade switch C', { answerHtml: '', parts: [
  { id: 'pa', label: 'a', maxPoints: 6, promptHtml: 'Part a.', promptHtmlFi: '', answerHtml: [math('x+1=2'), math('x=1')].join('<br>') },
  { id: 'pb', label: 'b', maxPoints: 6, promptHtml: 'Part b.', promptHtmlFi: '', answerHtml: [math('3x=6'), math('x=2')].join('<br>') } ] })
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } })
page.on('dialog', (d) => d.accept())
await page.goto(APP + '/', { waitUntil: 'networkidle' })
await page.evaluate(async (tasks) => {
  const db = await new Promise((res) => { const r = indexedDB.open('desq', 3); r.onsuccess = () => res(r.result) })
  await new Promise((res) => { const tx = db.transaction('tasks', 'readwrite'); for (const t of tasks) tx.objectStore('tasks').put(t); tx.oncomplete = res })
  db.close()
}, [A, C])
await page.reload({ waitUntil: 'networkidle' })
const open = async (t) => { await page.locator(`#task-list li[data-id="${t.id}"]`).click(); await page.waitForFunction((x) => document.querySelector('#title')?.value === x, t.title) }
const resp = page.waitForResponse((r) => /\/api\/public\/grade/.test(r.url()), { timeout: 180000 })
await open(C)
await page.click('#grade-btn')
await open(A)
await open(C)
const r = await resp
console.log('grade response', r.status(), (await r.text()).slice(0, 200))
await page.waitForFunction(() => document.querySelector('#grade-btn').textContent === 'Grade answer', null, { timeout: 60000 })
await page.waitForTimeout(300)
console.log('row:', (await page.locator(`#task-list li[data-id="${C.id}"] .t-score`).textContent()).trim())
console.log('grade tab:', (await page.locator('#tab-grade').textContent()).replace(/\s+/g, ' ').slice(0, 200))
console.log('toast:', (await page.locator('#toast:not(.hidden)').count()) ? await page.locator('#toast').textContent() : '(none)')
await browser.close()
