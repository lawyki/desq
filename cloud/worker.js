// Desq in the cloud: a Cloudflare Worker in front of a container.
// The Worker keeps tasks and images in R2 and checks who is signed in (Google sign-in in the app,
// or a Cloudflare Access login as a fallback). The page itself loads without signing in.
// The container (Dockerfile at the repo root) runs the normal Desq server for the page,
// the formula images, the SymPy step check and the Claude grading. It keeps no data,
// so it can sleep when idle and start again on the next request.
import { Container, getContainer } from '@cloudflare/containers'
import { Buffer } from 'node:buffer'
import { translateHtml, sha256Hex } from '../server/translate.mjs'
import { extractTasks, statementToHtml } from '../server/extract.mjs'
import {
  newSet, updateSet, importedSet, setTaskOps, applyTaskEdit, importedParts, partsTotal, taskStatus,
  gradeParts, recordGrading, checksLocked, protectScored, modeChange, effectiveMode, creationFields, gradingWaits, GRADING_WAITS,
  taskLeanSummary, leanState,
} from '../public/sets.js'
import * as DriveToken from './drivetoken.mjs'
import * as Session from './session.mjs'
import { driveClient, syncPass } from '../public/drivesync.js'
import { FIELDS as VERSION_FIELDS, KEY_RE, keyToIso, planSave, pruneKeys } from '../public/versions.js'
import { searchDoc } from '../public/search.js'
import { progressDoc, progressModel, topicItems } from '../public/progress.js'
import { groupIssues, topicsKey } from '../server/topics.mjs'
import { leanAction } from '../server/leanflow.mjs'

export class DesqCompute extends Container {
  defaultPort = 8080
  sleepAfter = '15m'

  constructor(ctx, env) {
    super(ctx, env)
    this.envVars = {
      PORT: '8080',
      HOST: '0.0.0.0',
      ALLOW_PUBLIC: '1', // the Worker has already checked the login
      DATA_DIR: '/tmp/desq-data',
      ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY || '',
      CLAUDE_MODEL: env.CLAUDE_MODEL || 'claude-sonnet-5-5',
    }
  }
}

// The Lean checker (part C, checker/lean): Lean 4 with Mathlib loaded in one warm REPL. Its own container on the
// largest instance, apart from DesqCompute so that one stays small and quick. Mathlib takes a few minutes to load
// after a cold start; the page pings /api/lean/status when the Lean tab opens so it is ready by the time it is needed.
export class LeanCompute extends Container {
  defaultPort = 8080
  sleepAfter = '10m'
  enableInternet = false // it checks proofs with what is in its image: nothing in it needs the network
}

// DEV_LEAN_URL (local tests under wrangler dev only): a checker/lean/server.mjs running elsewhere
const leanBox = (env) =>
  env.DEV_LEAN_URL
    ? {
        fetch: async (req) => {
          const u = new URL(req.url)
          const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.text()
          return fetch(env.DEV_LEAN_URL + u.pathname, { method: req.method, headers: req.headers, body })
        },
      }
    : getContainer(env.LEAN_COMPUTE, 'lean')
// Claude for the Lean flow; DEV_ANTHROPIC_URL (wrangler dev only) is a mock of the Messages API for local tests
const leanApi = (env) => ({ apiKey: env.ANTHROPIC_API_KEY || (env.DEV_ANTHROPIC_URL ? 'dev' : ''), baseUrl: env.DEV_ANTHROPIC_URL, model: env.LEAN_MODEL })
const leanAvailable = (env) => Boolean((env.LEAN_COMPUTE || env.DEV_LEAN_URL) && leanApi(env).apiKey)

