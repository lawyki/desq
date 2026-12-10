// Moving a notebook kept in this browser from the old address (desq.lwyki.com) to the new one (desqlab.com).
// IndexedDB and localStorage belong to one address, so the old address packs them up (moved.html), hands the
// bundle to the Worker under a one-time token, and the new address unpacks it (handoff.html). Nothing is dropped:
// the old address keeps its copy, the Worker keeps the bundle (moved aside once it has been taken), and when the
// same record already exists here the newer one stays and the other becomes a version in its history.

import { fieldsOf, fieldsHash, versionKey } from './versions.js'

export const DB = 'desq'
export const DB_VERSION = 3
export const STORES = ['tasks', 'trash', 'moved', 'sets', 'setTrash', 'movedSets']
export const HISTORY = 'history'
export const PREFS = ['desq-theme', 'desq-space', 'desq-lang', 'desq-collapsed', 'desq-formula-open', 'desq-drive-path', 'desq-was-signed-in']
export const UNSAVED = 'desq-unsaved:'

// the same database the app opens (app.js idb.open), created the same way when it is not there yet
export function openDb(factory = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    const r = factory.open(DB, DB_VERSION)
    r.onupgradeneeded = () => {
      for (const n of STORES) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath: 'id' })
      if (!r.result.objectStoreNames.contains(HISTORY)) r.result.createObjectStore(HISTORY, { keyPath: ['taskId', 'key'] })
    }
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
    r.onblocked = () => reject(new Error('Desq is open in another tab: close it and try again.'))
  })
}

const all = (db, name) =>
  new Promise((resolve, reject) => {
    const req = db.transaction(name, 'readonly').objectStore(name).getAll()
    req.onsuccess = () => resolve(req.result || [])
    req.onerror = () => reject(req.error)
  })

// whether this browser has a Desq database at all (without creating one where the browser can tell)
export async function hasDb(factory = globalThis.indexedDB) {
  if (typeof factory.databases !== 'function') return true
  try {
    return (await factory.databases()).some((d) => d.name === DB)
  } catch {
    return true
  }
}

// everything of the notebook in this browser
export async function pack(db, storage = globalThis.localStorage) {
  const stores = {}
  for (const n of [...STORES, HISTORY]) stores[n] = db && db.objectStoreNames.contains(n) ? await all(db, n) : []
  const prefs = {}
  const unsaved = {}
  try {
    for (const k of PREFS) {
      const v = storage.getItem(k)
      if (v != null) prefs[k] = v
    }
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i)
      if (k && k.startsWith(UNSAVED)) unsaved[k] = storage.getItem(k)
    }
  } catch {}
  return { v: 1, stores, prefs, unsaved }
}

// worth moving: any task, set, trash, version or save not sent yet (preferences alone are not)
export const hasContent = (b) => Object.values(b?.stores || {}).some((rows) => rows.length) || Object.keys(b?.unsaved || {}).length > 0

const when = (r) => r?.updatedAt || r?.deletedAt || r?.movedAt || r?.createdAt || ''
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// A bundle comes over the network under a token anyone could have made, so its records are not trusted: an id is a
// plain id, and the fields the app shows as numbers or codes are numbers and known codes. (The HTML of statements and
// answers is cleaned where it is shown, sanitize.js.) Returns the tidied record, or null for one to leave out.
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/
const isId = (v) => typeof v === 'string' && ID.test(v)
const num = (v, max = 1000) => Math.max(0, Math.min(max, Number(v) || 0))
const STATUSES = ['ok', 'warn', 'error', 'info', 'unknown', 'help']
function tidyCheck(c) {
  if (!c || typeof c !== 'object' || !Array.isArray(c.results)) return null
  return { ...c, results: c.results.filter((r) => r && typeof r === 'object').map((r) => ({ ...r, status: STATUSES.includes(r.status) ? r.status : 'unknown', latex: String(r.latex ?? ''), message: String(r.message ?? ''), parsed: String(r.parsed ?? '') })) }
}
function tidyGrade(g) {
  if (!g || typeof g !== 'object' || !g.result || typeof g.result !== 'object') return null
  const r = g.result
  return {
    ...g,
    id: isId(g.id) ? g.id : undefined,
    result: {
      ...r,
      points: num(r.points),
      max_points: num(r.max_points),
      ...(r.quality != null ? { quality: num(r.quality, 100) } : {}),
      criteria: (Array.isArray(r.criteria) ? r.criteria : []).filter((c) => c && typeof c === 'object').map((c) => ({ ...c, awarded: num(c.awarded), possible: num(c.possible) })),
      issues: (Array.isArray(r.issues) ? r.issues : []).filter((i) => i && typeof i === 'object').map((i) => ({ ...i, severity: i.severity === 'major' ? 'major' : 'minor', type: String(i.type || 'other').replace(/[^a-z_]/gi, '').slice(0, 30) || 'other' })),
      ...(Array.isArray(r.parts) ? { parts: r.parts.filter((x) => x && typeof x === 'object').map((x) => ({ ...x, points: num(x.points), max_points: num(x.max_points) })) } : {}),
    },
  }
}
export function tidyRecord(rec) {
  if (!rec || typeof rec !== 'object' || !isId(rec.id)) return null
  const r = { ...rec }
  for (const k of ['setId', 'copyOf']) if (k in r && !isId(r[k])) delete r[k]
  if ('maxPoints' in r) r.maxPoints = num(r.maxPoints, 60) || 12
  if ('timeLimitMin' in r && r.timeLimitMin != null) r.timeLimitMin = num(r.timeLimitMin, 1440) || null
  if ('taskIds' in r) r.taskIds = (Array.isArray(r.taskIds) ? r.taskIds : []).filter(isId)
  if ('parts' in r) r.parts = (Array.isArray(r.parts) ? r.parts : []).filter((p) => p && typeof p === 'object' && isId(p.id)).map((p) => ({ ...p, maxPoints: num(p.maxPoints, 60), lastCheck: tidyCheck(p.lastCheck) }))
  if ('lastCheck' in r) r.lastCheck = tidyCheck(r.lastCheck)
  if ('gradings' in r) r.gradings = (Array.isArray(r.gradings) ? r.gradings : []).map(tidyGrade).filter(Boolean)
  if (r.officialGrade != null) {
    const og = r.officialGrade
    if (og && typeof og === 'object') r.officialGrade = { ...og, points: num(og.points), max_points: num(og.max_points), gradingId: isId(og.gradingId) ? og.gradingId : undefined }
    else delete r.officialGrade
  }
  return r
}

