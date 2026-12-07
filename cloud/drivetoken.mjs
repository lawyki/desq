// Drive sync, phase 2 (docs/drive-two-way-sync.md): a lasting Google Drive permission kept by the Worker, so the
// sync runs with no tab open and the user never has to sign in to Drive again.
// - connect: the browser gets a one-time code (Google Identity Services code client); the Worker trades it at
//   Google's token endpoint for an access token and a refresh token, using the Worker secret GOOGLE_CLIENT_SECRET
// - the refresh token is stored encrypted (AES-GCM, key from the Worker secret DRIVE_TOKEN_KEY, bound to the user's
//   storage prefix) at meta/drive-refresh.enc; access tokens are made from it when needed and never stored
// - sys/drive-users/<id>.json at the bucket root lists whose notebooks the scheduled pass visits (no e-mail in it)
// - meta/drive-sync.lock keeps browser and server passes from running at the same time (2 minutes, renewed)
// Secrets are only ever read from env here; nothing in this file logs or returns them.

const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token'
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke'
const REFRESH_KEY = 'meta/drive-refresh.enc'
const LOCK_KEY = 'meta/drive-sync.lock'
export const LOCK_MS = 2 * 60 * 1000
export const DRIVE_READ = 'https://www.googleapis.com/auth/drive.readonly'

export const offlineReady = (env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.DRIVE_TOKEN_KEY)

export class TokenError extends Error {
  constructor(code, message, status = 502) {
    super(message)
    this.code = code
    this.status = status
  }
}

// ---------------------------------------------------------------- encryption
const enc = new TextEncoder()
const b64 = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8)))
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

// any long random string works as DRIVE_TOKEN_KEY: it is hashed into a 256-bit key
async function aesKey(secret) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('desq drive token v1:' + secret))
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function seal(secret, prefix, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode('desq:' + prefix) }, await aesKey(secret), enc.encode(JSON.stringify(obj)))
  return JSON.stringify({ v: 1, iv: b64(iv), ct: b64(ct) })
}

export async function unseal(secret, prefix, text) {
  const box = JSON.parse(text)
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv), additionalData: enc.encode('desq:' + prefix) }, await aesKey(secret), unb64(box.ct))
  return JSON.parse(new TextDecoder().decode(plain))
}

// ---------------------------------------------------------------- the user list for the scheduled pass
const userKey = (prefix) => `sys/drive-users/${prefix ? prefix.replace(/^u\//, '').replace(/\/$/, '') : 'owner'}.json`