async function leanHealth(env) {
  try {
    const res = await leanBox(env).fetch(new Request('http://lean/health'))
    const data = await res.json().catch(() => ({}))
    return res.ok ? data : { ready: false, starting: true, error: data.error || `Lean ${res.status}` }
  } catch (e) {
    // the container is still starting (or failed to): the page asks again
    return { ready: false, starting: true, error: String(e.message || e) }
  }
}
const leanCheck = (env) => async (source, theorem) => {
  const res = await leanBox(env).fetch(new Request('http://lean/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, theorem }) }))
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Lean ${res.status}`)
  return data
}
const LEAN_STARTING = 'Lean is starting (loading Mathlib takes a few minutes after a pause). Desq tries again by itself.'

// DEV_COMPUTE_URL (only for local tests under wrangler dev, never set in production): the stateless grader and step
// checker of a local server/index.js instead of the container
const compute = (env) =>
  env.DEV_COMPUTE_URL
    ? {
        fetch: async (req) => {
          const u = new URL(req.url)
          const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.text()
          return fetch(env.DEV_COMPUTE_URL + u.pathname + u.search, { method: req.method, headers: req.headers, body })
        },
      }
    : getContainer(env.DESQ_COMPUTE, 'desq')

// a stand-in formula image while the renderer is away: the LaTeX source, typeset plainly
function latexFallbackSvg(latex) {
  const text = String(latex).slice(0, 400)
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const w = Math.max(16, Math.round(text.length * 8.4) + 8)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="24" viewBox="0 0 ${w} 24" role="img" aria-label="${esc}"><text x="4" y="17" font-family="'Times New Roman', Times, serif" font-style="italic" font-size="16" fill="#1f2328">${esc}</text></svg>`
  return new Response(svg, { headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store', 'x-desq-formula': 'fallback' } })
}

// ---------------------------------------------------------------- the move to desqlab.com
// Desq lives at desqlab.com (www.desqlab.com sends there). desq.lwyki.com, the old address, keeps answering for good:
// its pages send people on with a 301, after a notebook kept only in that browser (IndexedDB is per address) has been
// handed over (public/moved.html -> /api/handoff -> public/handoff.html). Its /api, images and scripts keep working,
// so open tabs keep saving and the owner's Apps Script backup keeps reading /api/export. MOVE_LIVE turns the
// redirects on; until then both addresses serve Desq. Tests set the addresses through env.
const MOVE_LIVE = true
function moveConfig(env) {
  const origin = env.DESQ_ORIGIN || 'https://desqlab.com'
  const host = new URL(origin).host
  const old = String(env.DESQ_OLD_HOSTS ?? 'desq.lwyki.com').split(',').map((h) => h.trim()).filter(Boolean)
  return { origin, host, www: 'www.' + host, old, live: env.DESQ_MOVED != null ? env.DESQ_MOVED === '1' : MOVE_LIVE }
}
const HANDOFF_MAX = 50 * 1024 * 1024
const handoffKey = (token) => `moves/${token}.json`
const newToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function handoffRoute(path, request, env, mv, onOld) {
  if (path === '/api/handoff') {
    // only the old address hands notebooks over
    if (request.method !== 'POST' || !onOld) return json({ error: 'not found' }, 404)
    if (Number(request.headers.get('content-length') || 0) > HANDOFF_MAX) return json({ error: 'The notebook is too large to move this way: download it instead.' }, 413)
    const text = await request.text()
    if (text.length > HANDOFF_MAX) return json({ error: 'The notebook is too large to move this way: download it instead.' }, 413)
    let b = null
    try {
      b = JSON.parse(text)
    } catch {}
    if (!b || typeof b !== 'object' || !b.stores || typeof b.stores !== 'object') return json({ error: 'not a notebook' }, 400)
    const token = newToken()
    await env.DATA.put(handoffKey(token), text, { httpMetadata: { contentType: 'application/json' }, customMetadata: { at: new Date().toISOString(), from: new URL(request.url).host } })
    return json({ token })
  }
  const m = path.match(/^\/api\/handoff\/([A-Za-z0-9_-]{24,64})(\/done)?$/)
  if (!m) return null
  const [, token, done] = m
  const obj = await env.DATA.get(handoffKey(token))
  if (!done) {
    if (request.method !== 'GET') return json({ error: 'not found' }, 404)
    if (!obj) return json({ error: 'not found' }, 404)
    return new Response(obj.body, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
  }
  if (request.method !== 'POST') return json({ error: 'not found' }, 404)
  if (!obj) return json({ ok: true })
  // taken: moved aside, never deleted outright
  const text = await obj.text()
  await env.DATA.put(`moves/done/${token}.json`, text, { httpMetadata: { contentType: 'application/json' }, customMetadata: { ...(obj.customMetadata || {}), takenAt: new Date().toISOString() } })
  await env.DATA.delete(handoffKey(token))
  return json({ ok: true })
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

// ---------------------------------------------------------------- Cloudflare Access login check
const certsCache = {}

async function jwks(url) {
  const c = certsCache[url]
  if (c && Date.now() - c.at < 3600_000 && c.keys.length) return c.keys
  const res = await fetch(url)
  const { keys = [] } = await res.json()
  certsCache[url] = { at: Date.now(), keys }
  return keys
}

const b64urlBytes = (s) => Uint8Array.from(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'))
const b64urlJson = (s) => JSON.parse(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))

function readCookie(request, name) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'))
  return m ? m[1] : null
}

async function verifyJwt(token, certsUrl, check) {
  try {
    const [h, p, sig] = token.split('.')
    const header = b64urlJson(h)
    const payload = b64urlJson(p)
    if (!(payload.exp > Math.floor(Date.now() / 1000)) || !check(payload)) return null
    const jwk = (await jwks(certsUrl)).find((k) => k.kid === header.kid)
    if (!jwk) return null
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(sig), new TextEncoder().encode(`${h}.${p}`))
    return ok ? payload : null
  } catch {
    return null
  }
}

// Google ID tokens are accepted only for our own OAuth client (the in-app "Sign in with Google")
// and for the audiences listed in GOOGLE_EXTRA_AUDS (comma-separated, e.g. the Apps Script backup).
const allowedGoogleAuds = (env) =>
  [env.GOOGLE_CLIENT_ID, ...String(env.GOOGLE_EXTRA_AUDS || '').split(',')].map((a) => String(a || '').trim()).filter(Boolean)

// Who is asking? Returns { email, via } with a lower-case email, or null.
// - in-app Google sign-in: the ID token as "Authorization: Bearer" (fetch), then the Worker's own session
//   (desq_session cookie, cloud/session.mjs) once the browser has one, then the ID token in the desq_gid cookie
// - backups: a Google ID token from Apps Script (ScriptApp.getIdentityToken()) as "Authorization: Bearer"
// - fallback: a Cloudflare Access login (cf-access-jwt-assertion header or CF_Authorization cookie)
// DEV_GOOGLE_CERTS_URL (wrangler dev tests only, never in production): the Google mock's signing keys.
const googleIdentity = async (token, env) => {
  const auds = allowedGoogleAuds(env)
  const p = await verifyJwt(token, env.DEV_GOOGLE_CERTS_URL || 'https://www.googleapis.com/oauth2/v3/certs', (x) =>
    ['https://accounts.google.com', 'accounts.google.com'].includes(x.iss) && x.email_verified && auds.includes(x.aud),
  )
  return p?.email ? { email: String(p.email).toLowerCase(), via: 'google' } : null
}
async function identify(request, env, ctx) {
  const bearer = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)
  const fromToken = bearer ? await googleIdentity(bearer[1].trim(), env) : null
  const sid = Session.readCookie(request)
  const fromSession = sid ? await Session.read(env.DATA, sid, { later: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined }).catch(() => null) : null
  // the same person both ways: the session counts (so the app does not start another); a token for someone
  // else wins (another account signed in)
  if (fromSession && (!fromToken || fromToken.email === fromSession)) return { email: fromSession, via: 'session', sid }
  if (fromToken) return fromToken
  const gid = readCookie(request, 'desq_gid')
  if (gid) {
    const who = await googleIdentity(gid, env)
    if (who) return who
  }
  const team = env.ACCESS_TEAM_DOMAIN
  const aud = env.ACCESS_AUD
  const access = request.headers.get('cf-access-jwt-assertion') || readCookie(request, 'CF_Authorization')
  if (access && team && aud) {
    const p = await verifyJwt(access, `https://${team}/cdn-cgi/access/certs`, (x) => {
      const a = Array.isArray(x.aud) ? x.aud : [x.aud]
      return a.includes(aud) && x.iss === `https://${team}`
    })
    if (p?.email) return { email: String(p.email).toLowerCase(), via: 'access' }
  }
  if (env.ALLOW_PUBLIC === '1') return { email: ownerEmails(env)[0] || 'public', via: 'public' }
  return null
}

const sha256hex = async (s) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

// The owner's data stays at the bucket root (tasks/, images/, trash/); every other user gets u/<hash>/.
// OWNER_EMAIL may list several addresses (comma-separated) that all open the owner's notebook.
const ownerEmails = (env) =>
  String(env.OWNER_EMAIL || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)

async function prefixFor(email, env) {
  if (ownerEmails(env).includes(email)) return ''
  return 'u/' + (await sha256hex(email)).slice(0, 24) + '/'
}

function scoped(bucket, prefix) {
  return {
    get: (k) => bucket.get(prefix + k),
    head: (k) => bucket.head(prefix + k),
    put: (k, v, o) => bucket.put(prefix + k, v, o),
    delete: (k) => bucket.delete(prefix + k),
    async list(opts = {}) {
      const page = await bucket.list({ ...opts, prefix: prefix + (opts.prefix || '') })
      return {
        truncated: page.truncated,
        cursor: page.cursor,
        objects: page.objects.map((o) => ({ key: o.key.slice(prefix.length), size: o.size, uploaded: o.uploaded, customMetadata: o.customMetadata })),
      }
    },
  }
}

// ---------------------------------------------------------------- storage (R2)
const ID_RE = /^[a-z0-9-]+$/i
const taskKey = (id) => {
  if (!ID_RE.test(id)) throw new Error('bad id')
  return `tasks/${id}.json`
}

function summary(t) {
  const last = (t.gradings || []).at(-1)
  const steps = t.lastCheck?.results || []
  return {
    id: t.id,
    title: t.title,
    subject: t.subject,
    source: t.source,
    maxPoints: t.maxPoints,
    updatedAt: t.updatedAt,
    createdAt: t.createdAt,
    lastScore: t.officialGrade ? t.officialGrade.points : last ? last.result.points : null,
    gradedAt: last ? last.at : null,
    stepErrors: steps.filter((r) => r.status === 'error').length,
    stepWarnings: steps.filter((r) => r.status === 'warn').length,
    driveFileId: t.origin?.driveFileId || undefined,
    driveNumber: t.origin?.number || undefined,
    driveConflict: t.driveConflict ? true : undefined,
    setId: t.setId || undefined,
    copyOf: t.copyOf || undefined,
    ...taskStatus(t),
  }
}

async function readTask(env, id) {
  const obj = await env.DATA.get(taskKey(id))
  if (!obj) return null
  return obj.json()
}

async function writeTask(env, task) {
  // the list view reads this summary from the object metadata, without opening every task
  const meta = JSON.stringify(summary(task))
  await env.DATA.put(taskKey(task.id), JSON.stringify(task, null, 2), {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: meta.length < 1900 ? { summary: meta } : {},
  })
}

// every task, read 25 at a time (search index, progress page)
async function readAllTasks(env) {
  const keys = []
  let cursor
  do {
    const page = await env.DATA.list({ prefix: 'tasks/', cursor })
    keys.push(...page.objects.map((o) => o.key))
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  const out = []
  for (let i = 0; i < keys.length; i += 25) {
    const batch = await Promise.all(keys.slice(i, i + 25).map(async (k) => (await env.DATA.get(k))?.json().catch(() => null)))
    for (const t of batch) if (t?.id) out.push(t)
  }
  return out
}

// ---------------------------------------------------------------- the trash: trash/<taskId>.json, trash/sets/<setId>.json
const trashMeta = (x) => ({
  title: String(x?.title || '').slice(0, 300),
  subject: String(x?.subject || '').slice(0, 60),
  course: String(x?.course || '').slice(0, 40),
  setId: ID_RE.test(x?.setId || '') ? x.setId : '',
  taskCount: Array.isArray(x?.taskIds) ? String(x.taskIds.length) : '',
  deletedAt: new Date().toISOString(),
})
async function listTrash(env) {
  const tasks = []
  const sets = []
  let cursor
  let opened = 0
  do {
    const page = await env.DATA.list({ prefix: 'trash/', cursor, include: ['customMetadata'] })
    for (const o of page.objects) {
      const mt = o.key.match(/^trash\/([a-z0-9-]+)\.json$/i)
      const ms = o.key.match(/^trash\/sets\/([a-z0-9-]+)\.json$/i)
      if (!mt && !ms) continue
      let md = o.customMetadata || {}
      // deleted before the trash view: open it once for its title (a few hundred at most)
      if (!md.title && opened < 300) {
        opened++
        const x = await (await env.DATA.get(o.key))?.json().catch(() => null)
        if (x) md = { ...trashMeta(x), deletedAt: '' }
      }
      const base = { title: md.title || 'Untitled', deletedAt: md.deletedAt || (o.uploaded ? new Date(o.uploaded).toISOString() : '') }
      if (mt) tasks.push({ id: mt[1], ...base, subject: md.subject || '', setId: md.setId || undefined })
      else sets.push({ id: ms[1], ...base, course: md.course || '', subject: md.subject || '', taskCount: Number(md.taskCount) || 0 })
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  const newest = (a, b) => (b.deletedAt || '').localeCompare(a.deletedAt || '')
  return { tasks: tasks.sort(newest), sets: sets.sort(newest) }
}

// ---------------------------------------------------------------- version history (B2, public/versions.js)
// history/<taskId>/<key>.json, the last 50 per task; the object metadata carries what the list needs.
const historyPrefix = (id) => {
  if (!ID_RE.test(id)) throw new Error('bad id')
  return `history/${id}/`
}
async function listVersions(env, id) {
  const prefix = historyPrefix(id)
  const out = []
  let cursor
  do {
    const page = await env.DATA.list({ prefix, cursor, include: ['customMetadata'] })
    for (const o of page.objects) {
      const key = o.key.slice(prefix.length).replace(/\.json$/, '')
      if (!KEY_RE.test(key)) continue
      const md = o.customMetadata || {}
      const at = md.at || keyToIso(key)
      out.push({ key, at, savedAt: md.savedAt || at, via: md.via || 'edit', hash: md.hash || '', title: md.title || '' })
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return out.sort((a, b) => a.key.localeCompare(b.key))
}
// after a save of the editable fields; prev: the task before it. Never blocks the save itself.
async function recordVersion(env, task, { prev = null, via = 'edit' } = {}) {
  try {
    const stored = await listVersions(env, task.id)
    const { writes } = await planSave({ latest: stored.at(-1) || null, prev, task, via })
    for (const w of writes) {
      await env.DATA.put(`${historyPrefix(task.id)}${w.key}.json`, JSON.stringify({ taskId: task.id, ...w }), {
        httpMetadata: { contentType: 'application/json' },
        customMetadata: { at: w.at, savedAt: w.savedAt, via: w.via, hash: w.hash, title: w.title.slice(0, 300) },
      })
    }
    if (writes.length) {
      const keys = new Set([...stored.map((v) => v.key), ...writes.map((w) => w.key)])
      for (const k of pruneKeys(keys)) await env.DATA.delete(`${historyPrefix(task.id)}${k}.json`)
    }
  } catch (e) {
    console.error('version history', task.id, e)
  }
}

// ---------------------------------------------------------------- task sets (docs/roadmap-sets-polish-lean.md, A)
const setKey = (id) => {
  if (!ID_RE.test(id)) throw new Error('bad id')
  return `sets/${id}.json`
}
async function readSet(env, id) {
  const obj = await env.DATA.get(setKey(id))
  return obj ? obj.json() : null
}
async function writeSet(env, set) {
  await env.DATA.put(setKey(set.id), JSON.stringify(set, null, 2), { httpMetadata: { contentType: 'application/json' } })
}
async function listSets(env) {
  const out = []
  let cursor
  do {
    const page = await env.DATA.list({ prefix: 'sets/', cursor })
    for (const o of page.objects) {
      const s = await (await env.DATA.get(o.key))?.json().catch(() => null)
      if (s) out.push(s)
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return out.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
}

// add, remove or reorder the tasks of a set; tasks that join leave their old set, and task.setId follows
async function changeSetTasks(env, set, ops) {
  const now = new Date().toISOString()
  const { set: next, added, removed } = setTaskOps(set, ops)
  const others = new Map()
  for (const id of added) {
    const t = await readTask(env, id)
    if (!t) {
      next.taskIds = next.taskIds.filter((x) => x !== id)
      continue
    }
    if (t.setId && t.setId !== next.id) {
      const old = others.get(t.setId) || (await readSet(env, t.setId))
      if (old) others.set(old.id, { ...old, taskIds: (old.taskIds || []).filter((x) => x !== id) })
    }
    t.setId = next.id
    await writeTask(env, t)
  }
  for (const id of removed) {
    const t = await readTask(env, id)
    if (t && t.setId === next.id) {
      delete t.setId
      await writeTask(env, t)
    }
  }
  for (const o of others.values()) await writeSet(env, { ...o, updatedAt: now })
  next.updatedAt = now
  await writeSet(env, next)
  return next
}

async function listTasks(env) {
  const out = []
  let cursor
  do {
    const page = await env.DATA.list({ prefix: 'tasks/', cursor, include: ['customMetadata'] })
    for (const o of page.objects) {
      let s = null
      try {
        s = JSON.parse(o.customMetadata?.summary || 'null')
      } catch {}
      if (!s) {
        const t = await (await env.DATA.get(o.key))?.json().catch(() => null)
        s = t ? summary(t) : null
      }
      if (s) out.push(s)
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return out.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
}

const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('')

// images pasted into tasks are stored as images/<name>; for grading they are sent inline
async function inlineImages(env, list) {
  for (const it of list) {
    if (it.kind !== 'image') continue
    const m = String(it.value || '').match(/(?:^|\/)images\/([A-Za-z0-9._-]+)$/)
    if (!m) continue
    const obj = await env.DATA.get('images/' + m[1])
    if (!obj) continue
    const type = obj.httpMetadata?.contentType || 'image/png'
    it.value = `data:${type};base64,${Buffer.from(await obj.arrayBuffer()).toString('base64')}`
  }
  return list
}

// physics tasks are checked as physics: quantities with units, values put into formulas, rounded results
const checkMode = (subject) => (subject === 'Physics' ? 'physics' : undefined)

async function callCompute(env, path, body) {
  const res = await compute(env).fetch(
    new Request('http://container' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `compute ${res.status}`)
  return data
}

const EDITABLE = ['title', 'subject', 'source', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'guidelines', 'answerHtml', 'answerText', 'parts', 'gradingMode', 'packRef']

// The English (promptHtml) and Finnish (promptHtmlFi) statements are "in sync" when
// promptFiSourceHash = sha256(promptHtml) and promptFiHash = sha256(promptHtmlFi): then neither is translated again.
async function markInSync(task) {
  task.promptFiSourceHash = await sha256Hex(task.promptHtml || '')
  task.promptFiHash = await sha256Hex(task.promptHtmlFi || '')
}

// what changed on the task besides the new grading: its official grade and step checks made with the grading
const afterGrading = (t, set) => ({
  officialGrade: t.officialGrade || null,
  mode: effectiveMode(t, set),
  lastCheck: t.lastCheck || null,
  partChecks: (t.parts || []).map((p) => ({ id: p.id, lastCheck: p.lastCheck || null })),
})

// A Finnish statement that comes with the task (import, task-writing chats) counts as the translation
// of the English one, so it is not translated again until one of them is edited.
async function adoptFinnish(task, body) {
  if (typeof body.promptHtmlFi === 'string' && body.promptHtmlFi.trim()) {
    task.promptHtmlFi = body.promptHtmlFi
    await markInSync(task)
  }
}

// guests share the owner's API key: small daily allowances, counted per user and per day
async function underDailyLimit(env, kind, limit) {
  if (env.isOwner) return true
  const key = `meta/${kind}-${new Date().toISOString().slice(0, 10)}`
  const used = Number((await (await env.DATA.get(key))?.text()) || 0)
  if (used >= limit) return false
  await env.DATA.put(key, String(used + 1))
  return true
}

// ---------------------------------------------------------------- free use without signing in
// The notebook itself then lives in the visitor's browser; the Worker only checks steps and grades
// (FREE_GRADES_PER_DAY a day per visitor, counted by IP address, default 6).
// what a visitor may send at once: a step check or a Lean request is text, a grading can carry pasted pictures
const PUBLIC_MAX = { '/api/public/check': 512 * 1024, '/api/public/lean': 1024 * 1024, '/api/public/grade': 12 * 1024 * 1024 }
const shortItems = (list, n) => (Array.isArray(list) ? list.slice(0, n) : []).filter((i) => i && typeof i === 'object').map((i) => (i.kind === 'math' || i.kind === 'text' ? { ...i, value: String(i.value ?? '').slice(0, 4000) } : i))

async function handlePublic(path, request, env) {
  if (request.method !== 'POST') return null
  if (PUBLIC_MAX[path] && Number(request.headers.get('content-length') || 0) > PUBLIC_MAX[path]) return json({ error: 'That is too much to send at once.' }, 413)
  if (path === '/api/public/check') {
    const { items = [], mode } = await request.json().catch(() => ({}))
    return json(await callCompute(env, '/internal/check', { items: shortItems(items, 400), mode: mode === 'physics' ? 'physics' : undefined }))
  }
  if (path === '/api/public/grade') {
    const body = await request.json().catch(() => ({}))
    const src = body.task || {}
    const str = (v, n) => String(v ?? '').slice(0, n)
    const task = {
      title: str(src.title, 200) || 'Untitled task',
      subject: str(src.subject, 60) || 'Mathematics (long)',
      source: str(src.source, 200),
      maxPoints: Math.max(1, Math.min(60, Number(src.maxPoints) || 12)),
      guidelines: str(src.guidelines, 20000),
      lastCheck: src.lastCheck && Array.isArray(src.lastCheck.results) ? { results: src.lastCheck.results.slice(0, 400) } : null,
      leanSummary: str(src.leanSummary, 4000),
    }
    // a task in parts: labels and points from the task, the statement and answer of each part from body.parts
    const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : [])
    const parts = list(src.parts, 26).map((p, i) => ({
      label: str(p?.label, 8) || 'abcdefghijklmnopqrstuvwxyz'[i],
      maxPoints: Math.max(0, Math.min(60, Math.round(Number(p?.maxPoints)) || 0)),
      promptItems: list(body.parts?.[i]?.promptItems, 2000),
      items: list(body.parts?.[i]?.items, 4000),
      lastCheck: p?.lastCheck && Array.isArray(p.lastCheck.results) ? { results: p.lastCheck.results.slice(0, 400) } : null,
      leanSummary: str(p?.leanSummary, 4000),
    }))
    const free = await useFreeGrade(env, request)
    if (!free.ok) {
      return json({ error: `You have used today's ${free.limit} free gradings. Sign in with Google (free) for more; step checks still work.` }, 429)
    }
    const result = await callCompute(env, '/internal/grade', { task, items: list(body.items, 4000), promptItems: list(body.promptItems, 2000), parts: parts.length ? parts : undefined, lang: body.lang === 'fi' ? 'fi' : 'en' })
    return json({ at: new Date().toISOString(), model: result.model, usage: result.usage, result: result.grade, freeLeft: free.left })
  }
  // Lean (part C) without signing in: the browser keeps the task and its Lean statement; each formalisation and each
  // run counts as one of the day's free gradings
  if (path === '/api/public/lean') {
    const body = await request.json().catch(() => ({}))
    if (!leanAvailable(env)) return json({ error: 'Lean checking is not set up on this server.' }, 503)
    if (body.action === 'status') return json({ available: true, ...(await leanHealth(env)) })
    if (body.action === 'statement' || body.action === 'run') {
      const h = await leanHealth(env)
      if (!h.ready) return json({ error: LEAN_STARTING, starting: true }, 503)
    }
    const src = body.lean && typeof body.lean === 'object' ? body.lean : {}
    const s = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '')
    const lean = src.statement ? { suitable: true, statement: s(src.statement, 2000), readable: s(src.readable, 1200), answerType: s(src.answerType, 60), approvedAt: s(src.approvedAt, 40) || null, sig: s(src.sig, 80) } : null
    // the browser keeps the statement, so it comes back with the signature this server gave it: a statement made
    // anywhere else is never approved or run
    if ((body.action === 'approve' || body.action === 'run') && !(lean && sameText(lean.sig, await leanSig(env, lean)))) {
      return json({ error: 'This Lean statement was not made here. Make the statement again.' }, 409)
    }
    let free = null
    if (body.action === 'statement' || body.action === 'run') {
      free = await useFreeGrade(env, request)
      if (!free.ok) return json({ error: `You have used today's ${free.limit} free gradings and Lean runs. Sign in with Google (free) for more; step checks still work.` }, 429)
    }
    try {
      const out = await leanAction({ action: String(body.action || ''), lean, body, lang: body.lang === 'fi' ? 'fi' : 'en', check: leanCheck(env), ...leanApi(env) })
      if (body.action === 'statement' && out?.statement) out.sig = await leanSig(env, out)
      return json({ lean: out, ...(free ? { freeLeft: free.left } : {}) })
    } catch (e) {
      return json({ error: String(e.message || e) }, e.status || 500)
    }
  }
  return null
}

// The signature of a Lean statement made for a visitor (HMAC-SHA256 under a key only this Worker can derive).
async function leanSig(env, lean) {
  const enc = new TextEncoder()
  const seed = await crypto.subtle.digest('SHA-256', enc.encode('desq-lean-statement-v1:' + (env.LEAN_SIGN_KEY || env.DRIVE_TOKEN_KEY || env.ANTHROPIC_API_KEY || 'dev')))
  const key = await crypto.subtle.importKey('raw', seed, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${lean.statement}\n${lean.answerType || ''}`))
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
// equal strings, compared without stopping at the first difference
function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// one of a signed-out visitor's free gradings for today (FREE_GRADES_PER_DAY, counted per IP address)
async function useFreeGrade(env, request) {
  const limit = Number(env.FREE_GRADES_PER_DAY || 6)
  const ip = request.headers.get('cf-connecting-ip') || 'unknown'
  const key = `meta/free-grades/${new Date().toISOString().slice(0, 10)}/${(await sha256hex('desq-free:' + ip)).slice(0, 24)}`
  const used = Number((await (await env.DATA.get(key))?.text()) || 0)
  if (used >= limit) return { ok: false, limit, left: 0 }
  await env.DATA.put(key, String(used + 1))
  return { ok: true, limit, left: limit - used - 1 }
}

const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

async function handleData(path, request, env) {
  const method = request.method
  let m

  if (path === '/api/tasks' && method === 'GET') return json(await listTasks(env))

  if (path === '/api/tasks' && method === 'POST') {
    const body = await request.json().catch(() => ({}))
    const now = new Date().toISOString()
    const task = {
      id: now.slice(0, 10) + '-' + randomHex(3),
      title: body.title || 'Untitled task',
      subject: body.subject || 'Mathematics (long)',
      source: body.source || '',
      maxPoints: body.maxPoints ?? 12,
      promptHtml: body.promptHtml || '',
      promptHtmlFi: '',
      promptFiSourceHash: null,
      promptFiHash: null,
      guidelines: body.guidelines || '',
      answerHtml: '',
      answerText: '',
      createdAt: now,
      updatedAt: now,
      lastCheck: null,
      gradings: [],
    }
    if (body.parts) applyTaskEdit(task, { parts: body.parts }, ['parts'])
    creationFields(task, body)
    await adoptFinnish(task, body)
    await writeTask(env, task)
    // a new task made inside a set
    const set = typeof body.setId === 'string' && ID_RE.test(body.setId) ? await readSet(env, body.setId) : null
    if (set) {
      await changeSetTasks(env, set, { add: [task.id], index: Number.isInteger(body.index) ? body.index : undefined })
      task.setId = set.id
    }
    return json(task)
  }

  if ((m = path.match(/^\/api\/tasks\/([^/]+)$/))) {
    const id = m[1]
    if (method === 'GET') {
      const t = await readTask(env, id)
      return t ? json(t) : new Response('Not found', { status: 404 })
    }
    if (method === 'PUT') {
      const t = await readTask(env, id)
      if (!t) return json({ error: 'not found' }, 404)
      const body = await request.json()
      const prev = structuredClone(t)
      const before = { en: t.promptHtml || '', fi: t.promptHtmlFi || '' }
      applyTaskEdit(t, body, EDITABLE)
      // both statements sent changed in one request (e.g. a task-writing chat): they belong together
      if ((t.promptHtml || '') !== before.en && (t.promptHtmlFi || '') !== before.fi && (t.promptHtmlFi || '').trim()) {
        await markInSync(t)
      }
      t.updatedAt = new Date().toISOString()
      await writeTask(env, t)
      await recordVersion(env, t, { prev, via: new URL(request.url).searchParams.get('via') === 'drive' ? 'drive' : 'edit' })
      const refused = 'gradingMode' in body ? modeChange(t, body.gradingMode) : null
      return json({ ok: true, updatedAt: t.updatedAt, gradingMode: t.gradingMode || 'drill', leanState: leanState(t), ...(refused && !refused.ok ? { refused: refused.error } : {}) })
    }
    if (method === 'DELETE') {
      // never deleted outright: moved to trash/
      const obj = await env.DATA.get(taskKey(id))
      if (!obj) return json({ error: 'not found' }, 404)
      const text = await obj.text()
      // it leaves its set (the trashed copy keeps setId, so a restore can put it back)
      let t = {}
      try {
        t = JSON.parse(text)
      } catch {}
      await env.DATA.put(`trash/${id}.json`, text, { customMetadata: trashMeta(t) })
      await env.DATA.delete(taskKey(id))
      if (t.setId) {
        const set = await readSet(env, t.setId)
        if (set) await writeSet(env, { ...set, taskIds: (set.taskIds || []).filter((x) => x !== id), updatedAt: new Date().toISOString() })
      }
      return json({ ok: true })
    }
  }

  // ---------------------------------------------------------------- version history and the trash (B2)
  if ((m = path.match(/^\/api\/tasks\/([^/]+)\/versions$/)) && method === 'GET') {
    if (!ID_RE.test(m[1])) return json({ error: 'not found' }, 404)
    return json((await listVersions(env, m[1])).reverse().map(({ hash, ...v }) => v))
  }
  if ((m = path.match(/^\/api\/tasks\/([^/]+)\/versions\/([^/]+)$/)) && method === 'GET') {
    if (!ID_RE.test(m[1]) || !KEY_RE.test(m[2])) return json({ error: 'not found' }, 404)
    const obj = await env.DATA.get(`${historyPrefix(m[1])}${m[2]}.json`)
    return obj ? json(await obj.json()) : json({ error: 'not found' }, 404)
  }
  // the version's fields go back into the task, which makes a new version ('restore'); the gradings, the official
  // grade and the step checks stay as they are
  if ((m = path.match(/^\/api\/tasks\/([^/]+)\/versions\/([^/]+)\/restore$/)) && method === 'POST') {
    if (!ID_RE.test(m[1]) || !KEY_RE.test(m[2])) return json({ error: 'not found' }, 404)
    const t = await readTask(env, m[1])
    const obj = await env.DATA.get(`${historyPrefix(m[1])}${m[2]}.json`)
    if (!t || !obj) return json({ error: 'not found' }, 404)
    const v = await obj.json()
    const prev = structuredClone(t)
    applyTaskEdit(t, { ...v.fields, parts: v.fields.parts || [] }, VERSION_FIELDS)
    if ((t.promptHtml || '') !== (prev.promptHtml || '') && (t.promptHtmlFi || '') !== (prev.promptHtmlFi || '') && (t.promptHtmlFi || '').trim()) {
      await markInSync(t)
    }
    t.updatedAt = new Date().toISOString()
    await writeTask(env, t)
    await recordVersion(env, t, { prev, via: 'restore' })
    return json(t)
  }
  if (path === '/api/trash' && method === 'GET') return json(await listTrash(env))
  if ((m = path.match(/^\/api\/trash\/tasks\/([^/]+)\/restore$/)) && method === 'POST') {
    const id = m[1]
    if (!ID_RE.test(id)) return json({ error: 'not found' }, 404)
    const obj = await env.DATA.get(`trash/${id}.json`)
    if (!obj) return json({ error: 'not found' }, 404)
    if (await env.DATA.head(taskKey(id))) return json({ error: 'A task with this id is already in the notebook.' }, 409)
    const t = await obj.json()
    const setId = t.setId
    delete t.setId
    t.updatedAt = new Date().toISOString()
    await writeTask(env, t)
    await env.DATA.delete(`trash/${id}.json`)
    // back into its set; a set that is in the trash too gets it back when the set is restored
    let set = setId ? await readSet(env, setId) : null
    if (set) set = await changeSetTasks(env, set, { add: [id] })
    else if (setId && ID_RE.test(setId)) {
      const tobj = await env.DATA.get(`trash/sets/${setId}.json`)
      const ts = tobj ? await tobj.json().catch(() => null) : null
      if (ts && !(ts.taskIds || []).includes(id)) {
        ts.taskIds = [...(ts.taskIds || []), id]
        await env.DATA.put(`trash/sets/${setId}.json`, JSON.stringify(ts, null, 2), { customMetadata: { ...(tobj.customMetadata || {}), ...trashMeta(ts) } })
      }
    }
    return json({ ok: true, task: summary(set ? { ...t, setId: set.id } : t), set: set ? { id: set.id, title: set.title } : null })
  }
  if ((m = path.match(/^\/api\/trash\/sets\/([^/]+)\/restore$/)) && method === 'POST') {
    const id = m[1]
    if (!ID_RE.test(id)) return json({ error: 'not found' }, 404)
    const obj = await env.DATA.get(`trash/sets/${id}.json`)
    if (!obj) return json({ error: 'not found' }, 404)
    if (await readSet(env, id)) return json({ error: 'A set with this id is already in the notebook.' }, 409)
    const set = await obj.json()
    const ids = (set.taskIds || []).filter((x) => ID_RE.test(x))
    let next = { ...set, taskIds: [], updatedAt: new Date().toISOString() }
    await writeSet(env, next)
    await env.DATA.delete(`trash/sets/${id}.json`)
    // its tasks come back to it, unless they are in the trash or in another set now
    const back = []
    for (const tid of ids) {
      const t = await readTask(env, tid)
      if (t && !t.setId) back.push(tid)
    }
    if (back.length) next = await changeSetTasks(env, next, { add: back })
    return json({ ok: true, set: next, tasks: back.length, left: ids.length - back.length })
  }

  // ---------------------------------------------------------------- sets
  if (path === '/api/sets' && method === 'GET') return json(await listSets(env))
  if (path === '/api/sets' && method === 'POST') {
    const body = await request.json().catch(() => ({}))
    let set = newSet({ ...body, id: undefined })
    await writeSet(env, set)
    if (Array.isArray(body.taskIds) && body.taskIds.length) set = await changeSetTasks(env, set, { add: body.taskIds })
    return json(set)
  }
  if ((m = path.match(/^\/api\/sets\/([^/]+)$/))) {
    const set = await readSet(env, m[1])
    if (!set) return json({ error: 'not found' }, 404)
    if (method === 'GET') return json(set)
    if (method === 'PUT') {
      const next = updateSet(set, await request.json().catch(() => ({})))
      await writeSet(env, next)
      return json(next)
    }
    if (method === 'DELETE') {
      // moved to trash/sets/; its tasks stay, ungrouped
      await env.DATA.put(`trash/sets/${set.id}.json`, JSON.stringify(set, null, 2), { customMetadata: trashMeta(set) })
      for (const id of set.taskIds || []) {
        const t = await readTask(env, id)
        if (t && t.setId === set.id) {
          delete t.setId
          await writeTask(env, t)
        }
      }
      await env.DATA.delete(setKey(set.id))
      return json({ ok: true })
    }
  }
  if ((m = path.match(/^\/api\/sets\/([^/]+)\/tasks$/)) && method === 'POST') {
    const set = await readSet(env, m[1])
    if (!set) return json({ error: 'not found' }, 404)
    return json(await changeSetTasks(env, set, await request.json().catch(() => ({}))))
  }

  // two-way Drive sync: the task was edited in Drive and in Desq between two passes, and the Drive version was
  // saved as a copy ({ fileId, name, at }); null clears it ("Dismiss"). Sync bookkeeping, so updatedAt stays.
  if ((m = path.match(/^\/api\/tasks\/([^/]+)\/drive-conflict$/)) && method === 'PUT') {
    const t = await readTask(env, m[1])
    if (!t) return json({ error: 'not found' }, 404)
    const body = await request.json().catch(() => null)
    const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null)
    if (body && str(body.fileId, 200)) t.driveConflict = { fileId: str(body.fileId, 200), name: str(body.name, 300), at: str(body.at, 40) }
    else delete t.driveConflict
    await writeTask(env, t)
    return json({ ok: true, driveConflict: t.driveConflict || null, updatedAt: t.updatedAt })
  }

  if ((m = path.match(/^\/api\/tasks\/([^/]+)\/check$/)) && method === 'POST') {
    const t = await readTask(env, m[1])
    if (!t) return json({ error: 'not found' }, 404)
    const { items = [], partId } = await request.json()
    const part = partId ? (t.parts || []).find((p) => p.id === partId) : null
    if (partId && !part) return json({ error: 'not found' }, 404)
    const set = t.setId ? await readSet(env, t.setId) : null
    if (checksLocked(t, set)) return json({ error: 'Scored task: step checks open after the official grading.' }, 403)
    const out = await callCompute(env, '/internal/check', { items, mode: checkMode(t.subject) })
    const check = { at: new Date().toISOString(), items, results: out.results || [] }
    if (part) part.lastCheck = check
    else t.lastCheck = check
    await writeTask(env, t)
    return json(check)
  }

  if ((m = path.match(/^\/api\/tasks\/([^/]+)\/grade$/)) && method === 'POST') {
    const t = await readTask(env, m[1])
    if (!t) return json({ error: 'not found' }, 404)
    const body = await request.json()
    const lang = body.lang === 'fi' ? 'fi' : 'en'
    const set = t.setId ? await readSet(env, t.setId) : null
    if (gradingWaits(set)) return json({ error: GRADING_WAITS }, 403)
    const parts = gradeParts(t, body.parts)
    const limit = Number(env.GUEST_GRADES_PER_DAY || 10)
    if (!(await underDailyLimit(env, 'grades', limit))) {
      return json({ error: `Daily grading limit reached (${limit}). Step checks still work.` }, 429)
    }
    // a scored task's step checks wait for the official grading: the grader still gets one, made here
    const checkHere = checksLocked(t, set)
    if (checkHere) {
      // a step check that fails or times out never stops the grading: the grader then works without it
      const check = async (list) => {
        if (!list.some((i) => i.kind === 'math')) return null
        try {
          const out = await callCompute(env, '/internal/check', { items: list, mode: checkMode(t.subject) })
          return { at: new Date().toISOString(), items: list, results: out.results || [] }
        } catch (e) {
          console.error('step check before grading failed:', String(e.message || e))
          return null
        }
      }
      if (parts) {
        for (const p of parts) {
          p.lastCheck = (await check(p.items)) || p.lastCheck
          const stored = t.parts.find((x) => x.id === p.id)
          if (stored) stored.lastCheck = p.lastCheck
        }
      } else t.lastCheck = (await check(body.items || [])) || t.lastCheck
    }
    const items = await inlineImages(env, body.items || [])
    const promptItems = await inlineImages(env, body.promptItems || [])
    for (const p of parts || []) {
      p.items = await inlineImages(env, p.items)
      p.promptItems = await inlineImages(env, p.promptItems)
    }
    const result = await callCompute(env, '/internal/grade', { task: { ...t, leanSummary: taskLeanSummary(t, body.items || []) }, items, promptItems, parts, lang })
    // read again: the task may have been saved while Claude was grading (step checks made above go with it)
    const fresh = (await readTask(env, m[1])) || t
    if (fresh !== t && checkHere) {
      fresh.lastCheck = t.lastCheck
      for (const p of fresh.parts || []) p.lastCheck = (t.parts || []).find((x) => x.id === p.id)?.lastCheck ?? p.lastCheck
    }
    const entry = recordGrading(fresh, { model: result.model, usage: result.usage, result: result.grade, lang }, set, undefined, t)
    await writeTask(env, fresh)
    return json({ ...entry, after: afterGrading(fresh, set) })
  }

  // Lean (part C): is the checker awake? Opening the Lean tab asks, which also wakes it.
  if (path === '/api/lean/status' && method === 'GET') {
    if (!leanAvailable(env)) return json({ available: false })
    return json({ available: true, ...(await leanHealth(env)) })
  }

  // Lean: formalise the statement, approve it, or check the answer (public/lean.js, server/leanflow.mjs).
  // partId: one part of a task in parts. Each formalisation and each run counts against a guest's daily gradings.
  if ((m = path.match(/^\/api\/tasks\/([^/]+)\/lean$/)) && method === 'POST') {
    if (!leanAvailable(env)) return json({ error: 'Lean checking is not set up on this server.' }, 503)
    const t = await readTask(env, m[1])
    if (!t) return json({ error: 'not found' }, 404)
    const body = await request.json().catch(() => ({}))
    const action = String(body.action || '')
    const partId = typeof body.partId === 'string' ? body.partId : null
    const target = (task) => (partId ? (task.parts || []).find((p) => p.id === partId) : task)
    const x = target(t)
    if (!x) return json({ error: 'not found' }, 404)
    const set = t.setId ? await readSet(env, t.setId) : null
    if (action === 'run' && checksLocked(t, set)) return json({ error: 'Scored task: Lean opens after the official grading, like the step checks.' }, 403)
    if (action === 'statement' || action === 'run') {
      const h = await leanHealth(env)
      if (!h.ready) return json({ error: LEAN_STARTING, starting: true }, 503)
      const limit = Number(env.GUEST_GRADES_PER_DAY || 10)
      if (!(await underDailyLimit(env, 'grades', limit))) return json({ error: `Daily limit reached (${limit} gradings and Lean runs). Step checks still work.` }, 429)
    }
    let lean
    try {
      lean = await leanAction({ action, lean: x.lean, body, lang: body.lang === 'fi' ? 'fi' : 'en', check: leanCheck(env), ...leanApi(env) })
    } catch (e) {
      return json({ error: String(e.message || e) }, e.status || 500)
    }
    // read again just before writing: the task may have been saved meanwhile
    const fresh = (await readTask(env, m[1])) || t
    const y = target(fresh)
    if (!y) return json({ error: 'not found' }, 404)
    if (action === 'statement' && ((y.promptHtml || '') !== (x.promptHtml || '') || (t.promptHtml || '') !== (fresh.promptHtml || ''))) return json({ error: 'The task statement was edited meanwhile. Formalise it again.' }, 409)
    if (action !== 'statement' && (y.lean?.statement !== x.lean?.statement || (action === 'run' && !y.lean?.approvedAt))) return json({ error: 'The Lean statement changed meanwhile. Approve it again.' }, 409)
    y.lean = lean
    await writeTask(env, fresh)
    return json({ lean })
  }

  // the other language's statement, made ahead of time after one of them is saved (never on the EN/FI click).
  // Only for the owner. from: 'en' (English edited -> make the Finnish) or 'fi' (Finnish edited -> make the English)
  if ((m = path.match(/^\/api\/tasks\/([^/]+)\/translate$/)) && method === 'POST') {
    if (!env.isOwner) return json({ error: 'Translation is only available to the notebook owner.' }, 403)
    const t = await readTask(env, m[1])
    if (!t) return json({ error: 'not found' }, 404)
    const body = await request.json().catch(() => ({}))
    const from = body.from === 'fi' ? 'fi' : 'en'
    // partId: one part's statement (each part has its own EN/FI pair); otherwise the task's own (the introduction)
    const partId = typeof body.partId === 'string' ? body.partId : null
    const target = (task) => (partId ? (task.parts || []).find((p) => p.id === partId) : task)
    const x0 = target(t)
    if (!x0) return json({ error: 'not found' }, 404)
    const source = (from === 'en' ? x0.promptHtml : x0.promptHtmlFi) || ''
    const hash = await sha256Hex(source)
    const pair = (x, extra = {}) => json({ partId, promptHtml: x.promptHtml || '', promptHtmlFi: x.promptHtmlFi || '', promptFiSourceHash: x.promptFiSourceHash, promptFiHash: x.promptFiHash, ...extra })
    if ((from === 'en' ? x0.promptFiSourceHash : x0.promptFiHash) === hash) return pair(x0, { cached: true })
    const out = source.trim()
      ? await translateHtml(source, { from, apiKey: env.ANTHROPIC_API_KEY, model: env.TRANSLATE_MODEL || env.CLAUDE_MODEL })
      : ''
    // read again just before writing, so an edit saved during the translation is not lost
    const fresh = (await readTask(env, m[1])) || t
    const x = target(fresh)
    if (!x) return json({ error: 'not found' }, 404)
    const freshSource = (from === 'en' ? x.promptHtml : x.promptHtmlFi) || ''
    if ((await sha256Hex(freshSource)) !== hash) return pair(x, { stale: true })
    if (from === 'en') x.promptHtmlFi = out
    else x.promptHtml = out
    await markInSync(x)
    await writeTask(env, fresh)
    await recordVersion(env, fresh, { via: 'edit' }) // the translation joins the edit it follows
    return pair(x)
  }

  // a study file from the user's own Google Drive -> separate tasks (the browser reads the file and sends its content)
  if (path === '/api/drive-import' && method === 'POST') {
    const body = await request.json().catch(() => ({}))
    const file = body.file || {}
    if (!file.id || !file.name) return json({ error: 'No file.' }, 400)
    const limit = Number(env.GUEST_IMPORTS_PER_DAY || 5)
    if (!(await underDailyLimit(env, 'imports', limit))) return json({ error: `Daily limit of ${limit} files reached.` }, 429)
    const found = await extractTasks({
      name: file.name,
      text: body.text,
      pdfBase64: body.pdf,
      image: body.image,
      bilingual: env.isOwner, // English + Finnish for the owner; others get the statement as written
      apiKey: env.ANTHROPIC_API_KEY || (env.DEV_ANTHROPIC_URL ? 'dev' : ''),
      model: env.CLAUDE_MODEL,
      baseUrl: env.DEV_ANTHROPIC_URL, // only for local tests under wrangler dev (a mock of the Messages API)
    })
    const have = new Set((await listTasks(env)).filter((t) => t.driveFileId === file.id).map((t) => t.driveNumber))
    const created = []
    let skipped = 0
    for (const x of found) {
      if (have.has(x.number)) {
        skipped++
        continue
      }
      const now = new Date().toISOString()
      const task = {
        id: now.slice(0, 10) + '-' + randomHex(3),
        title: x.title,
        subject: x.subject,
        source: `${file.name.replace(/\.[a-z0-9]{1,5}$/i, '')} · ${x.number}`.slice(0, 200),
        maxPoints: x.maxPoints,
        promptHtml: statementToHtml(x.statement),
        promptHtmlFi: statementToHtml(x.statementFi),
        promptFiSourceHash: null,
        promptFiHash: null,
        guidelines: x.solution ? `From the file (${file.name}):\n${x.solution}` : '',
        answerHtml: '',
        answerText: '',
        createdAt: now,
        updatedAt: now,
        lastCheck: null,
        gradings: [],
        origin: { driveFileId: file.id, name: file.name, link: typeof file.link === 'string' ? file.link.slice(0, 300) : null, number: x.number },
      }
      // an exercise with sub-parts a), b) ... is one task in parts (the statement is their shared introduction)
      if (x.parts?.length) {
        applyTaskEdit(task, { parts: x.parts.map((p) => ({ label: p.label, maxPoints: p.maxPoints, promptHtml: statementToHtml(p.statement), promptHtmlFi: statementToHtml(p.statementFi) })) }, ['parts'])
        for (const p of task.parts || []) {
          if (!p.promptHtmlFi) continue
          p.promptFiSourceHash = await sha256Hex(p.promptHtml)
          p.promptFiHash = await sha256Hex(p.promptHtmlFi)
        }
      }
      if (task.promptHtmlFi) await markInSync(task)
      await writeTask(env, task)
      created.push(summary(task))
    }
    // "Put them in a new set": the new tasks become a set named after the file
    let set = null
    if (body.newSet === true && created.length) {
      const counts = {}
      for (const t of created) counts[t.subject] = (counts[t.subject] || 0) + 1
      const subject = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0]
      set = newSet({ title: file.name.replace(/\.[a-z0-9]{1,5}$/i, '').slice(0, 200) || 'Untitled set', subject })
      await writeSet(env, set)
      set = await changeSetTasks(env, set, { add: created.map((t) => t.id) })
    }
    return json({ found: found.length, created, skipped, set })
  }

  if (path === '/api/images' && method === 'POST') {
    // pasted pictures only: the stored type is one of these, never what the request claims (no HTML or SVG from here)
    const claimed = (request.headers.get('content-type') || 'image/png').split(';')[0].trim().toLowerCase()
    const type = IMAGE_TYPES[claimed] ? claimed : null
    if (!type) return json({ error: 'Only PNG, JPEG, GIF and WebP pictures can be pasted.' }, 415)
    const bytes = await request.arrayBuffer()
    if (bytes.byteLength > 20 * 1024 * 1024) return json({ error: 'image too large' }, 413)
    const ext = IMAGE_TYPES[type]
    const digest = await crypto.subtle.digest('SHA-1', bytes)
    const name = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16) + '.' + ext
    await env.DATA.put('images/' + name, bytes, { httpMetadata: { contentType: type } })
    return json({ src: '/images/' + name })
  }

  // /api/export/image/<name> is the same as /images/<name>, under the backup path (see README)
  if ((m = path.match(/^\/(?:api\/export\/image|images)\/([A-Za-z0-9._-]+)$/)) && method === 'GET') {
    const obj = await env.DATA.get('images/' + m[1])
    if (!obj) return new Response('Not found', { status: 404 })
    // a picture, or a download: an older upload with any other type is never shown as a page
    const stored = String(obj.httpMetadata?.contentType || '').split(';')[0].trim().toLowerCase()
    return new Response(obj.body, {
      headers: {
        'content-type': IMAGE_TYPES[stored] ? stored : 'application/octet-stream',
        ...(IMAGE_TYPES[stored] ? {} : { 'content-disposition': 'attachment' }),
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, max-age=31536000, immutable',
      },
    })
  }

  // two-way Drive sync state (docs/drive-two-way-sync.md): folder ids, one record per task file, Inbox files done
  if (path === '/api/drive/sync-state' && method === 'GET') {
    const obj = await env.DATA.get('meta/drive-sync.json')
    return json(obj ? await obj.json() : {})
  }
  if (path === '/api/drive/sync-state' && method === 'PUT') {
    const text = await request.text()
    if (text.length > 4 * 1024 * 1024) return json({ error: 'sync state too large' }, 413)
    let body
    try {
      body = JSON.parse(text)
    } catch {
      return json({ error: 'not JSON' }, 400)
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'not an object' }, 400)
    await env.DATA.put('meta/drive-sync.json', JSON.stringify(body), { httpMetadata: { contentType: 'application/json' } })
    // a pass that holds the sync lock keeps it while it saves its progress
    const holder = request.headers.get('x-desq-lock') || new URL(request.url).searchParams.get('lock')
    if (holder) await DriveToken.takeLock(env.DATA, holder)
    return json({ ok: true })
  }

  // phase 2: the lasting Drive permission (cloud/drivetoken.mjs). The browser sends the one-time code from Google
  // once; afterwards it asks here for access tokens, and the scheduled pass makes its own.
  if (path.startsWith('/api/drive/') && ['connect', 'token', 'disconnect'].includes(path.slice(11))) {
    if (!DriveToken.offlineReady(env)) return json({ error: 'Lasting Drive access is not set up on this server.' }, 501)
    try {
      if (path === '/api/drive/connect' && method === 'POST') {
        const body = await request.json().catch(() => ({}))
        return json(await DriveToken.connect(env, body.code, new URL(request.url).origin))
      }
      if (path === '/api/drive/token' && method === 'GET') {
        const t = await DriveToken.accessToken(env, { fresh: new URL(request.url).searchParams.get('fresh') === '1' })
        return t ? json(t) : json({ error: 'Drive is not connected.', code: 'not_connected' }, 404)
      }
      if (path === '/api/drive/disconnect' && method === 'POST') {
        await DriveToken.disconnect(env)
        return json({ ok: true })
      }
    } catch (e) {
      if (e instanceof DriveToken.TokenError) return json({ error: e.message, code: e.code }, e.status)
      throw e
    }
  }
  // the last pass was made by a tab that has now closed: the next scheduled pass goes ahead (another open tab
  // syncs again within 5 minutes and takes over)
  if (path === '/api/drive/tab-closed' && method === 'POST') {
    // only between passes (a pass in progress sets lastPassBy itself), so no saved progress is overwritten
    const holder = 'closing-' + randomHex(4)
    if (!(await DriveToken.takeLock(env.DATA, holder))) return json({ ok: false })
    try {
      const obj = await env.DATA.get('meta/drive-sync.json')
      const s = obj ? await obj.json() : null
      if (s && s.lastPassBy === 'browser') {
        s.lastPassBy = 'closed tab'
        await env.DATA.put('meta/drive-sync.json', JSON.stringify(s), { httpMetadata: { contentType: 'application/json' } })
      }
    } finally {
      await DriveToken.dropLock(env.DATA, holder)
    }
    return json({ ok: true })
  }
  // one pass at a time across tabs, devices and the scheduled pass
  if (path === '/api/drive/lock' && method === 'POST') {
    const body = await request.json().catch(() => ({}))
    if (body.release) {
      await DriveToken.dropLock(env.DATA, body.holder)
      return json({ ok: true })
    }
    const ok = await DriveToken.takeLock(env.DATA, body.holder)
    return json({ ok }, ok ? 200 : 409)
  }

  // the old one-way backup ("Desq backup" folder); kept for one release after the two-way sync replaced it
  if (path === '/api/drive' && method === 'GET') {
    const obj = await env.DATA.get('meta/drive.json')
    return json(obj ? await obj.json() : {})
  }
  if (path === '/api/drive' && method === 'PUT') {
    const body = await request.json()
    const clean = {
      folderId: typeof body.folderId === 'string' ? body.folderId.slice(0, 200) : null,
      folderName: typeof body.folderName === 'string' ? body.folderName.slice(0, 200) : null,
      lastSync: typeof body.lastSync === 'string' ? body.lastSync.slice(0, 40) : null,
    }
    await env.DATA.put('meta/drive.json', JSON.stringify(clean))
    return json(clean)
  }

  // everything, for copying to a folder (extras/sync-from-cloud.js) and for the Drive sync;
  // trash lists the ids of deleted tasks (trash/<id>.json), so the sync can tell "deleted" from "missing"
  // the text of every task for searching (B3, public/search.js): the app keeps it until a task changes
  if (path === '/api/search-index' && method === 'GET') return json((await readAllTasks(env)).map(searchDoc))

  // the progress page (B5, public/progress.js): scores and the graders' issues of every task
  if (path === '/api/progress-data' && method === 'GET') return json((await readAllTasks(env)).map(progressDoc))
  // the graders' comments grouped by topic: one Claude call, kept until the comments change
  if (path === '/api/progress/topics' && method === 'POST') {
    const body = await request.json().catch(() => ({}))
    const lang = body.lang === 'fi' ? 'fi' : 'en'
    const model = progressModel((await readAllTasks(env)).map(progressDoc), await listSets(env))
    const items = topicItems(model.issues)
    if (!items.length) return json({ topics: [], at: null })
    const key = await topicsKey(items, lang)
    const cacheKey = `meta/progress-topics-${lang}.json`
    const cached = await (await env.DATA.get(cacheKey))?.json().catch(() => null)
    if (cached?.key === key) return json({ topics: cached.topics, at: cached.at, cached: true })
    const apiKey = env.ANTHROPIC_API_KEY || (env.DEV_ANTHROPIC_URL ? 'dev' : '')
    if (!apiKey) return json({ error: 'Grouping by topic needs the Claude API.', code: 'off' }, 501)
    if (!(await underDailyLimit(env, 'topics', Number(env.GUEST_TOPICS_PER_DAY || 5)))) return json({ error: 'Daily limit for grouping the comments reached.', code: 'limit' }, 429)
    const topics = await groupIssues(items, { lang, apiKey, model: env.CLAUDE_MODEL, baseUrl: env.DEV_ANTHROPIC_URL })
    const at = new Date().toISOString()
    await env.DATA.put(cacheKey, JSON.stringify({ key, topics, at }))
    return json({ topics, at })
  }

  if (path === '/api/export' && method === 'GET') {
    const tasks = []
    const images = []
    const trash = []
    for (const prefix of ['tasks/', 'images/', 'trash/']) {
      let cursor
      do {
        const page = await env.DATA.list({ prefix, cursor })
        for (const o of page.objects) {
          if (prefix === 'tasks/') tasks.push(await (await env.DATA.get(o.key)).json())
          else if (prefix === 'images/') images.push({ name: o.key.slice(7), size: o.size })
          else if (/^trash\/[a-z0-9-]+\.json$/i.test(o.key)) trash.push(o.key.slice(6, -5))
        }
        cursor = page.truncated ? page.cursor : undefined
      } while (cursor)
    }
    return json({ exportedAt: new Date().toISOString(), tasks, sets: await listSets(env), images, trash })
  }

  // bring tasks over from a local Desq (same JSON as data/tasks/*.json), the browser notebook, or a course chat.
  // sets: whole sets (as /api/export gives them). set: one set (new, or an existing id) that gets all the imported
  // tasks in their order; setId: an existing set that gets them. A task's own setId is kept when that set exists.
  if (path === '/api/import' && method === 'POST') {
    const body = await request.json()
    const now = new Date().toISOString()
    const sets = new Map()
    for (const s of Array.isArray(body.sets) ? body.sets : []) {
      if (!s || typeof s !== 'object') continue
      const set = importedSet(s, now)
      await writeSet(env, set)
      sets.set(set.id, set)
    }
    let target = null
    if (body.set && typeof body.set === 'object') {
      const existing = ID_RE.test(body.set.id || '') ? await readSet(env, body.set.id) : null
      target = existing ? updateSet(existing, body.set, now) : newSet(body.set, now)
      await writeSet(env, target)
    } else if (typeof body.setId === 'string' && ID_RE.test(body.setId)) target = await readSet(env, body.setId)
    let n = 0
    const ids = []
    for (const t of body.tasks || []) {
      if (!t || !ID_RE.test(t.id || '')) continue
      // Today's activity: the last time an import brought this task (not the browser notebook moving into the account)
      if (body.source !== 'browser') t.importedAt = now
      // a task that brings its own Finnish statement skips the translation
      if (t.promptHtmlFi && !t.promptFiSourceHash) await markInSync(t)
      if (t.parts) {
        t.parts = importedParts(t.parts)
        if (!t.parts) delete t.parts
        else t.maxPoints = partsTotal(t.parts)
      }
      const old = await readTask(env, t.id)
      if (t.gradingMode !== 'scored') delete t.gradingMode
      if (t.allowStepCheck !== true) delete t.allowStepCheck
      protectScored(old, t) // an official grading can't be changed or cleared
      // membership comes from the sets: keep the stored one unless this import says otherwise
      if (!t.setId && old?.setId) t.setId = old.setId
      if (t.setId && !sets.has(t.setId) && !(await readSet(env, t.setId))) delete t.setId
      await writeTask(env, t)
      if (old) await recordVersion(env, t, { prev: old, via: 'import' })
      ids.push(t.id)
      n++
    }
    if (target) target = await changeSetTasks(env, target, { add: ids, order: [...(target.taskIds || []).filter((id) => !ids.includes(id)), ...ids] })
    return json({ imported: n, sets: sets.size, set: target ? { id: target.id, title: target.title } : null })
  }

  return null
}

// ---------------------------------------------------------------- Drive sync with no tab open (phase 2)
// Every 10 minutes (wrangler.jsonc "triggers"), one pass for each notebook with a lasting Drive permission, the same
// pass the browser runs (public/drivesync.js) on the same state file. Desq is reached through the same routes the
// browser uses (handleData), so every rule applies as it does there. Skipped while another pass holds the lock, and
// while a browser has synced in the last 7 minutes: an open tab syncs every 5 minutes and keeps its editor in step.
const BROWSER_ACTIVE_MS = 7 * 60 * 1000

function internalDesq(env, holder) {
  const call = async (method, path, body, raw) => {
    const headers = { 'x-desq-lock': holder }
    let payload
    if (raw) {
      payload = raw.bytes
      headers['content-type'] = raw.type
    } else if (body !== undefined) {
      payload = JSON.stringify(body)
      headers['content-type'] = 'application/json'
    }
    const url = new URL('https://desq.internal' + path)
    const res = await handleData(url.pathname, new Request(url, { method, headers, body: payload }), env)
    if (!res) throw new Error(`no route ${method} ${path}`)
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`)
    return res
  }
  const j = async (...a) => (await call(...a)).json()
  return {
    exportAll: () => j('GET', '/api/export'),
    updateTask: (id, fields) => j('PUT', `/api/tasks/${id}?via=drive`, fields),
    deleteTask: (id) => j('DELETE', `/api/tasks/${id}`),
    setConflict: (id, conflict) => j('PUT', `/api/tasks/${id}/drive-conflict`, conflict),
    async createTask(body) {
      const { answerHtml, answerText, ...rest } = body
      const t = await j('POST', '/api/tasks', rest)
      if (answerHtml) await j('PUT', `/api/tasks/${t.id}?via=drive`, { answerHtml, answerText })
      return t
    },
    driveImport: (body) => j('POST', '/api/drive-import', body),
    uploadImage: (bytes, type) => j('POST', '/api/images', undefined, { bytes, type }),
    image: async (name) => (await call('GET', `/images/${name}`)).blob(),
    saveState: (s) => j('PUT', '/api/drive/sync-state', s), // also renews the lock (x-desq-lock)
    setTasks: (id, ops) => j('POST', `/api/sets/${id}/tasks`, ops),
    listSets: () => j('GET', '/api/sets'),
    createSet: (body) => j('POST', '/api/sets', body),
    // the lobby catalog (built into the assets by cloud/build-assets.js): an Inbox file naming a lobby level set
    lobbyCatalog: async () => {
      if (!env.ASSETS) return null
      const r = await env.ASSETS.fetch(new Request('https://desq.assets/lobby-data/index.json'))
      return r.ok ? r.json() : null
    },
  }
}

export async function serverPass(rootEnv, prefix, { force = false } = {}) {
  const env = { ...rootEnv, DATA: scoped(rootEnv.DATA, prefix), isOwner: prefix === '', userPrefix: prefix, ROOT_DATA: rootEnv.DATA }
  const readState = async () => {
    const obj = await env.DATA.get('meta/drive-sync.json')
    return obj ? obj.json() : {}
  }
  const state = await readState()
  if (!state.folderId) return { skipped: 'no Desq folder' }
  if (!force && state.lastPassBy === 'browser' && state.lastSync && Date.now() - Date.parse(state.lastSync) < BROWSER_ACTIVE_MS) {
    return { skipped: 'a browser is syncing' }
  }
  const holder = 'server-' + randomHex(6)
  if (!(await DriveToken.takeLock(env.DATA, holder))) return { skipped: 'another pass is running' }
  try {
    const t = await DriveToken.accessToken(env, { fresh: true })
    if (!t) return { skipped: 'Drive not connected' }
    // DEV_GOOGLE_URL (local tests only): a fake Google Drive instead of www.googleapis.com
    const fetchImpl = env.DEV_GOOGLE_URL ? (url, init) => fetch(String(url).replace('https://www.googleapis.com', env.DEV_GOOGLE_URL), init) : (url, init) => fetch(url, init)
    const drive = driveClient(fetchImpl, () => t.access_token)
    const { report } = await syncPass({ drive, desq: internalDesq(env, holder), state: { ...state, lastPassBy: 'server', serverError: null }, canRead: t.canRead })
    return { report }
  } catch (e) {
    // shown in the sidebar until a pass works again
    const s = await readState()
    s.serverError = { at: new Date().toISOString(), message: String(e.message || e).slice(0, 300) }
    await env.DATA.put('meta/drive-sync.json', JSON.stringify(s), { httpMetadata: { contentType: 'application/json' } })
    return { error: s.serverError.message }
  } finally {
    await DriveToken.dropLock(env.DATA, holder)
  }
}

export default {
  async scheduled(controller, env, ctx) {
    if (!DriveToken.offlineReady(env)) return
    ctx.waitUntil(
      (async () => {
        for (const u of await DriveToken.listDriveUsers(env.DATA)) {
          const r = await serverPass(env, u.prefix).catch((e) => ({ error: String(e.message || e) }))
          if (r.error) console.log('drive pass failed', u.prefix ? 'user' : 'owner', r.error)
        }
      })(),
    )
  },

  // every response leaves with the security headers (secure, below)
  fetch: (request, env, ctx) => route(request, env, ctx).then(secure),
}

// Headers on every response. The app is never shown inside another site's frame (clickjacking), browsers do not
// guess content types, other sites get only the origin as the referrer, and the browser keeps to HTTPS.
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000',
}
// pages: no framing, no <base> or plugin tricks (script and style sources are not limited here: the page uses inline
// scripts and Google's sign-in)
const PAGE_CSP = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
function secure(res) {
  // a response from the assets, a redirect or the container may have immutable headers: copy it
  const out = new Response(res.body, res)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v)
  if ((out.headers.get('content-type') || '').includes('text/html') && !out.headers.has('content-security-policy')) out.headers.set('content-security-policy', PAGE_CSP)
  return out
}

async function route(request, env, ctx) {
  const url = new URL(request.url)
  let path = url.pathname
  const mv = moveConfig(env)
  if (url.host === mv.www) return Response.redirect(mv.origin + url.pathname + url.search, 301)
  const onOld = mv.old.includes(url.host)
  const BASE = '/desq'
  if (path === BASE) return Response.redirect(url.origin + BASE + '/' + url.search, 301)
  if (path.startsWith(BASE + '/')) path = path.slice(BASE.length)

  if (path === '/api/handoff' || path.startsWith('/api/handoff/')) return (await handoffRoute(path, request, env, mv, onOld)) || json({ error: 'not found' }, 404)
  // the old address: its pages go to the same path on the new one; the app page first hands over a notebook kept
  // in this browser (once; then the cookie sends the browser straight on)
  if (onOld && mv.live && (request.method === 'GET' || request.method === 'HEAD')) {
    const appPage = path === '' || path === '/' || path === '/index.html'
    const page = appPage || path === '/privacy.html' || /^\/lobbies\/?$/.test(path) || /^\/lobby\/[a-z0-9-]+\/?$/.test(path) || /^\/packs\/[a-z0-9-]+(\.html)?$/.test(path)
    if (page) {
      const to = mv.origin + url.pathname + url.search
      const handedOver = /(?:^|;\s*)desq_moved=1(?:;|$)/.test(request.headers.get('cookie') || '')
      if (!appPage || handedOver || !env.ASSETS) return Response.redirect(to, 301)
      const u = new URL(request.url)
      u.pathname = '/moved.html'
      let res = await env.ASSETS.fetch(new Request(u, request))
      const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
      if (loc) res = await env.ASSETS.fetch(new Request(new URL(loc, u), request))
      const html = (await res.text()).replaceAll('__DESQ_NEW_ORIGIN__', mv.origin)
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
    }
  }

  // public page (Google needs it for the Drive sign-in screen)
  if (path === '/privacy.html' && env.ASSETS) {
    const u = new URL(request.url)
    u.pathname = '/privacy.html'
    return env.ASSETS.fetch(new Request(u, request))
  }

  // lobbies: the public catalog (/lobbies) and one lobby (/lobby/<id>) are static pages that read lobby-data/;
  // the old pack pages lead to their lobby
  const base = url.pathname.startsWith(BASE + '/') ? BASE : ''
  if (/^\/lobby\/[a-z0-9-]+\/$/.test(path)) return Response.redirect(url.origin + base + path.slice(0, -1) + url.search, 301)
  const pack = path.match(/^\/packs\/([a-z0-9-]+)(\.html)?$/)
  if (pack) return Response.redirect(`${url.origin}${base}/lobby/${pack[1]}`, 301)
  const lobbyPage = path === '/lobbies' || path === '/lobbies/' ? '/lobbies.html' : /^\/lobby\/[a-z0-9-]+$/.test(path) ? '/lobby.html' : null
  if (lobbyPage && env.ASSETS && request.method === 'GET') {
    // the assets may answer "x.html" with a redirect to "x" (html_handling); follow it inside, not in the browser
    const u = new URL(request.url)
    u.pathname = lobbyPage
    let res = await env.ASSETS.fetch(new Request(u, request))
    const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (to) res = await env.ASSETS.fetch(new Request(new URL(to, u), request))
    return res
  }

  // fallback sign-in with Cloudflare Access: the Access application covers only this path, so opening it
  // asks for the Access login and sets the CF_Authorization cookie for the whole site; then back to the app
  if (path === '/access' || path === '/access/') return Response.redirect(url.origin + '/', 302)

  // container-only routes are never reachable from outside (they would skip the guest limits)
  if (path.startsWith('/internal/')) return new Response('Not found', { status: 404 })
  // the page, styles, editor bundle, privacy page and formula images load without signing in;
  // the stored notebook (/api/*, pasted images) needs an identity
  const needsIdentity = path.startsWith('/api/') || path.startsWith('/images/')
  if (!needsIdentity && env.ASSETS && request.method === 'GET') {
    const u = new URL(request.url)
    u.pathname = path === '' ? '/' : path
    const res = await env.ASSETS.fetch(new Request(u, request))
    if (res.status !== 404) return res
  }

  if (!needsIdentity) {
    // formula images (MathJax) come from the container; nothing else of it is reachable
    if (path !== '/math.svg') return new Response('Not found', { status: 404 })
    // the same LaTeX always gives the same image: keep it in the edge cache (printing a set needs many at once)
    const cache = request.method === 'GET' ? globalThis.caches?.default : null
    const hit = cache ? await cache.match(request).catch(() => null) : null
    if (hit) return hit
    // the container restarts after each deploy and can be slow to wake: wait a few seconds at most, then answer
    // with the formula's own text so the page never shows a broken image (not cached, so the real one follows)
    let res = null
    try {
      res = await Promise.race([compute(env).fetch(request), new Promise((resolve) => setTimeout(() => resolve(null), 6000))])
    } catch {
      res = null
    }
    if (res && res.ok) {
      if (cache && ctx?.waitUntil) ctx.waitUntil(cache.put(request, res.clone()).catch(() => {}))
      return res
    }
    return latexFallbackSvg(url.searchParams.get('latex') || '')
  }

  if (path.startsWith('/api/public/')) {
    try {
      return (await handlePublic(path, request, env)) || json({ error: 'not found' }, 404)
    } catch (e) {
      return json({ error: String(e.message || e) }, 500)
    }
  }

  const https = url.protocol === 'https:'
  // signing out ends the Worker session even when nothing else identifies the browser any more
  if (path === '/api/session/end' && request.method === 'POST') {
    await Session.end(env.DATA, Session.readCookie(request)).catch(() => {})
    return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json', 'set-cookie': Session.cookieHeader(null, { secure: https }) } })
  }
  const who = await identify(request, env, ctx)
  const common = {
    googleClientId: env.GOOGLE_CLIENT_ID || null,
    hasApiKey: Boolean(env.ANTHROPIC_API_KEY || env.DEV_COMPUTE_URL), // under wrangler dev the local grader has its own
    model: env.CLAUDE_MODEL || 'claude-sonnet-5-5',
    freeGradesPerDay: Number(env.FREE_GRADES_PER_DAY || 6),
    canLean: leanAvailable(env),
  }
  if (path === '/api/config' && !who) return json({ ...common, user: null, canTranslate: false })
  if (!who) return json({ error: 'Sign in first.' }, 401)
  const email = who.email
  const prefix = await prefixFor(email, env)
  const isOwner = prefix === ''
  // the rest of the code sees only this user's part of the bucket
  const scopedEnv = { ...env, DATA: scoped(env.DATA, prefix), isOwner, userPrefix: prefix, ROOT_DATA: env.DATA }

  // a fresh Google sign-in becomes a Worker session (60 days, renewed on use), so the hourly ID token no longer matters
  if (path === '/api/session' && request.method === 'POST') {
    if (who.via === 'session') return new Response(JSON.stringify({ ok: true, via: 'session' }), { headers: { 'content-type': 'application/json', 'set-cookie': Session.cookieHeader(who.sid, { secure: https }) } })
    if (who.via !== 'google') return json({ ok: false, error: 'A Google sign-in is needed for a session.' }, 400)
    const { id, expires } = await Session.create(env.DATA, email)
    return new Response(JSON.stringify({ ok: true, via: 'session', expires: new Date(expires).toISOString() }), { headers: { 'content-type': 'application/json', 'set-cookie': Session.cookieHeader(id, { secure: https }) } })
  }

  if (path === '/api/config') {
    const res = json({
      ...common,
      user: email,
      isOwner,
      canTranslate: isOwner && Boolean(env.ANTHROPIC_API_KEY),
      canGroupTopics: Boolean(env.ANTHROPIC_API_KEY || env.DEV_ANTHROPIC_URL),
      signedInWith: who.via,
      // Drive sync with no tab open: set up on this server, and connected for this user
      driveOffline: DriveToken.offlineReady(env),
      driveConnected: DriveToken.offlineReady(env) && (await DriveToken.hasStoredToken(scopedEnv)),
      logoutUrl: who.via === 'access' && env.ACCESS_TEAM_DOMAIN ? '/cdn-cgi/access/logout' : null,
    })
    // each app load moves the cookie's end 60 days on, as the record's
    if (who.via === 'session') res.headers.set('set-cookie', Session.cookieHeader(who.sid, { secure: https }))
    return res
  }

  try {
    const res = await handleData(path, request, scopedEnv)
    if (res) return res
  } catch (e) {
    return json({ error: String(e.message || e) }, 500)
  }
  return json({ error: 'not found' }, 404)
}