// What to write for one id-keyed store. existing: the records here (by id). Returns the records to put and the
// tasks whose other copy goes into the history ({ task, via: 'import' }).
export function planStore(name, existing, incoming) {
  const put = []
  const versions = []
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    const rec = tidyRecord(raw)
    if (!rec) continue
    const here = existing.get(rec.id)
    if (!here) {
      put.push(rec)
      continue
    }
    if (same(here, rec)) continue
    const newer = when(rec) > when(here)
    if (newer) put.push(rec)
    // the copy that does not stay in place is kept: tasks as a version; other records stay in the Worker's bundle
    if (name === 'tasks') versions.push(newer ? here : rec)
  }
  return { put, versions }
}

// a task copy as a version record of app.js's history store (versions.js format)
export async function versionOf(task, nowMs = Date.now()) {
  const fields = fieldsOf(task)
  const at = new Date(Math.min(Date.parse(when(task)) || nowMs, nowMs)).toISOString()
  return { taskId: task.id, key: versionKey(at), at, savedAt: new Date(nowMs).toISOString(), via: 'import', hash: await fieldsHash(fields), fields, title: task.title || '' }
}

// Unpack a bundle into this browser. Returns counts for the message.
export async function unpack(db, bundle, storage = globalThis.localStorage) {
  const counts = { tasks: 0, sets: 0, other: 0, versions: 0, unsaved: 0 }
  for (const name of STORES) {
    const existing = new Map((await all(db, name)).map((r) => [r.id, r]))
    const { put, versions } = planStore(name, existing, bundle.stores?.[name])
    const hist = await Promise.all(versions.map((t) => versionOf(t)))
    await new Promise((resolve, reject) => {
      const tx = db.transaction([name, HISTORY], 'readwrite')
      for (const r of put) tx.objectStore(name).put(r)
      for (const h of hist) tx.objectStore(HISTORY).put(h)
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    if (name === 'tasks') counts.tasks += put.length
    else if (name === 'sets') counts.sets += put.length
    else counts.other += put.length
    counts.versions += hist.length
  }
  // versions already here stay; new ones come in
  const have = new Set((await all(db, HISTORY)).map((h) => `${h.taskId}\u0000${h.key}`))
  const hist = (Array.isArray(bundle.stores?.[HISTORY]) ? bundle.stores[HISTORY] : []).filter((h) => h && isId(h.taskId) && isId(h.key) && !have.has(`${h.taskId}\u0000${h.key}`))
  if (hist.length) {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(HISTORY, 'readwrite')
      for (const h of hist) tx.objectStore(HISTORY).put(h)
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    counts.versions += hist.length
  }
  try {
    // preferences only where this address has none yet; saves not sent yet come along (the app sends them once
    // the same notebook is open here: signed out, or signed in to the same account)
    for (const [k, v] of Object.entries(bundle.prefs || {})) if (PREFS.includes(k) && typeof v === 'string' && v.length < 5000 && storage.getItem(k) == null) storage.setItem(k, v)
    for (const [k, v] of Object.entries(bundle.unsaved || {})) {
      if (!k.startsWith(UNSAVED) || typeof v !== 'string') continue
      const key = storage.getItem(k) == null ? k : `${k}-moved`
      storage.setItem(key, v)
      counts.unsaved++
    }
  } catch {}
  return counts
}