export async function listDriveUsers(bucket) {
  const out = []
  let cursor
  do {
    const page = await bucket.list({ prefix: 'sys/drive-users/', cursor })
    for (const o of page.objects) {
      const obj = await bucket.get(o.key)
      const u = obj ? await obj.json().catch(() => null) : null
      if (u && typeof u.prefix === 'string') out.push(u)
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return out
}

// ---------------------------------------------------------------- Google's token endpoint
const googleUrl = (env, url) => (env.DEV_GOOGLE_URL ? env.DEV_GOOGLE_URL + new URL(url).pathname : url)

async function tokenCall(env, params) {
  const res = await fetch(googleUrl(env, GOOGLE_TOKEN), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new TokenError(data.error || 'token_error', `Google token endpoint: ${data.error || res.status}${data.error_description ? ' (' + String(data.error_description).slice(0, 120) + ')' : ''}`, res.status >= 500 ? 502 : 400)
  return data
}

// access tokens made in this isolate, so a burst of requests does not refresh again each time
const cache = new Map()

async function readStored(env) {
  const obj = await env.DATA.get(REFRESH_KEY)
  if (!obj) return null
  try {
    return await unseal(env.DRIVE_TOKEN_KEY, env.userPrefix, await obj.text())
  } catch {
    throw new TokenError('unreadable', 'The stored Drive permission cannot be read (was DRIVE_TOKEN_KEY changed?). Connect Drive again.', 409)
  }
}

async function store(env, stored) {
  await env.DATA.put(REFRESH_KEY, await seal(env.DRIVE_TOKEN_KEY, env.userPrefix, stored), { httpMetadata: { contentType: 'application/json' } })
  await env.ROOT_DATA.put(userKey(env.userPrefix), JSON.stringify({ prefix: env.userPrefix, since: stored.connectedAt }), { httpMetadata: { contentType: 'application/json' } })
}

// forget the permission: a credential, not user content, so this one is really deleted
async function forget(env) {
  cache.delete(env.userPrefix)
  await env.DATA.delete(REFRESH_KEY)
  await env.ROOT_DATA.delete(userKey(env.userPrefix))
}

export const hasStoredToken = async (env) => Boolean(await env.DATA.head(REFRESH_KEY))

const publicToken = (t) => ({ access_token: t.token, expires_in: Math.max(60, Math.round((t.until - Date.now()) / 1000)), scope: t.scope, canRead: t.scope.split(' ').includes(DRIVE_READ) })

// the one-time code from the browser -> tokens. origin: the page that asked for the code (Google's redirect_uri for
// the popup code client); 'postmessage' is tried as well, since both forms are in use
export async function connect(env, code, origin) {
  if (typeof code !== 'string' || !code || code.length > 2000) throw new TokenError('bad_code', 'No code from Google.', 400)
  let data
  try {
    data = await tokenCall(env, { code, grant_type: 'authorization_code', redirect_uri: origin })
  } catch (e) {
    if (e.code !== 'redirect_uri_mismatch') throw e
    data = await tokenCall(env, { code, grant_type: 'authorization_code', redirect_uri: 'postmessage' })
  }
  const old = await readStored(env).catch(() => null)
  const refreshToken = data.refresh_token || old?.refreshToken
  if (!refreshToken) {
    throw new TokenError('no_refresh_token', 'Google gave Desq no lasting Drive permission. Remove Desq under Third-party apps in your Google Account (myaccount.google.com/connections), then connect Drive again.', 409)
  }
  const scope = String(data.scope || old?.scope || '')
  await store(env, { refreshToken, scope, connectedAt: new Date().toISOString() })
  const t = { token: data.access_token, until: Date.now() + (Number(data.expires_in || 3600) - 60) * 1000, scope }
  cache.set(env.userPrefix, t)
  return publicToken(t)
}

// an access token from the stored refresh token; null when Drive is not connected this way. fresh: not one made
// earlier in this isolate (after Drive said 401, or for the scheduled pass)
export async function accessToken(env, { fresh = false } = {}) {
  const hit = cache.get(env.userPrefix)
  if (!fresh && hit && Date.now() < hit.until - 60_000) return publicToken(hit)
  const stored = await readStored(env)
  if (!stored) return null
  let data
  try {
    data = await tokenCall(env, { grant_type: 'refresh_token', refresh_token: stored.refreshToken })
  } catch (e) {
    // withdrawn in the Google Account, or expired: the stored token is dead, so it goes
    if (e.code === 'invalid_grant') {
      await forget(env)
      // 409, not 401: a 401 from Desq means the Desq sign-in ran out
      throw new TokenError('reconnect', 'The Drive permission was withdrawn or has expired. Connect Drive again.', 409)
    }
    throw e
  }
  const scope = String(data.scope || stored.scope || '')
  if (data.refresh_token && data.refresh_token !== stored.refreshToken) await store(env, { ...stored, refreshToken: data.refresh_token, scope })
  const t = { token: data.access_token, until: Date.now() + (Number(data.expires_in || 3600) - 60) * 1000, scope }
  cache.set(env.userPrefix, t)
  return publicToken(t)
}

// "Disconnect Drive": tell Google to drop the permission, then forget it here (the Drive folder and the sync state stay)
export async function disconnect(env) {
  const stored = await readStored(env).catch(() => null)
  if (stored?.refreshToken) {
    await fetch(googleUrl(env, GOOGLE_REVOKE), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: stored.refreshToken }),
    }).catch(() => {})
  }
  await forget(env)
}

// ---------------------------------------------------------------- the sync lock
// Taken (or renewed by the same holder) for 2 minutes. A missing lock is created with "If-None-Match: *" and an
// expired one is replaced only if it is still the same object, so two passes can never both get it.
export async function takeLock(data, holder, now = Date.now()) {
  if (typeof holder !== 'string' || !holder || holder.length > 100) return false
  const body = JSON.stringify({ holder, until: now + LOCK_MS })
  const opts = { httpMetadata: { contentType: 'application/json' } }
  const cur = await data.get(LOCK_KEY)
  if (!cur) return Boolean(await data.put(LOCK_KEY, body, { ...opts, onlyIf: new Headers({ 'if-none-match': '*' }) }))
  const old = await cur.json().catch(() => ({}))
  if (old.holder !== holder && Number(old.until) > now) return false
  return Boolean(await data.put(LOCK_KEY, body, { ...opts, onlyIf: { etagMatches: cur.etag } }))
}

export async function dropLock(data, holder) {
  const cur = await data.get(LOCK_KEY)
  if (!cur) return
  const old = await cur.json().catch(() => ({}))
  if (old.holder === holder) await data.delete(LOCK_KEY)
}
