// Staying signed in: after one Google sign-in the Worker gives the browser its own session, so the one-hour Google
// ID token stops mattering. (Safari cannot renew that token quietly: it has no FedCM, and One Tap is throttled
// there, so people were signed out every hour.)
// - the session is 32 random bytes in the desq_session cookie: HttpOnly, Secure, SameSite=Lax, 60 days
// - R2 keeps only its SHA-256, at sys/sessions/<hash>.json at the bucket root: { email, created, expires, seen }
// - every use pushes the end back to 60 days from then (written at most once a day); unused for 60 days, it ends
// - signing out deletes that record and clears the cookie (a login record, not user content)

export const COOKIE = 'desq_session'
export const TTL_MS = 60 * 24 * 3600 * 1000
const RENEW_AFTER_MS = 24 * 3600 * 1000
const PREFIX = 'sys/sessions/'
const ID_RE = /^[A-Za-z0-9_-]{43}$/

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
const keyFor = async (id) => PREFIX + hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id))) + '.json'
const b64url = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

// a few seconds of memory per Worker instance, so a burst of requests reads R2 once
const cache = new Map()
const CACHE_MS = 30 * 1000

export function readCookie(request, name = COOKIE) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'))
  return m ? m[1] : null
}

export function cookieHeader(id, { secure = true, maxAgeMs = TTL_MS } = {}) {
  const flags = `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  return id ? `${COOKIE}=${id}; Max-Age=${Math.floor(maxAgeMs / 1000)}; ${flags}` : `${COOKIE}=; Max-Age=0; ${flags}`
}

// a new session for this e-mail: returns the id for the cookie (never stored as is)
export async function create(bucket, email, now = Date.now()) {
  const id = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const rec = { email: String(email).toLowerCase(), created: new Date(now).toISOString(), expires: now + TTL_MS, seen: now }
  await bucket.put(await keyFor(id), JSON.stringify(rec), { httpMetadata: { contentType: 'application/json' } })
  return { id, expires: rec.expires }
}

// the e-mail of a live session, or null; renews it when it was last renewed over a day ago.
// `later` (ctx.waitUntil) lets the renewal finish after the response.
export async function read(bucket, id, { now = Date.now(), later } = {}) {
  if (!id || !ID_RE.test(id)) return null
  const key = await keyFor(id)
  const hit = cache.get(key)
  if (hit && now - hit.at < CACHE_MS && hit.expires > now) return hit.email
  const obj = await bucket.get(key)
  if (!obj) return null
  let rec
  try {
    rec = await obj.json()
  } catch {
    return null
  }
  if (!rec?.email || !(rec.expires > now)) {
    cache.delete(key)
    return null
  }
  if (now - (rec.seen || 0) > RENEW_AFTER_MS) {
    const renewed = { ...rec, seen: now, expires: now + TTL_MS }
    const put = bucket.put(key, JSON.stringify(renewed), { httpMetadata: { contentType: 'application/json' } }).catch(() => {})
    if (later) later(put)
    else await put
    rec = renewed
  }
  cache.set(key, { at: now, email: rec.email, expires: rec.expires })
  return rec.email
}

export async function end(bucket, id) {
  if (!id || !ID_RE.test(id)) return
  const key = await keyFor(id)
  cache.delete(key)
  await bucket.delete(key)
}

// for the tests
export const _keyFor = keyFor
export const _clearCache = () => cache.clear()
