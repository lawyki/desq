// Staying signed in (cloud/session.mjs): a Worker session per Google sign-in, kept as a hash in R2, renewed on use,
// ended on sign-out, and a cookie that scripts cannot read.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as S from '../cloud/session.mjs'

class Bucket {
  constructor() {
    this.m = new Map()
    this.puts = 0
  }
  async get(key) {
    const body = this.m.get(key)
    return body == null ? null : { json: async () => JSON.parse(body) }
  }
  async put(key, body) {
    this.puts++
    this.m.set(key, String(body))
  }
  async delete(key) {
    this.m.delete(key)
  }
}
const DAY = 24 * 3600 * 1000
const req = (cookie) => new Request('https://desq.example/api/config', { headers: cookie ? { cookie } : {} })

test('a session reads back as its e-mail, and R2 never holds the id itself', async () => {
  S._clearCache()
  const b = new Bucket()
  const { id, expires } = await S.create(b, 'Someone@Example.com', 1_000_000)
  assert.match(id, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(expires, 1_000_000 + S.TTL_MS)
  const [key] = b.m.keys()
  assert.equal(key, await S._keyFor(id))
  assert.ok(!key.includes(id) && !b.m.get(key).includes(id), 'only the hash is stored')
  assert.equal(await S.read(b, id, { now: 1_000_000 + 1000 }), 'someone@example.com')
})

test('unknown, malformed and ended sessions read as nobody', async () => {
  S._clearCache()
  const b = new Bucket()
  const { id } = await S.create(b, 'a@b.c')
  assert.equal(await S.read(b, null), null)
  assert.equal(await S.read(b, 'short'), null)
  assert.equal(await S.read(b, id.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))), null)
  await S.end(b, id)
  assert.equal(b.m.size, 0)
  assert.equal(await S.read(b, id), null)
})

test('used within 60 days it stays; renewed at most once a day; unused for 60 days it ends', async () => {
  S._clearCache()
  const b = new Bucket()
  const t0 = 5_000_000_000
  const { id } = await S.create(b, 'a@b.c', t0)
  const puts = b.puts
  assert.equal(await S.read(b, id, { now: t0 + 2 * 3600 * 1000 }), 'a@b.c')
  assert.equal(b.puts, puts, 'no write within the first day')
  S._clearCache()
  assert.equal(await S.read(b, id, { now: t0 + 50 * DAY }), 'a@b.c')
  assert.equal(b.puts, puts + 1, 'renewed after a day')
  S._clearCache()
  assert.equal(await S.read(b, id, { now: t0 + 100 * DAY }), 'a@b.c', '50 days after the renewal: still live')
  S._clearCache()
  assert.equal(await S.read(b, id, { now: t0 + 100 * DAY + S.TTL_MS + 1000 }), null, '60 days unused: ended')
})

test('the renewal can finish after the response (ctx.waitUntil)', async () => {
  S._clearCache()
  const b = new Bucket()
  const { id } = await S.create(b, 'a@b.c', 0)
  const later = []
  assert.equal(await S.read(b, id, { now: 2 * DAY, later: (p) => later.push(p) }), 'a@b.c')
  assert.equal(later.length, 1)
  await Promise.all(later)
  assert.equal(JSON.parse([...b.m.values()][0]).expires, 2 * DAY + S.TTL_MS)
})

test('the cookie: HttpOnly, SameSite=Lax, Secure on https, 60 days; clearing it', () => {
  const c = S.cookieHeader('x'.repeat(43))
  assert.match(c, /^desq_session=x{43}; Max-Age=5184000; Path=\/; HttpOnly; SameSite=Lax; Secure$/)
  assert.doesNotMatch(S.cookieHeader('x'.repeat(43), { secure: false }), /Secure/)
  assert.match(S.cookieHeader(null), /^desq_session=; Max-Age=0;.*HttpOnly/)
  assert.equal(S.readCookie(req('a=1; desq_session=abc; b=2')), 'abc')
  assert.equal(S.readCookie(req('desq_sessionx=abc')), null)
  assert.equal(S.readCookie(req()), null)
})
