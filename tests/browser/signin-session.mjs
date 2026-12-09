// Staying signed in: one Google sign-in gives the browser a Worker session (HttpOnly cookie, 60 days), so the app
// keeps working after the one-hour Google ID token is gone; Sign out ends the session on the server too.
// Google is the mock (ID tokens signed with its own key, served at /certs); its sign-in script is stubbed.
// Needs start.sh signin. APP (default the local Worker).
import { createRequire } from 'node:module'
import { startGoogle } from './mocks/google.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP || 'http://localhost:8787'
const OWNER = 'owner@example.test'
let fails = 0
const ok = (n, c, x = '') => {
  if (!c) fails++
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
}
const { g, close } = await startGoogle(null, 5592)
const status = async (headers) => (await fetch(APP + '/api/tasks', { headers })).status

// the Worker on its own: a valid ID token is accepted, an expired one is not
ok('an ID token from Google (the mock) opens the notebook', (await status({ authorization: 'Bearer ' + g.idToken(OWNER) })) === 200)
ok('an expired ID token does not', (await status({ authorization: 'Bearer ' + g.idToken(OWNER, { expiresIn: -60 }) })) === 401)
ok('a token for another app does not', (await status({ authorization: 'Bearer ' + g.idToken(OWNER, { aud: 'someone-else' }) })) === 401)
ok('no sign-in: 401', (await status({})) === 401)

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } })
const errors = []
// Google's sign-in script, stubbed: keeps the callback so the test can hand over a credential; counts prompts
await ctx.route('https://accounts.google.com/gsi/client**', (r) =>
  r.fulfill({
    status: 200,
    contentType: 'text/javascript',
    body: `window.__prompts = 0; window.google = { accounts: { id: {
      initialize(o) { window.__gsi = o.callback },
      prompt() { window.__prompts++ },
      renderButton(el) { el.textContent = 'Sign in with Google (stub)' },
      disableAutoSelect() {},
    }, oauth2: {} } }`,
  }),
)
const page = await ctx.newPage()
page.on('pageerror', (e) => errors.push(e.message))
page.on('dialog', (d) => d.accept())
const who = () => page.locator('#who').textContent().catch(() => '')
const signInShown = () => page.locator('#signin-box:not(.hidden)').count()
const config = () => page.evaluate(() => fetch('/api/config').then((r) => r.json()))
const sessionCookie = async () => (await ctx.cookies()).find((c) => c.name === 'desq_session')

await page.goto(APP + '/', { waitUntil: 'networkidle' })
ok('signed out at first: the sign-in box', (await signInShown()) === 1)
// Google's script loads when the sign-in dialog opens (the header's Sign in)
await page.click('#signin-top')
await page.waitForSelector('#signin-dialog:not(.hidden)')
await page.waitForFunction(() => typeof window.__gsi === 'function', null, { timeout: 15000 })

// 1. sign in once
await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), page.evaluate((t) => window.__gsi({ credential: t }), g.idToken(OWNER))])
await page.waitForFunction((e) => document.querySelector('#who')?.textContent.includes(e), OWNER)
ok('signed in after one Google sign-in', (await who()).includes(OWNER) && (await signInShown()) === 0)
const c = await sessionCookie()
ok('the Worker set a session cookie: HttpOnly, SameSite=Lax, about 60 days', c && c.httpOnly && c.sameSite === 'Lax' && c.expires * 1000 - Date.now() > 59 * 86400_000, JSON.stringify(c && { httpOnly: c.httpOnly, sameSite: c.sameSite, days: Math.round((c.expires * 1000 - Date.now()) / 86400_000) }))
ok('scripts cannot read it', !(await page.evaluate(() => document.cookie)).includes('desq_session'))
ok('the app now runs on the session', (await config()).signedInWith === 'session')
ok('a reload while the ID token is valid does not start a second session', await (async () => {
  const before = c.value
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForFunction((e) => document.querySelector('#who')?.textContent.includes(e), OWNER)
  return (await sessionCookie()).value === before
})())

// 2. the hour is up: the ID token is gone from the browser (localStorage and the desq_gid cookie)
await page.evaluate(() => localStorage.removeItem('desq-gid'))
await ctx.addCookies([{ name: 'desq_gid', value: '', url: APP, expires: 1 }])
await page.reload({ waitUntil: 'networkidle' })
await page.waitForTimeout(500)
ok('without the ID token: still signed in, no sign-in box', (await who()).includes(OWNER) && (await signInShown()) === 0, await who())
ok('Google was not asked again (no One Tap prompt)', (await page.evaluate(() => window.__prompts)) === 0)
const saved = await page.evaluate(async () => {
  const r = await fetch('/api/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Saved on the session', subject: 'Mathematics (long)', maxPoints: 6 }) })
  const made = await r.json().catch(() => ({}))
  const back = made.id ? await fetch('/api/tasks/' + made.id).then((x) => x.json()) : {}
  return { status: r.status, title: back.title }
})
ok('saving works on the session alone', saved.status === 200 && saved.title === 'Saved on the session', JSON.stringify(saved))
const sid = (await sessionCookie()).value

// 3. sign out: the session ends on the server, not only in this browser
await page.evaluate(() => (location.hash = 'settings')) // Sign out is under Settings › Account
await page.waitForSelector('#settings-view:not(.hidden) #sign-out')
await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), page.click('#sign-out')])
ok('Sign out: signed out, the sign-in box back', (await signInShown()) === 1 && !(await who()).includes(OWNER))
ok('the cookie is gone', !(await sessionCookie()))
ok('the old session no longer opens the notebook', (await status({ cookie: 'desq_session=' + sid })) === 401)
ok('no page errors', !errors.length, errors.join(' | '))
await browser.close()
close()
console.log(fails ? `${fails} failed` : 'all passed')
process.exit(fails ? 1 : 0)
