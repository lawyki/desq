// desq.lwyki.com after the phase 2 deploy, before the secrets are set: the new code is there, the routes are
// guarded, the privacy page explains offline access, and the signed-out page works as before.
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const SITE = 'https://desq.lwyki.com'
const results = []
const ok = (name, cond, extra = '') => {
  results.push(Boolean(cond))
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const get = (p, init) => fetch(SITE + p, { cache: 'no-store', ...init })
const app = await (await get('/app.js')).text()
ok('deployed: the code client and Worker tokens in app.js', app.includes('initCodeClient') && app.includes('/api/drive/token') && app.includes('/api/drive/lock') && app.includes('Drive: connect again'))
const privacy = await (await get('/privacy.html')).text()
ok('privacy page: offline access, the encrypted refresh token, Disconnect', /lasting \("offline"\) access/.test(privacy) && /AES-GCM/.test(privacy) && /Disconnect/.test(privacy) && !/—/.test(privacy))
for (const [m, p] of [['GET', '/api/drive/token'], ['POST', '/api/drive/connect'], ['POST', '/api/drive/disconnect'], ['POST', '/api/drive/lock']]) {
  const r = await get(p, { method: m, headers: { 'content-type': 'application/json' }, body: m === 'POST' ? '{}' : undefined })
  ok(`${m} ${p} needs a sign-in (401)`, r.status === 401)
}
const forged = await get('/api/drive/token', { headers: { authorization: 'Bearer not-a-real-token' } })
ok('a made-up Google token is refused', forged.status === 401)
const cfg = await (await get('/api/config')).json()
ok('signed-out config is unchanged (no Drive fields)', cfg.user === null && !('driveOffline' in cfg))
const browser = await chromium.launch()
const page = await browser.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.goto(SITE + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('#signin-box:not(.hidden)')
ok('signed out: the page loads, the Drive line stays hidden', await page.locator('#drive').isHidden())
ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`)
