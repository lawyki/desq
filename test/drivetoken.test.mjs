// The lasting Drive permission (cloud/drivetoken.mjs): encryption, the sync lock, and connect / refresh / disconnect
// against a fake Google token endpoint and an in-memory R2 bucket.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../cloud/drivetoken.mjs'

// R2 as the Worker sees it: get/head/put/delete/list, put with onlyIf (If-None-Match: * or etagMatches)
class Bucket {
  constructor() {
    this.m = new Map()
    this.n = 0
  }
  obj(key) {
    const o = this.m.get(key)
    if (!o) return null
    return { key, etag: o.etag, size: o.body.length, text: async () => o.body, json: async () => JSON.parse(o.body) }
  }
  async get(key) {
    return this.obj(key)
  }
  async head(key) {
    return this.obj(key)
  }
  async put(key, body, opts = {}) {
    const cur = this.m.get(key)
    const c = opts.onlyIf
    if (c instanceof Headers) {
      if (c.get('if-none-match') === '*' && cur) return null
    } else if (c?.etagMatches !== undefined && (!cur || cur.etag !== c.etagMatches)) return null
    this.m.set(key, { body: String(body), etag: 'e' + ++this.n })
    return this.obj(key)
  }
  async delete(key) {
    this.m.delete(key)
  }
  async list({ prefix = '' } = {}) {
    return { truncated: false, objects: [...this.m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }
  }
}
const scoped = (b, prefix) => ({
  get: (k) => b.get(prefix + k),
  head: (k) => b.head(prefix + k),
  put: (k, v, o) => b.put(prefix + k, v, o),
  delete: (k) => b.delete(prefix + k),
})

test('drive token: sealed with AES-GCM, bound to the key and the user prefix', async () => {
  const box = await T.seal('k1', 'u/abc/', { refreshToken: 'secret-rt' })
  assert.ok(!box.includes('secret-rt'))
  assert.deepEqual(await T.unseal('k1', 'u/abc/', box), { refreshToken: 'secret-rt' })
  await assert.rejects(T.unseal('k2', 'u/abc/', box))
  await assert.rejects(T.unseal('k1', 'u/other/', box)) // copied into someone else's notebook: unreadable
})

test('drive token: the sync lock is taken once, renewed by its holder, and freed after 2 minutes', async () => {
  const b = new Bucket()
  const t0 = 1_000_000
  assert.equal(await T.takeLock(b, 'tab-1', t0), true)
  assert.equal(await T.takeLock(b, 'server-1', t0 + 1000), false)
  assert.equal(await T.takeLock(b, 'tab-1', t0 + 60_000), true) // renewed until t0 + 3 min
  assert.equal(await T.takeLock(b, 'server-1', t0 + 2.5 * 60_000), false)
  assert.equal(await T.takeLock(b, 'server-1', t0 + 3.1 * 60_000), true) // expired: taken over
  await T.dropLock(b, 'tab-1') // not the holder: nothing happens
  assert.equal(await T.takeLock(b, 'tab-1', t0 + 3.2 * 60_000), false)
  await T.dropLock(b, 'server-1')
  assert.equal(await T.takeLock(b, 'tab-1', t0 + 3.2 * 60_000), true)
  assert.equal(await T.takeLock(b, '', t0), false)
  // two passes racing for a free lock: only one gets it
  const c = new Bucket()
  const both = await Promise.all([T.takeLock(c, 'a', t0), T.takeLock(c, 'b', t0)])
  assert.deepEqual(both.sort(), [false, true])
})

test('drive token: connect, refresh, withdrawn permission, disconnect', async () => {
  const root = new Bucket()
  const prefix = 'u/0123456789abcdef01234567/'
  const env = {
    GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', DRIVE_TOKEN_KEY: 'a long random key',
    DATA: scoped(root, prefix), ROOT_DATA: root, userPrefix: prefix,
  }
  assert.equal(T.offlineReady(env), true)
  assert.equal(T.offlineReady({ ...env, DRIVE_TOKEN_KEY: '' }), false)
  const calls = []
  let n = 0
  let revoked = false
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const p = Object.fromEntries(new URLSearchParams(init.body))
    calls.push({ url: String(url), p })
    const out = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (String(url).endsWith('/revoke')) {
      revoked = p.token === 'rt-1'
      return out(200, {})
    }
    if (p.client_secret !== 'csecret' || p.client_id !== 'cid') return out(401, { error: 'invalid_client' })
    if (p.grant_type === 'authorization_code') {
      if (p.redirect_uri !== 'postmessage') return out(400, { error: 'redirect_uri_mismatch' })
      if (p.code === 'no-refresh') return out(200, { access_token: 'at-x', expires_in: 3599, scope: 'https://www.googleapis.com/auth/drive.file' })
      return out(200, { access_token: 'at-0', refresh_token: 'rt-1', expires_in: 3599, scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly' })
    }
    if (p.grant_type === 'refresh_token') {
      if (p.refresh_token === 'rt-dead') return out(400, { error: 'invalid_grant' })
      return out(200, { access_token: 'at-' + ++n, expires_in: 3599, scope: 'https://www.googleapis.com/auth/drive.file' })
    }
    return out(400, { error: 'unsupported' })
  }
  try {
    assert.equal(await T.accessToken(env), null) // not connected
    await assert.rejects(T.connect(env, 'no-refresh', 'https://desq.example'), (e) => e.code === 'no_refresh_token')
    const t = await T.connect(env, 'good-code', 'https://desq.example')
    assert.equal(t.access_token, 'at-0')
    assert.equal(t.canRead, true)
    assert.ok(t.expires_in > 3000)
    // the page origin first, then 'postmessage'
    assert.deepEqual(calls.filter((c) => c.p.grant_type === 'authorization_code').map((c) => c.p.redirect_uri).slice(-2), ['https://desq.example', 'postmessage'])
    const stored = await root.get(prefix + 'meta/drive-refresh.enc')
    assert.ok(stored && !(await stored.text()).includes('rt-1'))
    assert.deepEqual(JSON.parse(await (await root.get('sys/drive-users/0123456789abcdef01234567.json')).text()).prefix, prefix)
    assert.deepEqual((await T.listDriveUsers(root)).map((u) => u.prefix), [prefix])
    assert.equal(await T.hasStoredToken(env), true)
    // the next token comes from the cache, then from the refresh token in another isolate (cache keyed by prefix)
    assert.equal((await T.accessToken(env)).access_token, 'at-0')
    // a connect that brings no refresh token keeps the stored one
    await T.connect(env, 'no-refresh', 'https://desq.example')
    assert.equal(await T.hasStoredToken(env), true)
    // disconnect: revoked at Google, forgotten here
    await T.disconnect(env)
    assert.equal(revoked, true)
    assert.equal(await T.hasStoredToken(env), false)
    assert.equal((await T.listDriveUsers(root)).length, 0)
    assert.equal(await T.accessToken(env), null)
    // a permission withdrawn in the Google Account: the dead token goes, and the user is asked to connect again
    const env2 = { ...env, userPrefix: '', DATA: scoped(root, '') }
    await root.put('meta/drive-refresh.enc', await T.seal(env.DRIVE_TOKEN_KEY, '', { refreshToken: 'rt-dead', scope: '' }))
    await root.put('sys/drive-users/owner.json', JSON.stringify({ prefix: '' }))
    await assert.rejects(T.accessToken(env2), (e) => e.code === 'reconnect' && e.status === 409)
    assert.equal(await T.hasStoredToken(env2), false)
    assert.equal((await T.listDriveUsers(root)).length, 0)
    // a refresh that works
    await root.put('meta/drive-refresh.enc', await T.seal(env.DRIVE_TOKEN_KEY, '', { refreshToken: 'rt-2', scope: '' }))
    const r = await T.accessToken(env2)
    assert.match(r.access_token, /^at-\d+$/)
    assert.equal(r.canRead, false)
    // the secret never shows up in a result
    assert.ok(!JSON.stringify(r).includes('csecret') && !JSON.stringify(t).includes('csecret'))
    // a changed DRIVE_TOKEN_KEY: the stored permission cannot be read, connect again
    await root.put(prefix + 'meta/drive-refresh.enc', await T.seal('old key', prefix, { refreshToken: 'rt-1' }))
    await assert.rejects(T.accessToken(env), (e) => e.code === 'unreadable')
  } finally {
    globalThis.fetch = realFetch
  }
})
