// Desq front end. Vanilla JS around the official YTL rich-text-editor bundle.
import * as Sets from './sets.js'
import { createPalette, modKey } from './palette.js'
import * as Versions from './versions.js'
import * as Search from './search.js'
import * as Progress from './progress.js'
import * as Formulas from './formulas.js'
import * as Print from './print.js'
import * as Lean from './lean.js'
import * as Lobbies from './lobbies.js'
import { mini } from './public-md.js'
import { ic, areaOf, glyphOf, AREA_GLYPH } from './icons.js'
import { sanitizeHtml } from './sanitize.js'

const $ = (sel) => document.querySelector(sel)

const state = {
  tasks: [],
  current: null,
  filter: 'All',
  query: '',
  dirty: false,
  saveTimer: null,
  promptHtml: '',
  promptHtmlFi: '',
  answerHtml: '',
  answerText: '',
  config: null,
  space: 'math',
  lang: 'en', // task statement shown in English or Finnish (EN | FI toggle)
  saved: { en: '', fi: '' }, // statements as last saved, to notice which one changed
  editedSide: 'en', // the statement edited last
  pendingFrom: null, // 'en' or 'fi': that statement changed and the other one should follow
  translateTimer: null,
  translating: null, // id of the task being translated
  signedIn: false,
  sets: [], // task sets (public/sets.js), in the order made
  setView: null, // id of the set shown in the set view
  collapsed: new Set(), // sets folded up in the sidebar
  course: '', // sidebar filter: only the sets of this course
  selected: new Set(), // tasks picked in the sidebar (Ctrl/Shift+click)
  lastPicked: null,
  scroll: {}, // scroll position per task, kept while moving between tasks
  parts: null, // the open task's parts a), b), ... (working copy), or null for a one-part task
  partSaved: {}, // each part's statements as last saved, to notice which one changed
}

// ---------------------------------------------------------------- api
// '' at http://localhost:5180/, '/desq' at https://example.com/desq/
const BASE = new URL('.', location.href).pathname.replace(/\/$/, '')

async function api(method, url, body, retried = false) {
  const headers = body ? { 'Content-Type': 'application/json' } : {}
  const token = auth.token()
  if (token) headers.Authorization = 'Bearer ' + token
  const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined })
  if (res.status === 401 && url !== '/api/config') {
    // the Google sign-in ran out: get a fresh one quietly and try once more, else show the sign-in screen
    if (!retried && (await auth.refresh())) return api(method, url, body, true)
    showSignIn('Your Google sign-in ran out. Sign in again to keep saving to your account.')
    throw new Error('Signed out: sign in again.')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, code: data.code })
  return data
}

// ---------------------------------------------------------------- Google sign-in (cloud version)
// "Sign in with Google" (Google Identity Services). The ID token goes to the Worker as
// "Authorization: Bearer", and the Worker answers with its own session (an HttpOnly cookie, 60 days, renewed on
// use; cloud/session.mjs), so the browser stays signed in after Google's one-hour ID token runs out. Without a
// session (an older Worker), a fresh ID token is fetched quietly (auto_select / One Tap) before the hour is up.
const TOKEN_KEY = 'desq-gid'
const auth = {
  refreshTimer: null,
  waiting: [],
  initialized: false,
  session: false, // the Worker session cookie is set: no hourly refresh needed
  token() {
    try {
      const t = localStorage.getItem(TOKEN_KEY)
      return t && auth.expiry(t) > Date.now() + 30_000 ? t : null
    } catch {
      return null
    }
  },
  // what the ID token says (its payload is UTF-8: names with ä or ö must survive)
  claims(t) {
    try {
      const bytes = Uint8Array.from(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
      return JSON.parse(new TextDecoder().decode(bytes)) || {}
    } catch {
      return {}
    }
  },
  expiry: (t) => (Number(auth.claims(t).exp) || 0) * 1000,
  email: (t) => String(auth.claims(t).email || '').toLowerCase(),
  store(t) {
    try {
      if (t) {
        localStorage.setItem(TOKEN_KEY, t)
        localStorage.setItem('desq-was-signed-in', '1')
        // the first name for "Welcome back" outlives the one-hour token (this browser only; Sign out forgets it)
        const name = String(auth.claims(t).given_name || '')
        if (name) localStorage.setItem('desq-name', name)
      } else localStorage.removeItem(TOKEN_KEY)
    } catch {}
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = t
      ? `desq_gid=${t}; Path=/; Max-Age=${Math.max(60, Math.floor((auth.expiry(t) - Date.now()) / 1000))}; SameSite=Lax${secure}`
      : `desq_gid=; Path=/; Max-Age=0; SameSite=Lax${secure}`
    clearTimeout(auth.refreshTimer)
    if (t && !auth.session) auth.refreshTimer = setTimeout(() => auth.session || auth.refresh(), Math.max(60_000, auth.expiry(t) - Date.now() - 5 * 60_000))
  },
  // trades a valid Google ID token for the Worker's session cookie; true when the browser has one
  async startSession(t = auth.token()) {
    if (!t) return false
    try {
      const res = await fetch(BASE + '/api/session', { method: 'POST', headers: { Authorization: 'Bearer ' + t } })
      const data = await res.json().catch(() => ({}))
      auth.session = res.ok && data.ok === true
    } catch {
      auth.session = false
    }
    if (auth.session) {
      clearTimeout(auth.refreshTimer)
      auth.forgetToken()
    }
    return auth.session
  },
  // With a session (an HttpOnly cookie that scripts cannot read) the Google ID token has done its job: it is not
  // kept where a script could read it, in localStorage or in the desq_gid cookie.
  forgetToken() {
    try {
      localStorage.removeItem(TOKEN_KEY)
    } catch {}
    document.cookie = `desq_gid=; Path=/; Max-Age=0; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`
  },
  async init() {
    if (auth.initialized || !state.config?.googleClientId) return
    await loadGsi()
    google.accounts.id.initialize({
      client_id: state.config.googleClientId,
      auto_select: true,
      use_fedcm_for_prompt: true,
      itp_support: true,
      cancel_on_tap_outside: false,
      callback: (r) => auth.onCredential(r.credential),
    })
    auth.initialized = true
  },
  async onCredential(t) {
    const before = state.config?.user
    auth.store(t)
    await auth.startSession(t)
    auth.waiting.splice(0).forEach((resolve) => resolve(t))
    // first sign-in, or another account: start again with that notebook
    if (!before || before !== auth.email(t)) {
      if (state.dirty) flushSave().finally(() => location.reload())
      else location.reload()
    }
  },
  // a new ID token without a click if Google can give one (auto_select / One Tap); null if not
  async refresh() {
    if (!state.config?.googleClientId) return null
    await auth.init()
    return new Promise((resolve) => {
      auth.waiting.push(resolve)
      const done = (v) => {
        const i = auth.waiting.indexOf(resolve)
        if (i >= 0) {
          auth.waiting.splice(i, 1)
          resolve(v)
        }
      }
      setTimeout(() => done(null), 15_000)
      try {
        google.accounts.id.prompt()
      } catch {
        done(null)
      }
    })
  },
  async signOut() {
    await fetch(BASE + '/api/session/end', { method: 'POST' }).catch(() => {})
    auth.session = false
    auth.store(null)
    try {
      localStorage.removeItem('desq-was-signed-in')
      localStorage.removeItem('desq-name')
    } catch {}
    try {
      google.accounts.id.disableAutoSelect()
    } catch {}
    if (state.config?.logoutUrl) location.href = BASE + state.config.logoutUrl
    else location.reload()
  },
}

// the Terms of use: no link until the owner publishes the final text (docs/terms-draft.md is only an outline)
const TERMS_URL = ''
// the free gradings left today, for a visitor (the server counts them)
const quotaLine = (left) => `${left} of ${state.config?.freeGradesPerDay ?? left} free ${left === 1 ? 'grading' : 'gradings'} left today · step checks are unlimited`
// signed out on the cloud version: the notebook works in this browser; the note in the sidebar and the header's
// "Sign in" open the dialog with Google's own button (the first sign-in creates the account)
async function showSignIn(message) {
  $('#signin-box').classList.remove('hidden')
  if (message) {
    $('#signin-text').textContent = message
    openSignIn(message)
  }
}
const signinUi = { back: null }
async function openSignIn(message) {
  const dlg = $('#signin-dialog')
  $('#signin-why').textContent = message || 'One Google account is your notebook. The first sign-in creates it; there is no separate sign-up.'
  $('#signin-terms').classList.toggle('hidden', !TERMS_URL)
  if (dlg.classList.contains('hidden')) signinUi.back = document.activeElement
  dlg.classList.remove('hidden')
  $('#signin-close').focus()
  const host = $('#signin-button')
  if (!state.config?.googleClientId) {
    host.innerHTML = '<p class="muted small">Signing in with Google is part of the cloud version at desqlab.com. This copy keeps its notebook on this computer.</p>'
    return
  }
  try {
    await auth.init()
    host.innerHTML = ''
    google.accounts.id.renderButton(host, { theme: document.documentElement.dataset.theme === 'dark' ? 'filled_black' : 'outline', size: 'large', text: 'continue_with', shape: 'pill', locale: 'en', width: Math.min(320, host.clientWidth || 320) })
  } catch (e) {
    host.textContent = 'Could not load Google sign-in: ' + e.message
  }
}
function closeSignIn() {
  if ($('#signin-dialog').classList.contains('hidden')) return
  $('#signin-dialog').classList.add('hidden')
  signinUi.back?.focus?.()
  signinUi.back = null
}

// ---------------------------------------------------------------- helpers
const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

const mathImg = (latex) => `<img class="m" alt="${esc(latex)}" src="${BASE}/math.svg?latex=${encodeURIComponent(latex)}">`

// text with $latex$ segments -> HTML with rendered formulas
function richText(s) {
  const parts = String(s ?? '').split(/(\$[^$]+\$)/g)
  return parts
    .map((p) => (p.startsWith('$') && p.endsWith('$') && p.length > 2 ? mathImg(p.slice(1, -1)) : esc(p)))
    .join('')
}

function fmtDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) +
    ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

function scoreClass(points, max) {
  if (points == null) return ''
  const r = points / (max || 12)
  return r >= 0.75 ? 'good' : r >= 0.45 ? 'mid' : 'low'
}

// Answer HTML -> ordered items: text, math (latex from alt), image, br
function extractItems(html) {
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html')
  const items = []
  const walk = (node) => {
    for (const ch of node.childNodes) {
      if (ch.nodeType === Node.TEXT_NODE) {
        const t = ch.textContent.replace(/ /g, ' ')
        if (t.trim()) items.push({ kind: 'text', value: t })
      } else if (ch.nodeName === 'IMG') {
        const src = ch.getAttribute('src') || ''
        if (src.includes('math.svg')) items.push({ kind: 'math', value: ch.getAttribute('alt') || '' })
        else items.push({ kind: 'image', value: src })
      } else if (ch.nodeName === 'BR') {
        items.push({ kind: 'br' })
      } else if (ch.nodeType === Node.ELEMENT_NODE) {
        const block = /^(DIV|P|LI)$/.test(ch.nodeName)
        if (block && items.length && items.at(-1).kind !== 'br') items.push({ kind: 'br' })
        walk(ch)
        if (block) items.push({ kind: 'br' })
      }
    }
  }
  walk(doc.body.firstChild)
  return items
}

// ---------------------------------------------------------------- where the tasks live
// Signed in (and the local server): on the server. Signed out on the cloud version: in this browser
// (IndexedDB); step checks and a few free gradings a day still go through the server, which keeps nothing.
const remoteStore = {
  kind: 'server',
  list: () => api('GET', '/api/tasks'),
  get: (id) => api('GET', `/api/tasks/${id}`),
  create: (body) => api('POST', '/api/tasks', body),
  update: (id, body) => api('PUT', `/api/tasks/${id}`, body),
  remove: (id) => api('DELETE', `/api/tasks/${id}`),
  check: (id, items, partId) => api('POST', `/api/tasks/${id}/check`, { items, partId }),
  // extra: { parts: [{ id, items, promptItems }], lang }
  grade: (id, items, promptItems, extra = {}) => api('POST', `/api/tasks/${id}/grade`, { items, promptItems, ...extra }),
  translate: (id, from, partId) => api('POST', `/api/tasks/${id}/translate`, { from, partId }),
  // Lean (part C): body { action: statement | approve | run, partId, ... } -> { lean }
  lean: (id, body) => api('POST', `/api/tasks/${id}/lean`, body),
  leanStatus: () => api('GET', '/api/lean/status'),
  listSets: () => api('GET', '/api/sets'),
  createSet: (body) => api('POST', '/api/sets', body),
  updateSet: (id, body) => api('PUT', `/api/sets/${id}`, body),
  removeSet: (id) => api('DELETE', `/api/sets/${id}`),
  setTasks: (id, ops) => api('POST', `/api/sets/${id}/tasks`, ops),
  listVersions: (id) => api('GET', `/api/tasks/${id}/versions`),
  getVersion: (id, key) => api('GET', `/api/tasks/${id}/versions/${key}`),
  restoreVersion: (id, key) => api('POST', `/api/tasks/${id}/versions/${key}/restore`),
  listTrash: () => api('GET', '/api/trash'),
  restoreTask: (id) => api('POST', `/api/trash/tasks/${id}/restore`),
  restoreSet: (id) => api('POST', `/api/trash/sets/${id}/restore`),
  searchIndex: () => api('GET', '/api/search-index'),
  progressData: () => api('GET', '/api/progress-data'),
  progressTopics: (lang) => api('POST', '/api/progress/topics', { lang }),
  async pasteImage(file) {
    const headers = { 'Content-Type': file.type }
    if (auth.token()) headers.Authorization = 'Bearer ' + auth.token()
    const res = await fetch(BASE + '/api/images', { method: 'POST', headers, body: file })
    return BASE + (await res.json()).src
  },
}

const idb = {
  db: null,
  open() {
    return (idb.db ||= new Promise((resolve, reject) => {
      const r = indexedDB.open('desq', 3)
      r.onupgradeneeded = () => {
        for (const n of ['tasks', 'trash', 'moved', 'sets', 'setTrash', 'movedSets']) {
          if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath: 'id' })
        }
        // version history (versions.js): one record per version, keyed [taskId, key]
        if (!r.result.objectStoreNames.contains('history')) r.result.createObjectStore('history', { keyPath: ['taskId', 'key'] })
      }
      r.onsuccess = () => {
        r.result.onversionchange = () => r.result.close() // a newer Desq in another tab upgrades the database
        resolve(r.result)
      }
      r.onerror = () => reject(r.error)
    }))
  },
  async run(name, mode, fn) {
    const db = await idb.open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, mode)
      const req = fn(tx.objectStore(name))
      tx.oncomplete = () => resolve(req instanceof IDBRequest ? req.result : undefined)
      tx.onerror = () => reject(tx.error)
    })
  },
  all: (name) => idb.run(name, 'readonly', (os) => os.getAll()),
  get: (name, id) => idb.run(name, 'readonly', (os) => os.get(id)),
  put: (name, v) => idb.run(name, 'readwrite', (os) => os.put(v)),
  del: (name, id) => idb.run(name, 'readwrite', (os) => os.delete(id)),
  range: (name, lo, hi) => idb.run(name, 'readonly', (os) => os.getAll(IDBKeyRange.bound(lo, hi))),
}

// the versions of a task in this browser, oldest first
const localVersions = async (id) => (await idb.range('history', [id, ''], [id, '\uffff'])).sort((a, b) => a.key.localeCompare(b.key))
async function recordLocalVersion(task, prev, via) {
  try {
    const stored = await localVersions(task.id)
    const { writes } = await Versions.planSave({ latest: stored.at(-1) || null, prev, task, via })
    for (const w of writes) await idb.put('history', { taskId: task.id, ...w })
    if (writes.length) {
      const keys = new Set([...stored.map((v) => v.key), ...writes.map((w) => w.key)])
      for (const k of Versions.pruneKeys(keys)) await idb.del('history', [task.id, k])
    }
  } catch (e) {
    console.error('version history', e)
  }
}

function taskSummary(t) {
  const last = (t.gradings || []).at(-1)
  const steps = t.lastCheck?.results || []
  return {
    id: t.id, title: t.title, subject: t.subject, source: t.source, maxPoints: t.maxPoints,
    updatedAt: t.updatedAt, createdAt: t.createdAt,
    lastScore: t.officialGrade ? t.officialGrade.points : last ? last.result.points : null,
    gradedAt: last ? last.at : null,
    stepErrors: steps.filter((r) => r.status === 'error').length,
    stepWarnings: steps.filter((r) => r.status === 'warn').length,
    setId: t.setId || undefined,
    copyOf: t.copyOf || undefined,
    ...Sets.taskStatus(t),
  }
}

const EDITABLE = ['title', 'subject', 'source', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'guidelines', 'answerHtml', 'answerText', 'parts', 'packRef']
const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('')

const browserStore = {
  kind: 'browser',
  async list() {
    return (await idb.all('tasks')).map(taskSummary).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  },
  async get(id) {
    const t = await idb.get('tasks', id)
    if (!t) throw new Error('Not found')
    return t
  },
  async create(body) {
    const now = new Date().toISOString()
    const t = {
      id: now.slice(0, 10) + '-' + randomHex(3), title: body.title || 'Untitled task',
      subject: body.subject || 'Mathematics (long)', source: body.source || '', maxPoints: body.maxPoints ?? 12,
      promptHtml: body.promptHtml || '', promptHtmlFi: body.promptHtmlFi || '', guidelines: body.guidelines || '',
      answerHtml: '', answerText: '', createdAt: now, updatedAt: now, lastCheck: null, gradings: [],
    }
    if (body.parts) Sets.applyTaskEdit(t, { parts: body.parts }, ['parts'])
    Sets.creationFields(t, body)
    await idb.put('tasks', t)
    if (body.setId && (await idb.get('sets', body.setId))) {
      await browserStore.setTasks(body.setId, { add: [t.id], index: body.index })
      t.setId = body.setId
    }
    return t
  },
  async update(id, body, via = 'edit') {
    const t = await browserStore.get(id)
    const prev = structuredClone(t)
    Sets.applyTaskEdit(t, body, EDITABLE)
    t.updatedAt = new Date().toISOString()
    await idb.put('tasks', t)
    await recordLocalVersion(t, prev, via)
    const refused = 'gradingMode' in body ? Sets.modeChange(t, body.gradingMode) : null
    return { ok: true, updatedAt: t.updatedAt, gradingMode: t.gradingMode || 'drill', leanState: Sets.leanState(t), ...(refused && !refused.ok ? { refused: refused.error } : {}) }
  },
  async remove(id) {
    const t = await browserStore.get(id)
    await idb.put('trash', { ...t, deletedAt: new Date().toISOString() })
    await idb.del('tasks', id)
    const set = t.setId ? await idb.get('sets', t.setId) : null
    if (set) await idb.put('sets', { ...set, taskIds: set.taskIds.filter((x) => x !== id), updatedAt: new Date().toISOString() })
  },
  async listSets() {
    return (await idb.all('sets')).sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
  },
  async createSet(body) {
    let set = Sets.newSet({ ...body, id: undefined })
    await idb.put('sets', set)
    if (Array.isArray(body.taskIds) && body.taskIds.length) set = await browserStore.setTasks(set.id, { add: body.taskIds })
    return set
  },
  async updateSet(id, body) {
    const set = await idb.get('sets', id)
    if (!set) throw new Error('Not found')
    const next = Sets.updateSet(set, body)
    await idb.put('sets', next)
    return next
  },
  async removeSet(id) {
    const set = await idb.get('sets', id)
    if (!set) return
    for (const tid of set.taskIds || []) {
      const t = await idb.get('tasks', tid)
      if (t && t.setId === id) {
        delete t.setId
        await idb.put('tasks', t)
      }
    }
    await idb.put('setTrash', { ...set, deletedAt: new Date().toISOString() })
    await idb.del('sets', id)
  },
  async listVersions(id) {
    return (await localVersions(id)).reverse().map(({ fields, hash, taskId, ...v }) => v)
  },
  async getVersion(id, key) {
    const v = await idb.get('history', [id, key])
    if (!v) throw new Error('Not found')
    return v
  },
  async restoreVersion(id, key) {
    const v = await browserStore.getVersion(id, key)
    const t = await browserStore.get(id)
    const prev = structuredClone(t)
    Sets.applyTaskEdit(t, { ...v.fields, parts: v.fields.parts || [] }, Versions.FIELDS)
    t.updatedAt = new Date().toISOString()
    await idb.put('tasks', t)
    await recordLocalVersion(t, prev, 'restore')
    return t
  },
  searchIndex: async () => (await idb.all('tasks')).map(Search.searchDoc),
  progressData: async () => (await idb.all('tasks')).map(Progress.progressDoc),
  progressTopics: null, // grouping by topic needs Claude: signed-in notebooks only
  async listTrash() {
    const newest = (a, b) => (b.deletedAt || '').localeCompare(a.deletedAt || '')
    const tasks = (await idb.all('trash')).map((t) => ({ id: t.id, title: t.title || 'Untitled', subject: t.subject || '', setId: t.setId, deletedAt: t.deletedAt || t.updatedAt || '' }))
    const sets = (await idb.all('setTrash')).map((x) => ({ id: x.id, title: x.title || 'Untitled', course: x.course || '', subject: x.subject || '', taskCount: (x.taskIds || []).length, deletedAt: x.deletedAt || x.updatedAt || '' }))
    return { tasks: tasks.sort(newest), sets: sets.sort(newest) }
  },
  async restoreTask(id) {
    const t = await idb.get('trash', id)
    if (!t) throw new Error('Not found')
    if (await idb.get('tasks', id)) throw new Error('A task with this id is already in the notebook.')
    const { deletedAt, setId, ...task } = t
    task.updatedAt = new Date().toISOString()
    await idb.put('tasks', task)
    await idb.del('trash', id)
    let set = setId ? await idb.get('sets', setId) : null
    if (set) set = await browserStore.setTasks(set.id, { add: [id] })
    else if (setId) {
      const ts = await idb.get('setTrash', setId)
      if (ts && !(ts.taskIds || []).includes(id)) await idb.put('setTrash', { ...ts, taskIds: [...(ts.taskIds || []), id] })
    }
    return { ok: true, task: { id, title: task.title, setId: set?.id }, set: set ? { id: set.id, title: set.title } : null }
  },
  async restoreSet(id) {
    const x = await idb.get('setTrash', id)
    if (!x) throw new Error('Not found')
    if (await idb.get('sets', id)) throw new Error('A set with this id is already in the notebook.')
    const { deletedAt, ...set } = x
    const ids = set.taskIds || []
    let next = { ...set, taskIds: [], updatedAt: new Date().toISOString() }
    await idb.put('sets', next)
    await idb.del('setTrash', id)
    const back = []
    for (const tid of ids) {
      const t = await idb.get('tasks', tid)
      if (t && !t.setId) back.push(tid)
    }
    if (back.length) next = await browserStore.setTasks(id, { add: back })
    return { ok: true, set: next, tasks: back.length, left: ids.length - back.length }
  },
  // add, remove or reorder; tasks that join leave their old set, and task.setId follows (as on the server)
  async setTasks(id, ops) {
    const set = await idb.get('sets', id)
    if (!set) throw new Error('Not found')
    const now = new Date().toISOString()
    const { set: next, added, removed } = Sets.setTaskOps(set, ops)
    for (const tid of added) {
      const t = await idb.get('tasks', tid)
      if (!t) {
        next.taskIds = next.taskIds.filter((x) => x !== tid)
        continue
      }
      if (t.setId && t.setId !== id) {
        const old = await idb.get('sets', t.setId)
        if (old) await idb.put('sets', { ...old, taskIds: old.taskIds.filter((x) => x !== tid), updatedAt: now })
      }
      t.setId = id
      await idb.put('tasks', t)
    }
    for (const tid of removed) {
      const t = await idb.get('tasks', tid)
      if (t && t.setId === id) {
        delete t.setId
        await idb.put('tasks', t)
      }
    }
    next.updatedAt = now
    await idb.put('sets', next)
    return next
  },
  async check(id, items, partId) {
    const t0 = await browserStore.get(id)
    const set0 = t0.setId ? await idb.get('sets', t0.setId) : null
    if (Sets.checksLocked(t0, set0)) throw new Error('Scored task: step checks open after the official grading.')
    const out = await api('POST', '/api/public/check', { items, mode: checkMode(t0.subject) })
    const t = await browserStore.get(id)
    const check = { at: new Date().toISOString(), items, results: out.results || [] }
    const part = partId ? (t.parts || []).find((p) => p.id === partId) : null
    if (part) part.lastCheck = check
    else t.lastCheck = check
    await idb.put('tasks', t)
    return check
  },
  async grade(id, items, promptItems, extra = {}) {
    const t0 = await browserStore.get(id)
    const set = t0.setId ? await idb.get('sets', t0.setId) : null
    if (Sets.gradingWaits(set)) throw new Error(Sets.GRADING_WAITS)
    const { title, subject, source, maxPoints, guidelines } = t0
    const parts = Sets.gradeParts(t0, extra.parts)
    // a scored task's step checks wait for the official grading: the grader still gets one, made here
    const checkHere = Sets.checksLocked(t0, set)
    if (checkHere) {
      // a step check that fails or times out never stops the grading: the grader then works without it
      const run = async (list) => {
        if (!list.some((i) => i.kind === 'math')) return null
        try {
          return { at: new Date().toISOString(), items: list, results: (await api('POST', '/api/public/check', { items: list, mode: checkMode(t0.subject) })).results || [] }
        } catch {
          return null
        }
      }
      if (parts) for (const p of parts) p.lastCheck = (await run(p.items)) || p.lastCheck
      else t0.lastCheck = (await run(items)) || t0.lastCheck
    }
    const r = await api('POST', '/api/public/grade', {
      task: {
        title, subject, source, maxPoints, guidelines, lastCheck: t0.lastCheck, leanSummary: parts ? '' : Sets.taskLeanSummary(t0, items),
        parts: parts?.map((p) => ({ label: p.label, maxPoints: p.maxPoints, lastCheck: p.lastCheck, leanSummary: p.leanSummary })),
      },
      items, promptItems, lang: extra.lang,
      parts: parts?.map((p) => ({ items: p.items, promptItems: p.promptItems })),
    })
    const t = await browserStore.get(id)
    if (checkHere) {
      t.lastCheck = t0.lastCheck
      for (const p of t.parts || []) p.lastCheck = parts?.find((x) => x.id === p.id)?.lastCheck ?? p.lastCheck
    }
    const entry = Sets.recordGrading(t, { model: r.model, usage: r.usage, result: r.result, lang: extra.lang }, set, r.at, t0)
    await idb.put('tasks', t)
    entry.after = {
      officialGrade: t.officialGrade || null, mode: Sets.effectiveMode(t, set), lastCheck: t.lastCheck || null,
      partChecks: (t.parts || []).map((p) => ({ id: p.id, lastCheck: p.lastCheck || null })),
    }
    if (typeof r.freeLeft === 'number') {
      $('#model-line').textContent = quotaLine(r.freeLeft)
    }
    return entry
  },
  translate: () => Promise.reject(new Error('Translation is only available to the notebook owner.')),
  // Lean without signing in: the server keeps nothing, the task's Lean statement and results stay in this browser
  async lean(id, body) {
    const t0 = await browserStore.get(id)
    const target = (t) => (body.partId ? (t.parts || []).find((p) => p.id === body.partId) : t)
    const x = target(t0)
    if (!x) throw new Error('not found')
    if (body.action === 'run') {
      const set = t0.setId ? await idb.get('sets', t0.setId) : null
      if (Sets.checksLocked(t0, set)) throw new Error('Scored task: Lean opens after the official grading, like the step checks.')
    }
    const r = await api('POST', '/api/public/lean', { ...body, lean: x.lean || null })
    const t = await browserStore.get(id)
    const y = target(t)
    if (!y) throw new Error('not found')
    if (body.action !== 'statement' && y.lean?.statement !== x.lean?.statement) throw new Error('The Lean statement changed meanwhile. Approve it again.')
    if (body.action === 'run' && !y.lean?.approvedAt) throw new Error('The task statement was edited meanwhile: approve the Lean statement again.')
    y.lean = r.lean
    await idb.put('tasks', t)
    if (typeof r.freeLeft === 'number') $('#model-line').textContent = quotaLine(r.freeLeft)
    return { lean: r.lean }
  },
  leanStatus: () => api('POST', '/api/public/lean', { action: 'status' }),
  // pasted images stay inside the task as data: URLs
  pasteImage: (file) =>
    new Promise((resolve, reject) => {
      const fr = new FileReader()
      fr.onload = () => resolve(fr.result)
      fr.onerror = () => reject(fr.error)
      fr.readAsDataURL(file)
    }),
}

let store = remoteStore

// after signing in: tasks written in this browser while signed out can move into the account
async function offerMove() {
  let local = []
  let localSets = []
  try {
    local = await idb.all('tasks')
    localSets = await idb.all('sets')
  } catch {
    return
  }
  if (!local.length) return
  const el = $('#move-box')
  el.classList.remove('hidden')
  el.innerHTML = `${local.length} ${local.length === 1 ? 'task' : 'tasks'} saved in this browser · <a href="#" id="move-tasks">Move to my account</a>`
  $('#move-tasks').onclick = async (e) => {
    e.preventDefault()
    el.textContent = 'Moving…'
    try {
      // source: 'browser' = this notebook's own pages moving in, not an import to show in Today's activity
      await api('POST', '/api/import', { tasks: local, sets: localSets, source: 'browser' })
      for (const t of local) {
        await idb.put('moved', t)
        await idb.del('tasks', t.id)
      }
      for (const s of localSets) {
        await idb.put('movedSets', s)
        await idb.del('sets', s.id)
      }
      el.textContent = `Moved ${local.length} ${local.length === 1 ? 'task' : 'tasks'} to your account.`
      await loadTasks()
    } catch (err) {
      el.textContent = 'Could not move the tasks: ' + err.message
    }
  }
}

// ---------------------------------------------------------------- sidebar
const SUBJECTS = ['All', 'Mathematics (long)', 'Mathematics (short)', 'Physics', 'Chemistry', 'Biology', 'Other']

// two separate spaces with their own colour: physics tasks in one, everything else in mathematics
const SPACES = {
  math: { logo: '∂', defaultSubject: 'Mathematics (long)' },
  physics: { logo: 'ħ', defaultSubject: 'Physics' },
}
const spaceOf = (subject) => (subject === 'Physics' ? 'physics' : 'math')
// physics tasks are step-checked as physics: quantities with units, values put into formulas, rounded results
const checkMode = (subject) => (subject === 'Physics' ? 'physics' : undefined)

function setSpace(space, { keepFilter = false } = {}) {
  if (!SPACES[space]) space = 'math'
  state.space = space
  if (!keepFilter) state.filter = 'All'
  document.body.dataset.space = space
  $('#logo').textContent = SPACES[space].logo
  $('#signin-logo').textContent = SPACES[space].logo
  tintBrowserBar()
  $('#space-now').textContent = `Home. Space: ${space === 'physics' ? 'Physics' : 'Mathematics'}`
  document.querySelectorAll('.spaces button[data-space]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.space === space)))
  try {
    localStorage.setItem('desq-space', space)
  } catch {}
  if (formulasOpen()) renderFormulas()
}

// A formula image that fails to load (the renderer was restarting) quietly tries again until it comes back:
// the same src is fetched in the background with growing pauses, then the image is pointed at it once more.
function healFormulaImages() {
  const waiting = new Map() // src -> images
  const retry = async (src) => {
    for (let wait = 1500; wait < 120000; wait = Math.round(wait * 1.8)) {
      await new Promise((r) => setTimeout(r, wait))
      const ok = await fetch(src, { cache: 'reload' }).then((r) => r.ok, () => false)
      if (!ok) continue
      for (const img of waiting.get(src) || []) {
        if (img.getAttribute('src') !== src) continue
        img.removeAttribute('src')
        img.setAttribute('src', src)
      }
      break
    }
    waiting.delete(src)
  }
  // meanwhile the formula shows as its LaTeX in a quiet chip (style.css img.math-failed), not as a broken image
  document.addEventListener(
    'load',
    (e) => {
      if (e.target instanceof HTMLImageElement && e.target.classList.contains('math-failed')) e.target.classList.remove('math-failed')
    },
    true,
  )
  document.addEventListener(
    'error',
    (e) => {
      const img = e.target
      if (!(img instanceof HTMLImageElement) || !/math\.svg\?/.test(img.getAttribute('src') || '')) return
      img.classList.add('math-failed')
      const src = img.getAttribute('src')
      if (waiting.has(src)) return void waiting.get(src).add(img)
      waiting.set(src, new Set([img]))
      retry(src)
    },
    true,
  )
}

// the start page (the lobbies home): the logo and name lead there
function goHome() {
  closeTask()
  if (isPhone()) setSidebar(false)
  $('#main').scrollTop = 0
}

function initialSpace() {
  try {
    return localStorage.getItem('desq-space') || 'math'
  } catch {
    return 'math'
  }
}

async function loadTasks() {
  const [tasks, sets] = await Promise.all([store.list(), store.listSets().catch(() => [])])
  state.tasks = tasks
  state.sets = sets
  for (const id of [...state.selected]) if (!tasks.some((t) => t.id === id)) state.selected.delete(id)
  renderList()
  renderCourseList()
  if (state.current) {
    renderSetNav()
    renderTaskSetSelect()
    renderModeSelect()
    renderScoreLine()
    renderTaskHead()
    updateCheckButtons()
  }
  if (state.setView) renderSetView()
  if (state.lobbyView) renderLobbyView()
  else if (state.view === 'empty') renderHome()
  else if (state.lobbiesView) renderLobbies()
  else if (state.examsView) renderExams()
  if (drive.sync) renderDrive() // the conflict count comes from the task list
  tickExam() // a running exam's timer (also one started in another tab)
}

// the sidebar with nothing to show: say why, and what to do next
function emptyList(narrowed) {
  const space = SPACE_NAME[state.space]
  if (state.course) {
    return `<li class="empty-state"><strong>No sets in the course ${esc(state.course)} here.</strong><span>Make one with New set, or <button type="button" class="link-btn" data-empty="courses">show all courses</button>.</span></li>`
  }
  if (narrowed) {
    const head = state.query.trim() ? `Nothing matches “${esc(state.query.trim())}” in ${esc(space)}.` : `No ${esc(state.filter)} tasks here.`
    return `<li class="empty-state"><strong>${head}</strong><span>Try another word, or <button type="button" class="link-btn" data-empty="clear">clear the search and filter</button>.</span></li>`
  }
  const drive = !$('#drive-open').classList.contains('hidden')
  if (!state.member) return `<li class="empty-state"><strong>No ${esc(space.toLowerCase())} pages in this browser yet.</strong><span>${state.space === 'physics' ? 'New page opens a blank one. Units and values are checked line by line.' : 'New page opens a blank one; a ready task on Start opens straight in the editor.'}</span></li>`
  return `<li class="empty-state"><strong>No ${esc(space.toLowerCase())} tasks yet.</strong><span>Press New task to write or paste one${drive ? ', or Open from Google Drive to make tasks from a file' : ''}. New set groups tasks into a course session or a mock exam.</span></li>`
}

function renderList() {
  // the list is redrawn as a whole: a row that had the focus gets it back (else the next Tab starts at the top)
  const had = document.activeElement?.closest?.('#task-list li')
  const onCaret = Boolean(had && document.activeElement.classList.contains('caret'))
  const refocus = had && (had.dataset.id ? `li[data-id="${had.dataset.id}"]` : had.dataset.set ? `li[data-set="${had.dataset.set}"]` : had.dataset.lobbyNode ? `li[data-lobby-node="${had.dataset.lobbyNode}"]` : null)
  const inSpace = state.tasks.filter((t) => spaceOf(t.subject) === state.space)
  const present = new Set(inSpace.map((t) => t.subject))
  // subject chips only when the space actually holds more than one subject
  $('#subject-filter').innerHTML =
    present.size > 1
      ? SUBJECTS.filter((s) => s === 'All' || present.has(s))
          .map((s) => `<button type="button" class="chip ${s === state.filter ? 'active' : ''}" data-s="${esc(s)}" aria-pressed="${s === state.filter}">${esc(s)}</button>`)
          .join('')
      : ''
  renderCourseFilter()
  const q = state.query.toLowerCase()
  // the title, or the content once the search index is here (search.js)
  const terms = Search.parseQuery(state.query)
  const inContent = (t) => {
    const d = searchUi.docs?.get(t.id)
    return Boolean(d && terms.length && Search.matchDoc(d, terms))
  }
  const match = (t) => (state.filter === 'All' || t.subject === state.filter) && (!q || `${t.title} ${t.source}`.toLowerCase().includes(q) || inContent(t))
  const all = $('#search-all')
  all.classList.toggle('hidden', !state.query.trim())
  if (state.query.trim()) all.textContent = `Search all content for “${state.query.trim()}”`
  const narrowed = Boolean(q) || state.filter !== 'All'
  const byId = new Map(state.tasks.map((t) => [t.id, t]))
  const setIds = new Set(state.sets.map((s) => s.id))
  // a set shows in its own space, and in any other space that holds some of its tasks
  const groups = state.sets.filter(
    (s) =>
      (!state.course || s.course === state.course) &&
      (spaceOf(s.subject) === state.space || (s.taskIds || []).some((id) => byId.has(id) && spaceOf(byId.get(id).subject) === state.space)),
  )
  // a set's head and its tasks ('' when a search leaves nothing of it); lobby sets fold up by default
  const block = (s, inTree) => {
    const st = setStats(s)
    const shown = st.tasks.filter((t) => spaceOf(t.subject) === state.space && match(t))
    const titleHit = q && `${s.title} ${s.course}`.toLowerCase().includes(q)
    if (narrowed && !shown.length && !titleHit) return ''
    const open = (narrowed && shown.length > 0) || (inTree ? treeOpen('S:' + s.id, here.set === s.id) : !state.collapsed.has(s.id))
    const hide = hideScores(s)
    // the average is over the graded tasks; the set view's total also gives the share of all its points
    const meta = [`${st.graded.length}/${st.tasks.length} done`, !hide && st.avg != null ? `avg ${st.avg}%` : '', inTree ? '' : s.course, s.mode === 'exam' ? 'exam' : ''].filter(Boolean).join(' · ')
    const toggle = inTree ? `data-tree-toggle="S:${s.id}" data-open="${open ? 1 : 0}"` : `data-toggle="${s.id}"`
    let h = `<li class="set-head${s.tier === 'purple' ? ' purple' : ''}${inTree ? ' in-tree' : ''}${state.setView === s.id ? ' active' : ''}" data-set="${s.id}" tabindex="0" title="Open the set">
      <button type="button" class="caret" ${toggle} aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} the tasks of this set">▶</button>
      <span class="s-title"${inTree ? ` title="${esc(s.title)}"` : ''}>${inTree ? ldot(s.level) + esc(treeSetLabel(s)) : esc(s.title)}</span><span class="s-meta">${esc(meta)}</span></li>`
    if (open) h += shown.map((t) => taskRow(t, s, inTree)).join('') || (narrowed ? '' : `<li class="set-empty" data-in-set="${s.id}">No tasks yet: drag tasks here</li>`)
    return h
  }
  // under its topic a level set is named by its level (the topic is the row above); a renamed set keeps its name
  const treeSetLabel = (s) => {
    if (s.title !== Lobbies.setName(topicTitle(s.lobby, s.topic), s.level, s.setNo)) return s.title
    const lv = { 1: 'I · book level', 2: 'II · scored', pink: 'III · beyond', m: 'Mechanical' }[s.level] || Lobbies.levelShort(s.level)
    return (String(s.level) === '2' && catalog?.find((l) => l.id === s.lobby)?.kind === 'purple' ? 'II' : lv) + (s.setNo > 1 ? ` · set ${s.setNo}` : '')
  }
  // Lobby › Topic › level sets, in the catalog's order; the branch of what is open now starts unfolded
  const curSet = state.setView ? state.sets.find((s) => s.id === state.setView) : setOf(state.current ? rowOf(state.current.id) || state.current : null)
  const here = { set: curSet?.id, lobby: curSet?.lobby || state.lobbyView, topic: curSet?.lobby ? curSet.topic : null }
  const inLobby = groups.filter((s) => Lobbies.setKey(s))
  const lobbyIds = [...new Set(inLobby.map((s) => s.lobby))]
  const lobbyRank = (id) => {
    const i = (catalog || []).findIndex((l) => l.id === id)
    return i < 0 ? 1e3 : i
  }
  lobbyIds.sort((a, b) => lobbyRank(a) - lobbyRank(b) || a.localeCompare(b))
  let html = ''
  for (const lid of lobbyIds) {
    const ls = inLobby.filter((s) => s.lobby === lid)
    const cat = catalog?.find((l) => l.id === lid)
    const topicRank = (tid) => {
      const i = cat ? cat.topics.findIndex((t) => t.id === tid) : -1
      return i < 0 ? 1e3 : i
    }
    const tids = [...new Set(ls.map((s) => s.topic))].sort((a, b) => topicRank(a) - topicRank(b) || a.localeCompare(b))
    let inner = ''
    const lOpen = treeOpen('L:' + lid, here.lobby === lid)
    for (const tid of tids) {
      const ts = ls.filter((s) => s.topic === tid).sort(Lobbies.bySetOrder)
      const tOpen = treeOpen(`T:${lid}/${tid}`, here.lobby === lid && here.topic === tid)
      const sets = ts.map((s) => block(s, true)).join('')
      if (narrowed && !sets) continue
      const tp = Lobbies.progressOf(ts.flatMap(tasksOf))
      inner += `<li class="tree-head topic-node${here.lobby === lid && here.topic === tid ? ' here' : ''}" data-lobby-node="${esc(lid)}/${esc(tid)}" tabindex="0" title="Open the topic in its lobby">
        <button type="button" class="caret" data-tree-toggle="T:${esc(lid)}/${esc(tid)}" data-open="${tOpen || narrowed ? 1 : 0}" aria-expanded="${tOpen || narrowed}" aria-label="${tOpen ? 'Hide' : 'Show'} the sets of this topic">▶</button>
        <span class="s-title">${esc(topicTitle(lid, tid))}</span><span class="s-meta">${tp.done}/${tp.total}</span></li>`
      if (tOpen || narrowed) inner += sets
    }
    if (narrowed && !inner) continue
    const lp = Lobbies.progressOf(ls.flatMap(tasksOf))
    html += `<li class="tree-head lobby-node${cat?.kind === 'purple' ? ' purple' : ''}${state.lobbyView === lid ? ' active' : ''}" data-lobby-node="${esc(lid)}" tabindex="0" title="Open the lobby">
      <button type="button" class="caret" data-tree-toggle="L:${esc(lid)}" data-open="${lOpen || narrowed ? 1 : 0}" aria-expanded="${lOpen || narrowed}" aria-label="${lOpen ? 'Hide' : 'Show'} the topics of this lobby">▶</button>
      <span class="s-title">${cat?.kind === 'purple' ? '<span class="ldot purple" aria-hidden="true"></span>' : ''}${esc(lobbyTitle(lid))}</span><span class="s-meta">${lp.done}/${lp.total}</span></li>`
    if (lOpen || narrowed) html += inner
  }
  const others = groups.filter((s) => !Lobbies.setKey(s)).map((s) => block(s, false)).join('')
  if (html && others) html += '<li class="loose-head">Other sets</li>'
  html += others
  const loose = state.course ? [] : inSpace.filter((t) => !(t.setId && setIds.has(t.setId)) && match(t))
  // "Not in a set" is also where tasks are dragged out of a set, so it stays unless a search hides everything
  if (groups.length && !state.course && (loose.length || (!narrowed && html))) {
    html += `<li class="loose-head" data-loose="1">Not in a set</li>`
    if (!loose.length) html += '<li class="loose-empty" data-loose="1">Drag a task here to take it out of its set</li>'
  }
  html += loose.map((t) => taskRow(t, null)).join('')
  $('#task-list').innerHTML = html || emptyList(narrowed)
  $('#task-list').removeAttribute('aria-busy')
  if (refocus) $('#task-list').querySelector(refocus + (onCaret ? ' .caret' : ''))?.focus({ preventScroll: true })
  renderSelectBar()

  const due = reviewInSpace().length
  $('#review-count').innerHTML = `${due}<span class="sr-only"> to practise</span>`
  $('#review-count').classList.toggle('hidden', !due)
  if (state.reviewView) renderReview()
  const graded = inSpace.filter((t) => t.lastScore != null && !hideScores(setOf(t)))
  const n = inSpace.length
  const word = state.member ? ['task', 'tasks'] : ['page', 'pages']
  if (graded.length) {
    const pct = Math.round((100 * graded.reduce((a, t) => a + t.lastScore / (t.maxPoints || 12), 0)) / graded.length)
    $('#stats').textContent = `${plural(n, ...word)} · ${graded.length} graded · ${pct}%`
    $('#stats').title = `${plural(n, ...word)} in ${SPACE_NAME[state.space]}, ${graded.length} graded, average ${pct}%`
  } else {
    $('#stats').textContent = plural(n, ...word)
    $('#stats').title = ''
  }
  syncSidebarToggle()
  // a visitor's sidebar stays the editor's: Review and Progress join it once something here is graded
  document.body.classList.toggle('no-grades', !state.member && !state.tasks.some((x) => x.lastScore != null))
  if (state.member) renderClaudeMini()
}

// ---------------------------------------------------------------- sets: sidebar groups, set view, previous/next
const LOCK = '<svg class="lock" viewBox="0 0 16 16" role="img" aria-label="Scored task"><path fill="currentColor" d="M5 7V5a3 3 0 0 1 6 0v2h.5c.83 0 1.5.67 1.5 1.5v5c0 .83-.67 1.5-1.5 1.5h-7A1.5 1.5 0 0 1 3 13.5v-5C3 7.67 3.67 7 4.5 7H5zm1.5 0h3V5a1.5 1.5 0 0 0-3 0v2z"/></svg>'
const setOf = (t) => (t?.setId ? state.sets.find((s) => s.id === t.setId) || null : null)
const rowOf = (id) => state.tasks.find((t) => t.id === id) || null
function tasksOf(set) {
  const byId = new Map(state.tasks.map((t) => [t.id, t]))
  return (set?.taskIds || []).map((id) => byId.get(id)).filter(Boolean)
}
// an exam that has not been submitted keeps its scores out of sight
const hideScores = (set) => Boolean(set && set.mode === 'exam' && !set.exam?.submittedAt)
function setStats(set) {
  const tasks = tasksOf(set)
  const graded = tasks.filter((t) => t.lastScore != null)
  return {
    tasks,
    graded,
    points: graded.reduce((a, t) => a + t.lastScore, 0),
    max: tasks.reduce((a, t) => a + (Number(t.maxPoints) || 0), 0),
    avg: graded.length ? Math.round((100 * graded.reduce((a, t) => a + t.lastScore / (t.maxPoints || 12), 0)) / graded.length) : null,
  }
}
function statusOf(t, set) {
  if (t.lastScore != null && !hideScores(set)) return ['graded', 'Graded']
  if (t.checked) return ['checked', 'Checked']
  if (t.answered) return ['progress', 'In progress']
  return ['', 'Not started']
}

function taskRow(t, set, deep = false) {
  const hide = hideScores(set)
  const scored = Sets.effectiveMode(t, set) === 'scored'
  const sc = !hide && t.lastScore != null ? `${t.lastScore}/${t.maxPoints}` : t.stepErrors ? `${t.stepErrors} ✗` : '–'
  const cls = !hide && t.lastScore != null ? scoreClass(t.lastScore, t.maxPoints) : sc === '–' ? 'none' : ''
  const grading = gradingNow.has(t.id)
  // the source is left out where the row above already says it (a lobby tree, a set of the same course)
  const src = (t.source || '').trim()
  const quietSrc = deep || (set && src && src === (set.course || '').trim())
  const classes = [state.current?.id === t.id && 'active', state.selected.has(t.id) && 'selected', set && 'in-set', set?.tier === 'purple' && !deep && 'purple-task', deep && 'deep']
    .filter(Boolean)
    .join(' ')
  return `<li data-id="${esc(t.id)}" ${set ? `data-in-set="${esc(set.id)}"` : 'data-loose="1"'} class="${classes}" draggable="true" tabindex="0">
    <span class="t-title">${scored ? LOCK : ''}${esc(t.title)}${t.partCount ? `<span class="parts-badge">${Number(t.partCount) || 0} parts</span>` : ''}</span>
    <span class="t-score ${grading ? 'grading' : cls}">${grading ? 'Grading…' : esc(sc)}</span>
    <span class="t-meta">${quietSrc ? '' : `${esc(t.source || t.subject)} · `}${fmtDate(t.updatedAt)}</span>
  </li>`
}

const courseRank = (c) => {
  const i = Sets.COURSES.indexOf(c)
  return i < 0 ? 1000 : i
}
const byCourse = (a, b) => courseRank(a) - courseRank(b) || a.localeCompare(b)
function renderCourseFilter() {
  const courses = [...new Set(state.sets.map((s) => (s.course || '').trim()).filter(Boolean))].sort(byCourse)
  const sel = $('#course-filter')
  sel.classList.toggle('hidden', !courses.length)
  // remembered for the next load, so the filter's place is kept from the first paint (index.html)
  document.documentElement.classList.remove('cf-boot')
  try {
    localStorage.setItem('desq-courses', courses.length ? '1' : '')
  } catch {}
  if (state.course && !courses.includes(state.course)) state.course = ''
  sel.innerHTML = '<option value="">All courses</option>' + courses.map((c) => `<option${c === state.course ? ' selected' : ''}>${esc(c)}</option>`).join('')
}
// suggestions for the course field: the YO courses, then any others already used
function renderCourseList() {
  const used = state.sets.map((s) => (s.course || '').trim()).filter((c) => c && !Sets.COURSES.includes(c))
  $('#course-list').innerHTML = [...Sets.COURSES, ...new Set(used)].map((c) => `<option value="${esc(c)}">`).join('')
}

// the tasks picked in the sidebar, in sidebar order
const orderedSelection = () => [...$('#task-list').querySelectorAll('li[data-id]')].map((li) => li.dataset.id).filter((id) => state.selected.has(id))
function pickTask(id, range) {
  if (range && state.lastPicked) {
    const ids = [...$('#task-list').querySelectorAll('li[data-id]')].map((li) => li.dataset.id)
    const [a, b] = [ids.indexOf(state.lastPicked), ids.indexOf(id)].sort((x, y) => x - y)
    if (a >= 0 && b >= 0) ids.slice(a, b + 1).forEach((x) => state.selected.add(x))
  } else if (state.selected.has(id)) state.selected.delete(id)
  else state.selected.add(id)
  state.lastPicked = id
  renderList()
}
function renderSelectBar() {
  const bar = $('#select-bar')
  const ids = [...state.selected]
  bar.classList.toggle('hidden', !ids.length)
  if (!ids.length) return
  const inSets = ids.some((id) => rowOf(id)?.setId)
  bar.innerHTML =
    `<span>${ids.length} selected</span>` +
    '<button type="button" class="btn" data-act="make-set">Make a set from these</button>' +
    (inSets ? '<button type="button" class="btn" data-act="ungroup">Take out of their set</button>' : '') +
    '<button type="button" class="btn ghost" data-act="clear">Clear</button>'
}

// membership changes can be undone: the sets' task lists before the change are put back
const membershipSnapshot = () => state.sets.map((s) => ({ id: s.id, taskIds: [...(s.taskIds || [])] }))
async function restoreMembership(snap) {
  const now = new Map((await store.listSets()).map((s) => [s.id, s]))
  for (const s of snap) {
    const cur = now.get(s.id)?.taskIds
    if (!cur || JSON.stringify(cur) === JSON.stringify(s.taskIds)) continue
    await store.setTasks(s.id, { remove: cur.filter((x) => !s.taskIds.includes(x)), add: s.taskIds.filter((x) => !cur.includes(x)), order: s.taskIds })
  }
  await loadTasks()
  driveChanged()
}
async function changeMembership(message, fn) {
  const snap = membershipSnapshot()
  try {
    await fn()
  } catch (e) {
    toast('Could not change the set: ' + e.message)
  }
  await loadTasks()
  driveChanged()
  if (message) toast(message, () => restoreMembership(snap))
}
// take tasks out of whatever set they are in
async function ungroup(ids) {
  const bySet = new Map()
  for (const id of ids) {
    const sid = rowOf(id)?.setId
    if (sid) bySet.set(sid, [...(bySet.get(sid) || []), id])
  }
  for (const [sid, list] of bySet) await store.setTasks(sid, { remove: list })
}

async function makeSetFrom(ids) {
  if (!ids.length) return
  const first = rowOf(ids[0])
  const set = await store.createSet({ title: 'New set', subject: first?.subject || SPACES[state.space].defaultSubject, taskIds: ids })
  state.selected.clear()
  await loadTasks()
  driveChanged()
  await openSetView(set.id, { focusTitle: true })
  toast(`Made a set of ${plural(ids.length, 'task', 'tasks')}.`, async () => {
    await store.removeSet(set.id)
    if (state.setView === set.id) closeTask()
    await loadTasks()
  })
}

// ---------------------------------------------------------------- lobbies
// lobby-data/index.json (built from lobbies/ at deploy) lists every lobby; lobby-data/<id>.json holds its tasks.
// A lobby is topics, each with level sets (I, II, III, mechanical). "Add" copies a lobby, a topic or one level set
// into this notebook (signed in or not); "Update" adds only the pack tasks the notebook lacks, found by packRef, and
// never touches a task that is already here.
let catalog = null // the catalog once loaded, for the sidebar and the palette
let catalogP = null
function loadCatalog() {
  catalogP = catalogP || fetch(`${BASE}/lobby-data/index.json`, { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((list) => (catalog = list))
    .catch((e) => { catalogP = null; throw e })
  return catalogP
}
const lobbyData = new Map()
function loadLobby(id) {
  if (!lobbyData.has(id)) {
    lobbyData.set(id, fetch(`${BASE}/lobby-data/${encodeURIComponent(id)}.json`, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status === 404 ? 'no such lobby' : `HTTP ${r.status}`))))
      .catch((e) => { lobbyData.delete(id); throw e }))
  }
  return lobbyData.get(id)
}
const lobbyTitle = (id) => catalog?.find((l) => l.id === id)?.title || id
const topicTitle = (lid, tid) => catalog?.find((l) => l.id === lid)?.topics.find((t) => t.id === tid)?.title || tid
const haveRefs = () => new Set(state.tasks.map((t) => t.packRef).filter(Boolean))
const ldot = (level) => `<span class="ldot l-${esc(level)}" aria-hidden="true"></span>`
const scoreOf = (p, level, kind) => (Lobbies.levelMode(kind, level) === 'scored' && p.scoredAvg != null ? p.scoredAvg : p.avg)

// ---- the lobbies, in the space that is open (the lobbies are mathematics; a lobby can say space: 'physics')
const lobbySpace = (l) => (l.space === 'physics' ? 'physics' : 'math')
const spaceLobbies = (list) => (list || []).filter((l) => lobbySpace(l) === state.space)
// the share of a lobby's tasks at each level, for the strip on its card
function levelMix(l) {
  const n = { 1: 0, 2: 0, pink: 0, m: 0 }
  for (const tp of l.topics || []) for (const ps of tp.sets || []) n[ps.level] = (n[ps.level] || 0) + (ps.refs?.length || ps.tasks?.length || 0)
  return Lobbies.LEVEL_ORDER.filter((lv) => n[lv]).map((lv) => `<i class="l-${lv}" style="flex:${n[lv]}"></i>`).join('')
}
async function renderLobbies() {
  const grid = $('#lobby-grid')
  $('#lobbies-title').textContent = `${SPACE_NAME[state.space]} lobbies`
  let list
  try {
    list = await loadCatalog()
  } catch {
    grid.innerHTML = '<p class="empty">The lobbies could not be loaded. Reload the page to try again.</p>'
    return
  }
  const refs = haveRefs()
  const mine = spaceLobbies(list)
  grid.innerHTML = mine.length
    ? mine.map((l) => {
      const p = Lobbies.lobbyProgress(l, state.sets, tasksOf, refs)
      const inNb = state.sets.some((s) => s.lobby === l.id)
      const pct = p.total ? Math.round((100 * p.done) / p.total) : 0
      return `<a class="lobby-card a-${areaOf(l.id)}${l.kind === 'purple' ? ' purple' : ''}" href="#lobby=${esc(l.id)}" data-lobby="${esc(l.id)}">
        <span class="lc-top"><span class="tile" aria-hidden="true">${esc(glyphOf(l.id))}</span><span><span class="lc-title">${l.kind === 'purple' ? '<span class="ldot purple" aria-hidden="true"></span>' : ''}${esc(l.title)}</span>
        <span class="lc-meta">${[...l.courses, plural(l.topics.length, 'topic', 'topics'), plural(l.taskCount, 'task', 'tasks')].map(esc).join(' · ')}</span></span></span>
        <span class="lc-blurb">${esc(l.blurb)}</span>
        <span class="lv4" aria-hidden="true">${levelMix(l)}</span>
        ${state.member ? `<span class="lc-prog"><span class="bar area"><i style="width:${pct}%"></i></span><span>${inNb ? esc(`${p.done} / ${p.total} done`) : 'Not started'}</span></span>` : ''}
      </a>`
    }).join('')
    : `<p class="note">Physics is its own place, with its own tasks, sets and progress. There are no physics lobbies in Desq yet: write or paste a task with ${state.member ? 'New task' : 'New page'}, and group tasks with New set.</p>`
  grid.removeAttribute('aria-busy')
  $('#lobbies-view .legend').classList.toggle('hidden', !mine.length)
  renderSortOffer()
}

// ---- opening one lobby task (the Start page's ready tasks, Today's "Start task k"): its level set comes along, so
// the task sits where "Add" would put it and the lobby's progress counts it
async function openPackTask(lobbyId, packRef) {
  const have = state.tasks.find((t) => t.packRef === packRef)
  if (have) return openTask(have.id)
  let lobby
  try {
    lobby = await loadLobby(lobbyId)
  } catch (e) {
    return toast(`That lobby could not be loaded (${e.message}).`)
  }
  for (const tp of lobby.topics) {
    for (const ps of tp.sets) {
      if (!ps.tasks.some((t) => t.packRef === packRef)) continue
      await flushSave()
      const [p] = Lobbies.addPlan(lobby, state.sets, state.tasks, { topic: tp.id, level: ps.level, setNo: ps.setNo || 1 })
      if (p?.missing.length) {
        try {
          const set = p.set || (await store.createSet(p.create))
          for (const t of p.missing) await store.create(Lobbies.taskBody(lobby, p.ps, t, set.id))
        } catch (e) {
          return toast('Could not open the task: ' + e.message)
        }
        await loadTasks()
        driveChanged()
      }
      const t = state.tasks.find((x) => x.packRef === packRef)
      return t ? openTask(t.id) : toast('Could not open the task.')
    }
  }
  toast('That task is not in the lobby any more.')
}

// ---- the home: Start (not signed in) or Today (signed in)
const homeUi = { token: 0 }
async function renderHome() {
  const token = ++homeUi.token
  const host = $('#home-body')
  if (state.member) await renderToday(host, token)
  else await renderStart(host, token)
  if (token === homeUi.token) host.removeAttribute('aria-busy')
  renderCrumb()
}

// Start: the math-editor software for visitors. The demo shows what a checked answer looks like (an example, said so).
const DEMO = [
  ['ok', 'x³ − 4x ≥ 0', 'OK', 'The inequality as given.'],
  ['ok', 'x(x − 2)(x + 2) ≥ 0', 'OK', 'Factored correctly.'],
  ['warn', 'x ≥ 2', 'Check', 'Solutions lost: −2 ≤ x ≤ 0 also satisfies the previous line.'],
  ['ok', '−2 ≤ x ≤ 0 ∨ x ≥ 2', 'OK', 'Equivalent to step 2.'],
]
// four ready tasks: the first task of these topics, one per area (whatever the lobbies hold today)
const READY = [['algebra-1', 'inequalities'], ['trig-1', null], ['algebra-2', null], ['proof', null]]
async function readyTasks() {
  const out = []
  for (const [lid, tid] of READY) {
    try {
      const l = await loadLobby(lid)
      const tp = (tid && l.topics.find((t) => t.id === tid)) || l.topics[0]
      const ps = tp?.sets.find((s) => String(s.level) === '1') || tp?.sets[0]
      const t = ps?.tasks[0]
      if (t) out.push({ lobby: l, tp, ps, t })
    } catch {}
  }
  return out
}
async function renderStart(host, token) {
  if (state.space === 'physics') return renderPhysicsStart(host, token)
  const isMath = true
  const demo = DEMO.map(([st, f, w, m]) => `<div class="dstep ${st === 'warn' ? 'warn' : ''}"><span class="mk ${st}" aria-hidden="true"></span><div><div class="fm f">${esc(f)}</div><div class="msg"><b>${w}</b> · ${esc(m)}</div></div></div>`).join('')
  const m = modKey()
  const head = `<div class="hero"><div class="gridbg" aria-hidden="true"></div><div class="glow" aria-hidden="true"></div>
    <div class="hc"><p class="eyebrow">${SPACE_NAME[state.space]} · exam-style notebook · free, no account</p>
      <h1>Write the solution.<br>Every step gets checked.</h1>
      <p class="lead">Type in the matriculation exam's editor. SymPy compares each step with the one before it, and Claude grades the whole answer when you ask.</p>
      <div class="row"><button type="button" class="btn primary lg" data-home-act="blank">${ic('plus')}New blank page</button>${isMath ? '<button type="button" class="btn lg" data-home-act="sample">Open the sample</button>' : ''}</div>
      <p class="keys-line">Formulas with <kbd>Ctrl</kbd> <kbd>E</kbd> · search with <kbd>${m} K</kbd> · nothing leaves this browser until you check or grade</p></div>
    <div class="card demo hc" role="figure" aria-label="Example: how a checked answer looks"><div class="dh"><span class="eyebrow">Example answer</span><span class="grow"></span><span class="pill ok">${ic('ok')}3 OK</span><span class="pill warn">${ic('warn')}1 to check</span></div><div class="db">${demo}</div></div></div>`
  host.innerHTML = head + '<div class="cols" id="start-cols"></div>'
  let list = []
  try {
    list = spaceLobbies(await loadCatalog())
  } catch {}
  const ready = isMath ? await readyTasks() : []
  if (token !== homeUi.token) return
  startUi.ready = ready
  const cards = ready.map(({ lobby, ps, t }, i) => {
    const mode = Lobbies.levelMode(lobby.kind, ps.level)
    return `<button type="button" class="qcard a-${areaOf(lobby.id)}" data-ready="${i}">
      <span class="qm"><span class="tile s" aria-hidden="true">${esc(glyphOf(lobby.id))}</span><span>${ldot(ps.level)}${esc(lobby.title)} · ${esc(t.maxPoints)} p${mode === 'scored' ? ' · scored' : ''}</span></span>
      <span class="qt">${esc(t.title)}</span><span class="qs">${richText(t.promptMd || '')}</span><span class="qo">Open →</span></button>`
  }).join('')
  const rows = list.slice(0, 5).map((l) => `<a class="lrow a-${areaOf(l.id)}" href="#lobby=${esc(l.id)}" data-lobby="${esc(l.id)}"><span class="tile" aria-hidden="true">${esc(glyphOf(l.id))}</span><span><b>${esc(l.title)}</b><span class="m">${[...l.courses, plural(l.topics.length, 'topic', 'topics'), plural(l.taskCount, 'task', 'tasks')].map(esc).join(' · ')}</span></span></a>`).join('')
  $('#start-cols').innerHTML = `<section><div class="sech"><h2>Start from a task</h2><span class="muted small">opens straight in the editor</span></div>
      ${cards ? `<div class="qgrid">${cards}</div>` : `<p class="note">${isMath ? 'The ready tasks could not be loaded. A blank page works.' : 'Physics pages work today: open a blank page and write. There are no physics lobbies in Desq yet.'}</p>`}</section>
    <section style="flex: 0 1 340px"><div class="sech"><h2>Lobbies</h2><span class="grow"></span><a class="lnk small" href="#lobbies">All lobbies →</a></div>
      ${rows ? `<div class="card" style="padding: 6px">${rows}</div>` : '<p class="note">No lobbies in this space yet.</p>'}</section>`
  host.insertAdjacentHTML('beforeend', placesHtml())
}
const startUi = { ready: [] }

// ---- Physics: its own home. Mathematics starts from tasks and lobbies; physics starts from the model, the units and
// the tables: the formula sheet's physics side area by area, the constants, and how an answer is built.
const PHYS_GLYPH = { motion: 'v', forces: 'F', energy: 'W', heat: 'Q', waves: 'λ', electricity: 'I', magnetism: 'B', modern: 'γ' }
// what the step checker says about a physics answer (the messages are the checker's own, checker/physics.py)
const PHYS_DEMO = [
  ['tip', 'mgh = ½mv²', 'Formula', 'An equation in g, h, m and v.'],
  ['ok', 'v = √(2gh)', 'OK', 'Equivalent to the previous step.'],
  ['ok', 'v = √(2 · 9,81 m/s² · 12 m) = 15,3 m/s', 'OK', 'Value and unit agree (m/s).'],
  ['err', 'v ≈ 15 m', 'Unit', 'Units do not match: v = √(2gh) gives m/s, this line says m.'],
]
const PHYS_STEPS = [
  ['Model', 'Name the law or draw the situation: what is conserved, which forces act.'],
  ['Symbols', 'Solve for the quantity you want before any numbers go in.'],
  ['Values', 'Put the values in with their units. Desq checks that both sides match.'],
  ['Answer', 'Round to the precision of the data, and give the unit.'],
]
function physicsToolbox() {
  const secs = Formulas.SECTIONS.filter((x) => x.space === 'physics')
  const areas = secs.filter((x) => x.id !== 'constants').map((x) => `<button type="button" class="pcard" data-formula-sec="${esc(x.id)}"><span class="tile" aria-hidden="true">${esc(PHYS_GLYPH[x.id] || 'ħ')}</span><span><b>${esc(x.en)}</b><span class="m">${plural(x.items.length, 'formula', 'formulas')}</span></span></button>`).join('')
  const consts = secs.find((x) => x.id === 'constants')
  const rows = (consts?.items || []).slice(0, 6).map((it) => `<li><span>${esc(it.en)}</span><img alt="${esc(it.tex)}" src="${formulaSrc(it.tex)}" loading="lazy" decoding="async"></li>`).join('')
  return `<div class="cols phys-tools">
    <section><div class="sech"><h2>Physics by area</h2><span class="muted small">opens the formula sheet there</span></div><div class="pgrid">${areas}</div></section>
    <section style="flex: 0 1 400px"><div class="sech"><h2>Constants</h2><span class="grow"></span><button type="button" class="lnk small" data-formula-sec="constants">All ${consts?.items.length || ''} →</button></div><ul class="card consts">${rows}</ul></section>
  </div>`
}
const physicsSteps = () => `<div class="sech" style="margin-top: 26px"><h2>A physics answer, line by line</h2><span class="muted small">what the marking looks for</span></div>
  <ol class="psteps">${PHYS_STEPS.map(([k, t]) => `<li><b>${k}</b><span>${t}</span></li>`).join('')}</ol>`
const PHYS_NO_LOBBIES = 'There are no physics lobbies yet: the ready task sets are mathematics. Physics pages, step checks with units, grading and the formula sheet work today.'
async function renderPhysicsStart(host, token) {
  await loadFormulaSvgs().catch(() => {})
  if (token !== homeUi.token) return
  const demo = PHYS_DEMO.map(([st, f, w, m]) => `<div class="dstep ${st === 'err' ? 'err' : ''}"><span class="mk ${st}" aria-hidden="true"></span><div><div class="fm f">${esc(f)}</div><div class="msg"><b>${w}</b> · ${esc(m)}</div></div></div>`).join('')
  host.innerHTML = `<div class="hero phys"><div class="wavebg" aria-hidden="true"></div><div class="glow" aria-hidden="true"></div>
    <div class="hc"><p class="eyebrow">Physics · exam-style notebook · free, no account</p>
      <h1>From the situation<br>to a number with a unit.</h1>
      <p class="lead">Name the law, solve it in symbols, put the values in. Desq checks the unit and the value of every line, and Claude grades the whole answer the way the exam does.</p>
      <div class="row"><button type="button" class="btn primary lg" data-home-act="blank">${ic('plus')}New physics page</button><button type="button" class="btn lg" data-home-act="formulas">${ic('sheet')}Formula sheet</button></div>
      <p class="keys-line">Units as text or after a space: <kbd>12 N</kbd> · formulas with <kbd>Ctrl</kbd> <kbd>E</kbd> · the formula sheet with <kbd>F</kbd></p></div>
    <div class="card demo hc" role="figure" aria-label="Example: how a checked physics answer looks"><div class="dh"><span class="eyebrow">Example answer</span><span class="known">h = 12 m</span><span class="grow"></span><span class="pill ok">${ic('ok')}2 OK</span><span class="pill err">${ic('warn')}1 unit</span></div><div class="db">${demo}</div></div></div>
    ${physicsToolbox()}${physicsSteps()}
    <p class="note" style="margin-top: 18px">${PHYS_NO_LOBBIES}</p>${placesHtml()}`
}

// ---- where things are: every place in Desq with what it is for (on the home and on the guide page)
function places() {
  const phys = state.space === 'physics'
  const m = state.member
  const graded = state.tasks.some((t) => t.lastScore != null)
  return [
    ['#lobbies', 'grid', 'Lobbies', phys ? 'Ready task sets by topic. Mathematics has them today; physics does not yet.' : 'Ready task sets: whole areas split into topics, each with levels that get harder.'],
    (m || graded) && ['#review', 'review', 'Review', 'Graded tasks worth another try: a low score, or not practised for two weeks.'],
    (m || graded) && ['#progress', 'bars', 'Progress', 'Your scores over time, the trend, and the mistakes that cost the most points.'],
    m && ['#exams', 'exam', 'Exams', 'Mock exams: a set with a time limit, graded after you hand it in.'],
    ['formulas', 'sheet', 'Formula sheet', `The formulas the exam tables allow${phys ? ', with the constants' : ''}. Click one to copy it.`],
    ['#search', 'search', 'Search', 'Find a word or a formula in statements, answers and gradings.'],
    m && ['#connections', 'plug', 'Connections', 'Google Drive sync, and tasks imported from your own Claude.'],
    ['#settings', 'gear', 'Settings', m ? 'Theme, language of the statements, weekly goal, account.' : 'Theme and the language of the task statements.'],
    ['#trash', 'trash', 'Trash', 'Deleted tasks and sets. They can be restored.'],
    !m && ['#about', 'info', 'How it works', 'What is checked, what is graded, and where your pages are kept.'],
  ].filter(Boolean)
}
const placeCards = () => places().map(([href, icon, name, what]) => (href === 'formulas' ? `<button type="button" class="place" data-home-act="formulas">${ic(icon)}<b>${name}</b><span>${esc(what)}</span></button>` : `<a class="place" href="${href}">${ic(icon)}<b>${name}</b><span>${esc(what)}</span></a>`)).join('')
const placesHtml = () => `<div class="sech" style="margin-top: 30px"><h2>Where things are</h2><span class="muted small">every place in Desq and what it is for</span><span class="grow"></span><a class="lnk small" href="#guide">The whole guide →</a></div>
  <div class="places">${placeCards()}</div>`
// the formula sheet, opened at one section
function openFormulaSection(id) {
  formulaUi.open.add(id)
  try {
    localStorage.setItem('desq-formula-open', JSON.stringify([...formulaUi.open]))
  } catch {}
  toggleFormulas(true)
  const show = () => {
    renderFormulas()
    const sec = $('#fs-body').querySelector(`.fs-sec[data-sec="${id}"]`)
    if (sec) {
      sec.open = true
      sec.scrollIntoView({ block: 'start' })
    }
  }
  loadFormulaSvgs().then(show)
}
// a click on the home or the guide: the formula sheet, or one of its sections
function placeClick(e) {
  const el = e.target.closest('[data-formula-sec],[data-home-act="formulas"]')
  if (!el) return false
  e.preventDefault()
  if (el.dataset.formulaSec) openFormulaSection(el.dataset.formulaSec)
  else toggleFormulas(true)
  return true
}

// ---- the guide: where everything is, on one page
function renderGuide() {
  const m = modKey()
  const row = (k, t) => `<li><b>${k}</b><span>${t}</span></li>`
  $('#guide-body').innerHTML = `
    <section><div class="sech"><h2>The screen</h2></div><ol class="guide-list">
      ${row('Top bar', `The space switch: Mathematics and Physics each keep their own tasks, review and progress. <b>Search</b> (${m} K) finds any task, set, lobby or command. Then the theme${state.member ? ' and your account' : ' and Sign in'}.`)}
      ${row('Left side', `${state.member ? 'New task and New set' : 'New page'}, the places below, then your notebook: every task, grouped into its sets. The field above the list filters it. The button at the top left folds the side away.`)}
      ${row('Middle', 'The page you are on: the home, a lobby, a set, or the task you are writing.')}
      ${row('Right side', 'Only on a task: <b>Check steps</b> and <b>Grade answer</b>, and under them what they said.')}
    </ol></section>
    <section><div class="sech"><h2>Places</h2><span class="muted small">in the ${esc(SPACE_NAME[state.space])} space</span></div><div class="places">${placeCards()}</div></section>
    <section><div class="sech"><h2>On a task page</h2></div><ol class="guide-list">
      ${row('The bar above the page', 'Formula (Ctrl E) starts a formula where the cursor is, Text goes back to text, ⇒ and ⇔ link the lines of a solution. Formula sheet (F) opens the tables. EN / FI switches the language of the statement.')}
      ${row('Details', 'Under the title: the subject, the set the task belongs to, its points, and whether it is a drill (grade as often as you like) or scored (one official grading). Delete is here too.')}
      ${row('Task, guidelines, answer', 'The statement, the marking guidelines (hidden until you open them, they usually show the answer), and your answer.')}
      ${row('Check steps', 'SymPy compares each line with the one before it. A mark appears beside every formula: OK, check, or not verified.')}
      ${row('Grade answer', 'Claude grades the whole answer against the guidelines: points, what cost points, and what to improve first.')}
      ${row('The tabs on the right', 'Steps and Grade show the latest results. History has the earlier gradings, Versions the earlier texts of the answer.')}
    </ol></section>
    <section><div class="sech"><h2>Keyboard</h2></div><div class="card guide-keys">${shortcutList().map(([k, t]) => `<div><kbd>${esc(k)}</kbd><span>${esc(t)}</span></div>`).join('')}</div></section>`
}
const openGuide = async () => {
  await openPage('guide', 'guide')
  renderGuide()
}

// ---- Today: a restrained game layer. Points, done/total and levels only: no streaks, no confetti, no XP.
const GOAL_KEY = 'desq-goal'
function weeklyGoal() {
  try {
    const n = Number(localStorage.getItem(GOAL_KEY))
    return n >= 1 && n <= 200 ? Math.round(n) : 10
  } catch {
    return 10
  }
}
const startOfWeek = (d = new Date()) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)) // Monday
  return x
}
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
const pctOf = (p, max) => Math.round((100 * p) / (max || 12))
// the first name from the Google sign-in, if this browser has it (auth.store keeps it)
function firstName() {
  try {
    return state.config?.user ? localStorage.getItem('desq-name') || '' : ''
  } catch {
    return ''
  }
}
// pips for a set: done (≥ 75% ok, else warn), the one in hand (now), the rest empty
const pipsHtml = (set, nowId) => {
  const ts = set ? tasksOf(set) : []
  if (!ts.length || ts.length > 16) return ''
  return `<span class="pips" aria-hidden="true">${ts.map((t) => `<i class="${t.id === nowId ? 'now' : t.lastScore != null ? (pctOf(t.lastScore, t.maxPoints) >= 75 ? 'ok' : 'warn') : ''}"></i>`).join('')}</span>`
}
const setLabel = (set) => (set?.lobby ? `${lobbyTitle(set.lobby)} · ${Lobbies.levelShort(set.level)}${set.setNo > 1 ? ` · set ${set.setNo}` : ''}` : set?.title || '')
// the catalog's pack sets of the lobbies this notebook has, in order, with their progress
function packSetsInNotebook(cat) {
  const refs = haveRefs()
  const out = []
  for (const l of spaceLobbies(cat)) {
    if (!state.sets.some((s) => s.lobby === l.id)) continue
    for (const tp of l.topics) {
      for (const ps of tp.sets) {
        const set = Lobbies.findNotebookSet(state.sets, Lobbies.packSetKey(l.id, tp.id, ps))
        out.push({ l, tp, ps, set, pr: Lobbies.packSetProgress(ps, set, tasksOf, refs) })
      }
    }
  }
  return out
}
async function renderToday(host, token) {
  const space = state.space
  const mine = state.tasks.filter((t) => spaceOf(t.subject) === space)
  let docs = []
  let cat = []
  try {
    ;[docs, cat] = await Promise.all([store.progressData().catch(() => []), loadCatalog().catch(() => [])])
  } catch {}
  if (token !== homeUi.token || !state.member) return
  docs = docs.filter((d) => spaceOf(d.subject) === space && !hideScores(setOf(rowOf(d.id) || d)))
  const name = firstName()
  const phys = space === 'physics'
  if (phys) {
    await loadFormulaSvgs().catch(() => {})
    if (token !== homeUi.token || !state.member) return
  }
  if (!mine.length && phys) {
    host.innerHTML = `<div class="hello phys-hello"><span class="tile l" aria-hidden="true">ħ</span><div><h1>Physics</h1><p class="muted">Its own notebook: separate tasks, sets, review and progress${name ? `, ${esc(name)}` : ''}.</p></div></div>
      <div class="plan"><button type="button" class="quest first a-none" data-home-act="blank"><span class="k">Start</span><b>New physics task</b><span class="muted small">Write or paste a task. Units and values are checked line by line</span><span class="go">Open a blank page →</span></button>
      <button type="button" class="quest a-none" data-home-act="formulas"><span class="k">Look up</span><b>Formula sheet and constants</b><span class="muted small">The physics side of the tables, area by area</span><span class="go">Open the sheet →</span></button></div>
      ${physicsToolbox()}${physicsSteps()}
      <p class="note" style="margin-top: 18px">${PHYS_NO_LOBBIES} Your milestones and activity appear here after the first graded task.</p>${placesHtml()}`
    return
  }
  if (!mine.length) {
    host.innerHTML = `<div class="hello"><div><h1>${name ? `Welcome, ${esc(name)}` : 'Welcome'}</h1><p class="muted">Your notebook is empty. Start with a lobby set or a task of your own.</p></div></div>
      <div class="plan"><button type="button" class="quest first a-none" data-home-act="blank"><span class="k">Start</span><b>New task</b><span class="muted small">Write or paste a task; the editor takes formulas</span><span class="go">Open a blank page →</span></button>
      <a class="quest a-none" href="#lobbies"><span class="k">Explore</span><b>${SPACE_NAME[space]} lobbies</b><span class="muted small">Whole areas, topic by topic, level by level</span><span class="go">See the lobbies →</span></a></div>
      <p class="note" style="margin-top: 16px">Nothing graded in ${SPACE_NAME[space]} yet. Your map, milestones and activity appear here after the first graded task.</p>${placesHtml()}`
    return
  }
  // the week: gradings since Monday, one dot per day
  const week0 = startOfWeek()
  const gradings = docs.flatMap((d) => d.gradings.map((g) => ({ d, g })))
  const thisWeek = gradings.filter(({ g }) => new Date(g.at) >= week0)
  const goal = weeklyGoal()
  const graded = new Set(thisWeek.map(({ g }) => dayKey(new Date(g.at))))
  const today = dayKey(new Date())
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(week0)
    d.setDate(d.getDate() + i)
    const k = dayKey(d)
    return `<i class="${[graded.has(k) ? 'on' : '', k === today ? 'now' : ''].join(' ').trim()}" title="${d.toLocaleDateString('en-GB', { weekday: 'long' })}${graded.has(k) ? ': graded' : ''}"></i>`
  }).join('')
  const ringPct = Math.min(100, Math.round((100 * thisWeek.length) / goal))
  const wkPct = thisWeek.length ? Math.round((100 * thisWeek.reduce((a, { d, g }) => a + g.points / (g.max || d.maxPoints), 0)) / thisWeek.length) : null
  const due = reviewItems().filter(({ task }) => spaceOf(task.subject) === space)
  const open = mine.filter((t) => t.lastScore == null && t.answered).length
  // 1. continue: the latest task not graded yet
  const recent = [...mine].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
  const cont = recent.find((t) => t.lastScore == null && !hideScores(setOf(t)))
  const contSet = cont ? setOf(cont) : null
  // 3. new: the next set on the path (the first unfinished lobby set after the one in hand)
  const path = packSetsInNotebook(cat)
  const next = path.find((x) => x.set?.id !== contSet?.id && x.pr.total && x.pr.done < x.pr.total)
  const nextTask = next?.set ? tasksOf(next.set).find((t) => t.lastScore == null) : null
  const card = (cls, k, title, meta, pips, go, attrs) => `<button type="button" class="quest ${cls}" ${attrs}><span class="k">${k}</span><b>${esc(title)}</b><span class="muted small">${esc(meta)}</span>${pips}<span class="go">${go}</span></button>`
  const plan = []
  if (cont) {
    const pos = contSet ? `task ${tasksOf(contSet).findIndex((t) => t.id === cont.id) + 1} of ${tasksOf(contSet).length}` : ''
    plan.push(card(`first a-${areaOf(contSet?.lobby)}`, 'Continue', cont.title || 'Untitled task', [setLabel(contSet), pos].filter(Boolean).join(' · ') || 'Not in a set', pipsHtml(contSet, cont.id), 'Continue →', `data-open-task="${esc(cont.id)}"`))
  } else plan.push(card('first a-none', 'Start', 'A new task', 'Write or paste one, or pick a lobby set', '', 'Open a blank page →', 'data-home-act="blank"'))
  const r = due[0]
  if (r) {
    const set = setOf(r.task)
    plan.push(card(`a-${areaOf(set?.lobby)}`, 'Review', r.task.title || 'Untitled task', `Last score ${r.task.lastScore} / ${r.task.maxPoints || 12}, ${daysAgo(r.days)}`, '', r.started ? 'Continue the fresh copy →' : 'Try again →', r.started ? `data-open-task="${esc(r.started.id)}"` : `data-try="${esc(r.task.id)}"`))
  } else plan.push(`<a class="quest quiet a-none" href="#review"><span class="k">Review</span><b>Nothing to review</b><span class="muted small">A task comes back when its last grade is under 75% or 14 days old</span><span class="go">Open Review →</span></a>`)
  if (next) {
    const rem = next.pr.total - next.pr.done
    const k = nextTask ? tasksOf(next.set).findIndex((t) => t.id === nextTask.id) + 1 : 0
    const attrs = nextTask ? `data-open-task="${esc(nextTask.id)}"` : next.set ? `data-open-set="${esc(next.set.id)}"` : `data-add-set="${esc(next.l.id)}|${esc(next.tp.id)}|${esc(next.ps.level)}|${next.ps.setNo || 1}"`
    plan.push(card(`a-${areaOf(next.l.id)}`, 'New', `${next.tp.title} · ${Lobbies.levelShort(next.ps.level)}${next.ps.setNo > 1 ? ` · set ${next.ps.setNo}` : ''}`, `${rem === next.pr.total ? 'Not started' : `${plural(rem, 'task finishes', 'tasks finish')} the level`}`, pipsHtml(next.set, nextTask?.id), nextTask ? `Start task ${k} →` : next.set ? 'Open the set →' : 'Add the set →', attrs))
  } else if (phys) plan.push(`<button type="button" class="quest quiet a-none" data-home-act="formulas"><span class="k">Look up</span><b>Formula sheet and constants</b><span class="muted small">The physics side of the tables, area by area</span><span class="go">Open the sheet →</span></button>`)
  else plan.push(`<a class="quest quiet a-none" href="#lobbies"><span class="k">New</span><b>${spaceLobbies(cat).length ? 'Pick a lobby' : 'No lobbies here yet'}</b><span class="muted small">${spaceLobbies(cat).length ? 'Add a topic or a level set; the next one shows here' : 'There are no lobbies in this space yet'}</span><span class="go">See the lobbies →</span></a>`)
  // the map: topics this notebook has, level by level
  // the topics in hand: something done in them, or the next set; a notebook with nothing graded shows its first few
  const allTopics = []
  for (const x of path) if (x.set && !allTopics.some((k) => k.l === x.l && k.tp === x.tp)) allTopics.push({ l: x.l, tp: x.tp })
  const inHand = allTopics.filter(({ l, tp }) => path.some((x) => x.l === l && x.tp === tp && (x.pr.done > 0 || x === next)))
  const topicKeys = (inHand.length ? inHand : allTopics.slice(0, 4)).slice(0, 8)
  const mapRows = topicKeys.map(({ l, tp }) => {
    const cells = Lobbies.LEVEL_ORDER.map((lv) => {
      const xs = path.filter((x) => x.l === l && x.tp === tp && String(x.ps.level) === lv)
      if (!xs.length) return '<span class="cell off" aria-hidden="true">—</span>'
      const done = xs.reduce((a, x) => a + x.pr.done, 0)
      const total = xs.reduce((a, x) => a + x.pr.total, 0)
      const rows = xs.flatMap((x) => x.pr.rows || [])
      const avg = Lobbies.progressOf(rows).avg
      const isNext = next && xs.includes(next)
      const inNb = xs.filter((x) => x.set)
      const cls = isNext ? 'next' : !inNb.length ? 'add' : done && done === total ? 'full' : done ? 'part' : ''
      const label = `${tp.title} ${Lobbies.levelShort(lv)}: ${done} of ${total} done${avg != null ? `, ${avg}%` : ''}${isNext ? ', the next set' : ''}`
      const attrs = inNb.length === 1 ? `data-open-set="${esc(inNb[0].set.id)}"` : `data-open-lobby="${esc(l.id)}/${esc(tp.id)}"`
      return `<button type="button" class="cell ${cls}" ${attrs} title="${esc(label)}"><span class="sr-only">${esc(tp.title)} ${esc(Lobbies.levelShort(lv))}: </span><span>${done}/${total}</span>${isNext ? '<em>NEXT</em>' : ''}<span>${!isNext && avg != null ? `${avg}%` : ''}</span></button>`
    }).join('')
    return `<div class="trow a-${areaOf(l.id)}"><span class="n"><span class="tile s" aria-hidden="true">${esc(glyphOf(l.id))}</span><span style="min-width: 0"><a class="tt" href="#lobby=${esc(l.id)}/${esc(tp.id)}">${esc(tp.title)}</a><span class="ts">${esc(l.title)}</span></span></span>${cells}</div>`
  }).join('')
  // milestones: a finished level, or full points on a scored task. Nothing else earns one.
  const earned = []
  for (const x of path) {
    if (!x.set || !x.pr.total || x.pr.done < x.pr.total || x.pr.missing) continue
    const at = tasksOf(x.set).reduce((m, t) => (String(t.gradedAt || '') > m ? String(t.gradedAt) : m), '')
    earned.push({ at, area: areaOf(x.l.id), g: Lobbies.levelShort(x.ps.level), n: `Level ${Lobbies.levelShort(x.ps.level)} cleared`, l: x.tp.title, href: `#set=${x.set.id}` })
  }
  for (const t of mine) {
    if (t.gradingMode !== 'scored' || t.officialPoints == null || Number(t.officialPoints) < Number(t.maxPoints || 12)) continue
    earned.push({ at: String(t.gradedAt || ''), area: areaOf(setOf(t)?.lobby), g: `${t.maxPoints || 12}/${t.maxPoints || 12}`, n: 'Full points, scored', l: t.title || 'Untitled task', href: `#${t.id}` })
  }
  earned.sort((a, b) => b.at.localeCompare(a.at))
  const close = path.filter((x) => x.set && x.pr.total && x.pr.done < x.pr.total && x.pr.done > 0).sort((a, b) => (a.pr.total - a.pr.done) - (b.pr.total - b.pr.done)).slice(0, 2)
  const medal = (m, off) => `<a class="medal a-${m.area}${off ? ' off' : ''}" href="${m.href}"><span class="tile" aria-hidden="true">${esc(m.g)}</span><b>${esc(m.n)}</b><span class="l">${esc(m.l)}</span></a>`
  const medals = earned.slice(0, 6).map((m) => medal(m, false)).join('') +
    close.map((x) => medal({ area: areaOf(x.l.id), g: Lobbies.levelShort(x.ps.level), n: `${plural(x.pr.total - x.pr.done, 'task', 'tasks')} to go`, l: `${x.tp.title} · ${Lobbies.levelShort(x.ps.level)}`, href: `#set=${x.set.id}` }, true)).join('')
  // activity: gradings in Desq, imports through /api/import, Google Drive sync
  const act = []
  for (const { d, g } of gradings) {
    const pct = pctOf(g.points, g.max || d.maxPoints)
    const official = d.official && d.official.gradingId && d.official.gradingId === g.id
    act.push({ at: g.at, mk: pct >= 75 ? 'ok' : pct >= 45 ? 'warn' : 'err', n: `${official ? 'Official score' : 'Graded'} ${g.points} / ${g.max || d.maxPoints} · ${d.title}`, m: 'graded in Desq', href: `#${d.id}` })
  }
  const imports = new Map()
  for (const t of mine) {
    if (!t.importedAt) continue
    const k = `${String(t.importedAt).slice(0, 16)}|${t.setId || ''}`
    if (!imports.has(k)) imports.set(k, { at: t.importedAt, set: setOf(t), tasks: [] })
    imports.get(k).tasks.push(t)
  }
  for (const x of imports.values()) {
    act.push({ at: x.at, mk: 'cl', n: x.tasks.length === 1 && !x.set ? `Imported “${x.tasks[0].title || 'Untitled task'}”` : `Imported ${plural(x.tasks.length, 'task', 'tasks')}${x.set ? ` into “${x.set.title || 'Untitled set'}”` : ''}`, m: 'through /api/import', href: x.set ? `#set=${x.set.id}` : `#${x.tasks[0].id}` })
  }
  if (drive.sync?.lastSync && !drive.sync.disconnected) {
    const rep = drive.report
    const changed = rep?.changedTasks?.length || 0
    act.push({ at: drive.sync.lastSync, mk: 'dr', n: changed ? `Google Drive: ${plural(changed, 'task', 'tasks')} synced` : 'Synced with Google Drive', m: `Desq/${SPACE_NAME[space]}`, href: '#connections' })
    for (const t of mine.filter((x) => x.driveConflict)) act.push({ at: drive.sync.lastSync, mk: 'warn', n: 'Edited on both sides: a Drive copy was kept', m: t.title || 'Untitled task', href: `#${t.id}` })
  }
  act.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  const actHtml = act.slice(0, 6).map((a) => `<li class="li"><span class="mk b ${a.mk}" aria-hidden="true"></span><span class="x"><a href="${a.href}">${esc(a.n)}</a><span>${esc(a.m)} · ${esc(timeShort(a.at))}</span></span></li>`).join('')
  host.innerHTML = `
    <div class="hello${phys ? ' phys-hello' : ''}">${phys ? '<span class="tile l" aria-hidden="true">ħ</span>' : ''}<div><h1>${phys ? 'Physics' : name ? `Welcome back, ${esc(name)}` : 'Welcome back'}</h1><p class="muted">${esc([phys ? (name ? `Welcome back, ${name}` : 'Welcome back') : SPACE_NAME[space], open ? `${plural(open, 'task', 'tasks')} answered, not graded` : '', due.length ? `${due.length} to review` : ''].filter(Boolean).join(' · '))}</p></div>
      <div class="card goal"><div class="ring s" style="background: conic-gradient(var(--ok) ${ringPct}%, var(--track) 0)" role="img" aria-label="${thisWeek.length} of ${goal} graded this week"><div class="ring-in"><b>${thisWeek.length}</b><span>/ ${goal}</span></div></div>
        <div><div class="eyebrow">Weekly goal</div><b>${thisWeek.length} of ${goal} tasks graded</b><div class="week" role="img" aria-label="Days of this week with a grading">${days}</div></div></div></div>
    <div class="stats3"><div><b>${thisWeek.length}</b><span>graded this week</span></div><div><b class="${pctClass(wkPct)}">${pctText(wkPct)}</b><span>of points</span></div><a href="#review"${due.length ? ' class="due"' : ''}><b>${due.length}</b><span>to review</span></a></div>
    <div class="plan" aria-label="Today's plan">${plan.join('')}</div>
    ${mapRows ? `<div class="sech" style="margin-top: 24px"><h2>Your map</h2><span class="muted small map-key">colour = the area · fuller = more done · outlined = the next set</span><span class="grow"></span><a class="lnk small" href="#lobbies">All lobbies →</a></div>
      <div class="card map-card"><div><div class="trow h"><span>Topic</span>${[['1', 'I', ' · book'], ['2', 'II', ' · matric B'], ['pink', 'III', ' · beyond'], ['m', 'M', 'echanical']].map(([lv, a, b]) => `<span><span class="ldot l-${lv}"></span>${a}<span class="lv-long">${b}</span></span>`).join('')}</div>${mapRows}</div></div>
      <p class="muted small map-note">Outlined square = the next set. Fuller colour = more done.</p>` : ''}
    ${phys ? physicsToolbox() : ''}
    <div class="cols">
      <section><div class="sech"><h2>Milestones</h2><span class="muted small">earned by finishing a level or full points on a scored task</span></div>${medals ? `<div class="medals">${medals}</div>` : '<p class="note">None yet. Finish every task of a level set, or get full points on a scored task.</p>'}</section>
      <section><div class="sech"><h2>Activity</h2><span class="muted small">here, in Drive and through the import</span></div>${actHtml ? `<ul class="list">${actHtml}</ul>` : '<p class="note">Nothing yet. Grade an answer and it shows here.</p>'}</section>
    </div>${placesHtml()}`
}

async function openLobby(id, topic = null) {
  await flushSave()
  saveScroll()
  captureEdits()
  state.current = null
  state.dirty = false
  renderConflict()
  showView('lobby')
  state.lobbyView = id
  const hash = 'lobby=' + id + (topic ? '/' + topic : '')
  if (location.hash.slice(1) !== hash) location.hash = hash
  renderList()
  if (isPhone()) setSidebar(false)
  await renderLobbyView()
  const row = topic && document.getElementById('lt-' + topic)
  if (row) {
    row.scrollIntoView({ block: 'start' })
    row.classList.add('flash')
  } else restoreScroll('lobby:' + id)
}

let katexP = null
// KaTeX (the lobby introductions) comes from a CDN: the browser runs it only if it is exactly the published file
const KATEX = 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/'
const KATEX_SRI = {
  'katex.min.css': 'sha512-fHwaWebuwA7NSF5Qg/af4UeDx9XqUpYpOGgubo3yWu+b2IQR4UeQwbb42Ti7gVAjNtVoI/I9TEoYeu9omwcC6g==',
  'katex.min.js': 'sha512-LQNxIMR5rXv7o+b1l8+N1EZMfhG7iFZ9HhnbJkTp4zjNr5Wvst75AqUeFDxeRUa7l5vEDyUiAip//r+EFLLCyA==',
  'contrib/auto-render.min.js': 'sha512-iWiuBS5nt6r60fCz26Nd0Zqe0nbk1ZTIQbl3Kv7kYsX+yKMUFHzjaH2+AnM6vp2Xs+gNmaBAVWJjSmuPw76Efg==',
}
function loadKatex() {
  if (window.katex) return Promise.resolve()
  return (katexP = katexP || new Promise((resolve, reject) => {
    const add = (tag, file, onload) => {
      const el = document.createElement(tag)
      el.integrity = KATEX_SRI[file]
      el.crossOrigin = 'anonymous'
      if (tag === 'link') {
        el.rel = 'stylesheet'
        el.href = KATEX + file
      } else {
        el.src = KATEX + file
        el.onload = onload
        el.onerror = () => {
          katexP = null
          reject(new Error('KaTeX'))
        }
      }
      document.head.appendChild(el)
    }
    add('link', 'katex.min.css')
    add('script', 'katex.min.js', () => add('script', 'contrib/auto-render.min.js', resolve))
  }))
}
function typeset(el) {
  if (!/\$/.test(el.textContent)) return
  loadKatex().then(() => window.renderMathInElement?.(el, { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }], throwOnError: false })).catch(() => {})
}

async function renderLobbyView() {
  const id = state.lobbyView
  const body = $('#lobby-body')
  if (!id) return
  let lobby
  try {
    lobby = await loadLobby(id)
  } catch (e) {
    body.innerHTML = `<nav class="lobby-crumbs"><a href="#lobbies" data-home>Lobbies</a></nav><p class="muted">This lobby could not be loaded (${esc(e.message)}).</p>`
    return
  }
  if (state.lobbyView !== id) return
  const refs = haveRefs()
  const plan = Lobbies.addPlan(lobby, state.sets, state.tasks)
  const missing = plan.reduce((a, p) => a + p.missing.length, 0)
  const inNb = plan.some((p) => p.set)
  const lp = Lobbies.lobbyProgress(lobby, state.sets, tasksOf, refs)
  const total = plan.reduce((a, p) => a + p.ps.tasks.length, 0)
  const meta = [...lobby.courses, plural(lobby.topics.length, 'topic', 'topics'), plural(total, 'task', 'tasks')]
  const action = !inNb
    ? `<button type="button" class="btn primary" data-ladd="">Add whole lobby</button>`
    : missing
      ? `<button type="button" class="btn" data-ladd="" title="Adds the tasks you do not have yet; your answers and gradings stay">Update: ${plural(missing, 'new task', 'new tasks')}</button>`
      : ''
  // the next set: the first one in the notebook that is not finished yet
  const nextPlan = state.member ? plan.find((x) => x.set && ((pr) => pr.total && pr.done < pr.total)(Lobbies.packSetProgress(x.ps, x.set, tasksOf, refs))) : null
  const cell = (tp, ps) => {
    const p = plan.find((x) => x.topic.id === tp.id && x.ps === ps)
    const pr = Lobbies.packSetProgress(ps, p.set, tasksOf, refs)
    const label = `${ldot(ps.level)}<span class="lv">${esc(Lobbies.levelShort(ps.level))}${ps.setNo > 1 ? `<sub>${ps.setNo}</sub>` : ''}</span>`
    const mode = Lobbies.levelMode(lobby.kind, ps.level)
    const tip = `${ps.name} · ${plural(ps.tasks.length, 'task', 'tasks')} · ${mode === 'scored' ? 'scored: the first grading counts' : 'drill'}`
    if (!p.set) return `<button type="button" class="lcell add" data-ladd-topic="${esc(tp.id)}" data-ladd-level="${esc(ps.level)}" data-ladd-setno="${ps.setNo || 1}" title="${esc(tip)}. Add it to your notebook">${label}<span class="ln">${ps.tasks.length}</span><span class="la" aria-hidden="true">+</span><span class="sr-only">Add</span></button>`
    const sc = scoreOf(pr, ps.level, lobby.kind)
    const fill = p === nextPlan ? ' next' : pr.total && pr.done === pr.total ? ' full' : pr.done ? ' part' : ''
    return `<button type="button" class="lcell${fill}" data-lopen="${esc(p.set.id)}" title="${esc(tip)}${p === nextPlan ? ' · the next set' : ''}">${label}<span class="ln">${pr.done}/${pr.total}</span>${sc != null ? `<span class="ls">${sc}%</span>` : ''}${pr.missing ? `<span class="la">+${pr.missing}</span>` : ''}</button>`
  }
  const rows = lobby.topics.map((tp) => {
    const tplan = plan.filter((p) => p.topic.id === tp.id)
    const tMissing = tplan.reduce((a, p) => a + p.missing.length, 0)
    const tIn = tplan.some((p) => p.set)
    const levels = Lobbies.LEVEL_ORDER.map((lv) => {
      const sets = tp.sets.filter((ps) => ps.level === lv)
      return `<span class="lslot">${sets.map((ps) => cell(tp, ps)).join('')}</span>`
    }).join('')
    const btn = !tIn ? `<button type="button" class="btn small" data-ladd-topic="${esc(tp.id)}" title="Adds every level set of this topic">Add topic</button>` : tMissing ? `<button type="button" class="btn small" data-ladd-topic="${esc(tp.id)}" title="Adds the tasks you do not have yet; your answers and gradings stay">Update topic</button>` : ''
    return `<li class="ltopic" id="lt-${esc(tp.id)}"><div class="lt-text"><span class="lt-title">${esc(tp.title)}</span><span class="lt-blurb">${esc(tp.blurb || '')}</span></div><div class="lt-levels">${levels}</div><div class="lt-act">${btn}</div></li>`
  }).join('')
  const covers = (lobby.covers || []).map((c) => `<li><span>${esc(c.item)}</span><span class="to">${c.topics.map((t) => `<a href="#lobby=${esc(lobby.id)}/${esc(t)}">${esc(lobby.topics.find((x) => x.id === t)?.title || t)}</a>`).join(', ')}</span></li>`).join('')
  body.innerHTML = `
    <a class="btn small ghost back-link" href="#lobbies" data-home>${ic('back')}All lobbies</a>
    <header class="lobby-head">
      <div class="lh-main"><span class="tile l" aria-hidden="true">${esc(glyphOf(lobby.id))}</span><div>
        <h2>${lobby.kind === 'purple' ? '<span class="ldot purple" aria-hidden="true"></span>' : ''}${esc(lobby.title)}</h2>
        <p class="muted">${meta.map(esc).join(' · ')}${lobby.kind === 'purple' ? ' · beyond high school, always drill' : ''}</p>
        ${inNb ? `<p class="lobby-prog">${esc(Lobbies.progressText(lp, { scored: true }))}</p>` : ''}
      </div></div>
      <div class="lobby-actions">${action}<a class="btn ghost" href="lobby/${esc(lobby.id)}" target="_blank" rel="noopener">Public page</a></div>
    </header>
    ${lobby.intro ? `<div class="lobby-intro" id="lobby-intro">${mini(lobby.intro)}</div><button type="button" class="link-btn intro-more" data-intro-more aria-expanded="false" aria-controls="lobby-intro">More about this lobby</button>` : ''}
    <div class="lt-legend" aria-hidden="true"><span></span><span class="lt-levels">${Lobbies.LEVEL_ORDER.map((lv) => `<span class="lslot">${esc(Lobbies.LEVELS[lv].name)}</span>`).join('')}</span><span></span></div>
    <ul class="ltopics">${rows}</ul>
    ${covers ? `<section class="lobby-covers"><h3>What this lobby covers</h3><ul>${covers}</ul></section>` : ''}`
  body.className = 'a-' + areaOf(lobby.id)
  typeset(body.querySelector('.lobby-intro') || body)
  renderCrumb()
}

let lobbyAdding = false
async function addFromLobby(id, opts = {}, { ask = true } = {}) {
  if (lobbyAdding) return
  let lobby
  try {
    lobby = await loadLobby(id)
  } catch (e) {
    return toast(`That lobby could not be loaded (${e.message}).`)
  }
  await flushSave()
  await loadTasks()
  const plan = Lobbies.addPlan(lobby, state.sets, state.tasks, opts)
  const tp = opts.topic ? lobby.topics.find((t) => t.id === opts.topic) : null
  if (opts.topic && !tp) return toast(`${lobby.title} has no topic “${opts.topic}”.`)
  const what = tp ? (opts.level ? plan[0]?.ps.name || tp.title : `${lobby.title} › ${tp.title}`) : lobby.title
  const todo = plan.filter((p) => p.missing.length)
  if (!todo.length) {
    toast(plan.length ? `${what} is already in your notebook.` : `${what} has no tasks yet.`)
    if (plan[0]?.set && opts.topic) openSetView(plan[0].set.id)
    return
  }
  const n = todo.reduce((a, p) => a + p.missing.length, 0)
  const fresh = todo.filter((p) => !p.set).length
  const update = todo.length - fresh
  const where = store === browserStore ? ' They stay in this browser; sign in with Google to keep them in your account.' : ''
  const msg = fresh && !update
    ? `Add ${what} to your notebook: ${plural(fresh, 'set', 'sets')} with ${plural(n, 'task', 'tasks')}?${where}`
    : `Add ${plural(n, 'task', 'tasks')} of ${what} that your notebook does not have yet${fresh ? ` (${plural(fresh, 'new set', 'new sets')})` : ''}? Your answers and gradings stay as they are.${where}`
  if (ask && !confirm(msg)) return
  lobbyAdding = true
  let made = 0
  let firstSet = null
  const touched = []
  try {
    for (const p of todo) {
      const set = p.set || (await store.createSet(p.create))
      firstSet = firstSet || set
      if (p.set) touched.push(p)
      for (const t of p.missing) {
        await store.create(Lobbies.taskBody(lobby, p.ps, t, set.id))
        made++
      }
    }
    // an updated set: the new tasks go to their place in the pack's order; tasks of the user's own stay where they are
    if (touched.length) {
      await loadTasks()
      for (const p of touched) {
        const set = state.sets.find((s) => s.id === p.set.id)
        if (!set) continue
        const order = Lobbies.mergedOrder(set.taskIds || [], (tid) => rowOf(tid)?.packRef, p.ps.tasks.map((t) => t.packRef))
        if (JSON.stringify(order) !== JSON.stringify(set.taskIds)) await store.setTasks(set.id, { order })
      }
    }
  } catch (e) {
    toast(`Stopped after ${plural(made, 'task', 'tasks')}: ${e.message}`)
  } finally {
    lobbyAdding = false
  }
  await loadTasks()
  driveChanged()
  if (made === n) toast(`Added ${plural(n, 'task', 'tasks')} of ${what}.`)
  if (state.lobbyView === id) renderLobbyView()
  else if (opts.topic && firstSet) openSetView(firstSet.id)
  else openLobby(id, opts.topic || null)
}

// ---------------------------------------------------------------- sort my tasks into lobbies
// Tasks made before the lobbies (or by hand) whose English statement matches a pack task get that task's packRef
// and move into its level set; answers, gradings and official scores stay with the task. A preview comes first,
// and Undo puts every task back in its old set and moves the sets made for it to the Trash.
const sortUi = { plan: null }
async function openSort() {
  const dlg = $('#sort-dialog')
  const body = $('#sort-body')
  const go = $('#sort-go')
  go.disabled = true
  go.textContent = 'Move'
  go.classList.remove('hidden')
  $('#sort-cancel').textContent = 'Cancel'
  // nothing to move (or the comparison failed): one Close button instead of Cancel and an idle Move
  const nothing = () => {
    go.classList.add('hidden')
    $('#sort-cancel').textContent = 'Close'
    $('#sort-cancel').focus()
  }
  body.innerHTML = '<p class="muted">Comparing your tasks with every lobby…</p>'
  dlg.classList.remove('hidden')
  let plan
  try {
    await flushSave()
    const list = await loadCatalog()
    const lobbies = await Promise.all(list.map((l) => loadLobby(l.id)))
    const ids = state.tasks.filter((t) => !t.packRef).map((t) => t.id)
    const full = []
    for (let i = 0; i < ids.length; i += 8) full.push(...(await Promise.all(ids.slice(i, i + 8).map((id) => store.get(id)))).filter(Boolean))
    plan = Lobbies.sortPlan(full, lobbies, state.sets)
  } catch (e) {
    body.innerHTML = `<div class="error-box">Could not compare: ${esc(e.message)}</div>`
    return nothing()
  }
  sortUi.plan = plan
  if (!plan.moves.length) {
    body.innerHTML = `<p>None of your tasks matches a lobby task, so nothing moves.</p><p class="muted">A task matches when its English statement is the same as a lobby task's (layout and spacing aside).</p>`
    return nothing()
  }
  const groups = new Map()
  for (const mv of plan.moves) {
    if (!groups.has(mv.key)) groups.set(mv.key, [])
    groups.get(mv.key).push(mv)
  }
  const rows = [...groups.values()]
    .map((g) => {
      const { lobby, topic, ps, set } = g[0]
      return `<li><div class="sort-to">${ldot(ps.level)}${esc(lobby.title)} › ${esc(topic.title)} › ${esc(Lobbies.levelShort(ps.level))}${set ? '' : ' <span class="muted small">(new set)</span>'}</div>
        <ul>${g.map((mv) => `<li>${esc(mv.task.title || 'Untitled task')}${mv.task.setId && setOf(mv.task) ? ` <span class="muted small">from “${esc(setOf(mv.task).title || 'Untitled set')}”</span>` : ''}</li>`).join('')}</ul></li>`
    })
    .join('')
  body.innerHTML = `<p>${plural(plan.moves.length, 'task matches a lobby task', 'tasks match lobby tasks')} and will move into ${plural(groups.size, 'level set', 'level sets')}. Answers, gradings and official scores stay with each task.</p>
    <ul class="sort-list">${rows}</ul>
    <p class="muted small">${plan.unmatched.length ? `${plural(plan.unmatched.length, 'task matches', 'tasks match')} nothing and ${plan.unmatched.length === 1 ? 'stays' : 'stay'} where ${plan.unmatched.length === 1 ? 'it is' : 'they are'}, under Other sets. ` : ''}You can undo the move right after.</p>`
  go.textContent = `Move ${plural(plan.moves.length, 'task', 'tasks')}`
  go.disabled = false
  go.focus()
}
const closeSort = () => {
  $('#sort-dialog').classList.add('hidden')
  sortUi.plan = null
}
async function runSort() {
  const plan = sortUi.plan
  if (!plan?.moves.length) return
  $('#sort-go').disabled = true
  $('#sort-go').textContent = 'Moving…'
  const snap = membershipSnapshot()
  const made = []
  const linked = []
  let moved = 0
  try {
    const groups = new Map()
    for (const mv of plan.moves) {
      if (!groups.has(mv.key)) groups.set(mv.key, [])
      groups.get(mv.key).push(mv)
    }
    for (const g of groups.values()) {
      const { lobby, topic, ps } = g[0]
      let set = Lobbies.findNotebookSet(state.sets, g[0].key)
      if (!set) {
        set = await store.createSet(Lobbies.setFields(lobby, topic, ps))
        made.push(set.id)
      }
      for (const mv of g) {
        await store.update(mv.task.id, { packRef: mv.packRef })
        linked.push(mv.task.id)
      }
      await store.setTasks(set.id, { add: g.map((mv) => mv.task.id) })
      moved += g.length
      await loadTasks()
      const fresh = state.sets.find((s) => s.id === set.id)
      if (fresh) {
        const order = Lobbies.mergedOrder(fresh.taskIds || [], (tid) => rowOf(tid)?.packRef, ps.tasks.map((t) => t.packRef))
        if (JSON.stringify(order) !== JSON.stringify(fresh.taskIds)) await store.setTasks(set.id, { order })
      }
    }
  } catch (e) {
    toast(`Stopped after ${plural(moved, 'task', 'tasks')}: ${e.message}`)
  }
  closeSort()
  await loadTasks()
  driveChanged()
  const undo = async () => {
    await restoreMembership(snap)
    for (const id of linked) await store.update(id, { packRef: null })
    for (const id of made) await store.removeSet(id) // to the Trash; their tasks are back in their old sets
    await loadTasks()
    driveChanged()
  }
  toast(`Moved ${plural(moved, 'task', 'tasks')} into lobby sets.`, undo)
}
// on the start screen: how many tasks are outside the lobbies (only when some are)
function renderSortOffer() {
  const n = state.tasks.filter((t) => !t.packRef && spaceOf(t.subject) === 'math').length
  $('#sort-offer').classList.toggle('hidden', !n)
  if (n) $('#sort-offer-text').textContent = `${plural(n, 'of your tasks is', 'of your tasks are')} outside the lobbies. Some may match a lobby task.`
}

// desqlab.com/?lobby=<id>[&topic=<id>] (the public pages' buttons) offers to add it once the notebook has loaded;
// the old ?pack=algebra-1 is the lobby algebra-1
async function lobbyFromUrl() {
  const u = new URL(location.href)
  const id = u.searchParams.get('lobby') || u.searchParams.get('pack')
  if (!id) return
  const topic = u.searchParams.get('topic')
  for (const k of ['lobby', 'pack', 'topic']) u.searchParams.delete(k)
  history.replaceState(null, '', u.pathname + u.search + u.hash)
  if (!/^[a-z0-9-]+$/.test(id) || (topic && !/^[a-z0-9-]+$/.test(topic))) return
  await openLobby(id, topic)
  await addFromLobby(id, topic ? { topic } : {})
}

async function newSet() {
  await flushSave()
  const subject = state.filter !== 'All' ? state.filter : SPACES[state.space].defaultSubject
  const set = await store.createSet({ title: 'Untitled set', subject, course: state.course || '' })
  await loadTasks()
  driveChanged()
  await openSetView(set.id, { focusTitle: true })
}

// the lobby tree in the sidebar: a lobby, topic or lobby set is open when the user opened it, or when it holds what is
// open now and the user has not folded it
const treeOpen = (key, current) => state.collapsed.has('open:' + key) || (current && !state.collapsed.has('shut:' + key))
function toggleTree(key, open) {
  state.collapsed.delete(open ? 'open:' + key : 'shut:' + key)
  state.collapsed.add(open ? 'shut:' + key : 'open:' + key)
  try {
    localStorage.setItem('desq-collapsed', JSON.stringify([...state.collapsed]))
  } catch {}
  renderList()
}
function toggleCollapse(id) {
  if (state.collapsed.has(id)) state.collapsed.delete(id)
  else state.collapsed.add(id)
  try {
    localStorage.setItem('desq-collapsed', JSON.stringify([...state.collapsed]))
  } catch {}
  renderList()
}

// Alt+↑/↓: a task one place up or down in its set. Presses close together are undone as one.
let moveUndo = null
async function moveInSet(id, delta) {
  const set = setOf(rowOf(id))
  if (!set) return
  const order = [...set.taskIds]
  const i = order.indexOf(id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= order.length) return
  const now = Date.now()
  const chained = moveUndo && moveUndo.setId === set.id && now - moveUndo.at < 3000 && toastUndo === moveUndo.undo
  const before = chained ? moveUndo.order : [...order]
  order.splice(i, 1)
  order.splice(j, 0, id)
  Object.assign(set, { taskIds: order }) // at once, so repeated presses add up
  renderList()
  if (state.setView) renderSetView()
  renderSetNav()
  const undo = async () => {
    moveUndo = null
    const cur = state.sets.find((s) => s.id === set.id)?.taskIds || []
    const back = [...before.filter((x) => cur.includes(x)), ...cur.filter((x) => !before.includes(x))]
    await store.setTasks(set.id, { order: back })
    await loadTasks()
    driveChanged()
  }
  moveUndo = { setId: set.id, order: before, at: now, undo }
  const moved = JSON.stringify(order) !== JSON.stringify(before)
  if (moved) toast(`Moved “${rowOf(id)?.title || 'Untitled task'}” ${delta < 0 ? 'up' : 'down'}.`, undo)
  else toast('Back in the original order.')
  try {
    Object.assign(set, await store.setTasks(set.id, { order }))
    driveChanged()
  } catch (e) {
    moveUndo = null
    toast('Could not move the task: ' + e.message)
    await loadTasks()
  }
}

// ---- drag and drop in the sidebar: onto a set (adds it), between a set's tasks (reorders), onto "Not in a set"
let dragIds = null
function dropTarget(e) {
  const li = e.target.closest('#task-list li')
  if (!li) return null
  if (li.classList.contains('set-head')) return { kind: 'into', setId: li.dataset.set, li }
  if (li.classList.contains('set-empty')) return { kind: 'into', setId: li.dataset.inSet, li }
  if (li.dataset.inSet && li.dataset.id) {
    const r = li.getBoundingClientRect()
    return { kind: 'at', setId: li.dataset.inSet, id: li.dataset.id, after: e.clientY > r.top + r.height / 2, li }
  }
  if (li.dataset.loose) return { kind: 'out', li }
  return null
}
function clearDropMarks() {
  $('#task-list').querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-into'))
}
async function dropTasks(target, ids) {
  if (target.kind === 'out') {
    const inSets = ids.filter((id) => rowOf(id)?.setId)
    if (inSets.length) await changeMembership(`Took ${plural(inSets.length, 'task', 'tasks')} out of the set.`, () => ungroup(inSets))
    return
  }
  const set = state.sets.find((s) => s.id === target.setId)
  if (!set) return
  const newcomers = ids.filter((id) => !set.taskIds.includes(id))
  if (target.kind === 'into') {
    if (newcomers.length) await changeMembership(`Added ${plural(newcomers.length, 'task', 'tasks')} to “${set.title}”.`, () => store.setTasks(set.id, { add: newcomers }))
    return
  }
  const order = set.taskIds.filter((id) => !ids.includes(id))
  let at = order.indexOf(target.id)
  if (at < 0) at = order.length
  else if (target.after) at++
  order.splice(at, 0, ...ids)
  const msg = newcomers.length ? `Added ${plural(newcomers.length, 'task', 'tasks')} to “${set.title}”.` : ''
  await changeMembership(msg, () => store.setTasks(set.id, { add: newcomers, order }))
}
function bindDrag() {
  const list = $('#task-list')
  list.addEventListener('dragstart', (e) => {
    const li = e.target.closest('li[data-id]')
    if (!li) return
    dragIds = state.selected.has(li.dataset.id) ? orderedSelection() : [li.dataset.id]
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', dragIds.join(','))
    li.classList.add('dragging')
  })
  list.addEventListener('dragend', () => {
    dragIds = null
    clearDropMarks()
    list.querySelectorAll('.dragging').forEach((el) => el.classList.remove('dragging'))
  })
  list.addEventListener('dragover', (e) => {
    if (!dragIds) return
    const t = dropTarget(e)
    clearDropMarks()
    if (!t) return
    e.preventDefault()
    t.li.classList.add(t.kind === 'at' ? (t.after ? 'drop-after' : 'drop-before') : 'drop-into')
  })
  list.addEventListener('dragleave', (e) => {
    if (!list.contains(e.relatedTarget)) clearDropMarks()
  })
  list.addEventListener('drop', async (e) => {
    if (!dragIds) return
    e.preventDefault()
    const t = dropTarget(e)
    const ids = dragIds
    dragIds = null
    clearDropMarks()
    if (t) await dropTasks(t, ids)
  })
}

// ---- the set view
const VIEWS = { empty: '#empty', task: '#editor-view', set: '#set-view', trash: '#trash-view', search: '#search-view', review: '#review-view', progress: '#progress-view', lobby: '#lobby-view', lobbies: '#lobbies-view', exams: '#exams-view', connect: '#connect-view', settings: '#settings-view', about: '#about-view', guide: '#guide-view' }
function showView(name) {
  // leaving a set with an edit not handed over yet (its fields are about to show another set or go away)
  if (setSaveTimer && state.setView) saveSet()
  for (const [v, sel] of Object.entries(VIEWS)) $(sel).classList.toggle('hidden', v !== name)
  $('#results').classList.toggle('hidden', name !== 'task')
  if (name !== 'set') state.setView = null
  if (name !== 'lobby') state.lobbyView = null
  state.view = name
  state.progressView = name === 'progress'
  state.trashView = name === 'trash'
  state.searchView = name === 'search'
  state.reviewView = name === 'review'
  state.lobbiesView = name === 'lobbies'
  state.examsView = name === 'exams'
  if (name === 'task') setPhoneTab('answer')
  else delete document.body.dataset.ptab
  if (name === 'empty') renderHome()
  if (name !== 'task') {
    clearHighlights()
    clearStepBadges()
  }
  renderNav()
  renderCrumb()
}
// a simple page (lobbies, exams, connections, settings, about): leaves the open task or set first
async function openPage(name, hash) {
  await flushSave()
  saveScroll()
  captureEdits()
  state.current = null
  state.dirty = false
  renderConflict()
  showView(name)
  if (location.hash.slice(1) !== hash) location.hash = hash
  renderList()
  if (isPhone()) setSidebar(false)
  restoreScroll(null)
}
const openLobbies = async () => {
  await openPage('lobbies', 'lobbies')
  renderLobbies()
}
const openExams = async () => {
  await openPage('exams', 'exams')
  renderExams()
}
const openConnections = async () => {
  await openPage('connect', 'connections')
  renderConnections()
}
const openSettings = async () => {
  await openPage('settings', 'settings')
  renderSettings()
}
const openAbout = async () => {
  await openPage('about', 'about')
  renderAbout()
}
// the sidebar's nav and the phone tab bar mark where you are
function renderNav() {
  const v = state.view
  const here = { empty: 'home', lobbies: 'lobbies', lobby: 'lobbies', review: 'review', progress: 'progress', exams: 'exams', connect: 'connections', settings: 'settings', about: 'about', guide: 'guide' }[v] || ''
  document.querySelectorAll('#sidebar [data-nav]').forEach((a) => {
    const on = a.dataset.nav === here || (a.dataset.nav === 'formulas' && formulasOpen())
    a.classList.toggle('on', on)
    if (a.tagName === 'A') on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')
  })
  document.querySelectorAll('#tabbar [data-tb]').forEach((a) => a.classList.toggle('on', a.dataset.tb === here))
}
// the header's breadcrumb: where the open view sits
function renderCrumb() {
  const el = $('#crumb')
  const link = (href, text, attrs = '') => `<a href="${href}"${attrs}>${esc(text)}</a>`
  const sep = '<span class="sep" aria-hidden="true">›</span>'
  const v = state.view
  let parts = []
  if (v === 'empty') parts = [`<span>${state.member ? 'Today' : 'Start'}</span>`]
  else if (v === 'lobbies') parts = ['<span>Lobbies</span>']
  else if (v === 'lobby') parts = [link('#lobbies', 'Lobbies'), `<span>${esc(lobbyTitle(state.lobbyView))}</span>`]
  else if (v === 'set') {
    const set = state.sets.find((s) => s.id === state.setView)
    parts = set?.lobby ? [link('#lobbies', 'Lobbies'), link(`#lobby=${set.lobby}`, lobbyTitle(set.lobby)), `<span>${esc(set.title || 'Untitled set')}</span>`] : [`<span>${esc(set?.title || 'Set')}</span>`]
  } else if (v === 'task') {
    const t = state.current
    const set = t ? setOf(rowOf(t.id) || t) : null
    if (set?.lobby) parts = [link(`#lobby=${set.lobby}`, lobbyTitle(set.lobby)), link(`#lobby=${set.lobby}/${set.topic}`, topicTitle(set.lobby, set.topic)), `<span>${esc(Lobbies.levelShort(set.level) + (set.setNo > 1 ? ` · set ${set.setNo}` : ''))}</span>`]
    else if (set) parts = [link(`#set=${set.id}`, set.title || 'Untitled set'), `<span>${esc(t.title || 'Untitled task')}</span>`]
    else parts = [`<span>${state.member ? 'Notebook' : 'This browser'}</span>`, `<span>${esc(t?.title || 'Untitled task')}</span>`]
  } else {
    const names = { review: 'Review', progress: 'Progress', search: 'Search', trash: 'Trash', exams: 'Exams', connect: 'Connections', settings: 'Settings', about: 'How it works', guide: 'Find your way' }
    parts = [`<span>${names[v] || ''}</span>`]
  }
  el.innerHTML = parts.join(sep)
}

async function openSetView(id, { focusTitle = false } = {}) {
  await flushSave()
  const set = state.sets.find((s) => s.id === id)
  if (!set) return
  saveScroll()
  captureEdits()
  state.current = null
  state.dirty = false
  renderConflict()
  showView('set')
  state.setView = id
  $('#set-title').value = set.title || ''
  $('#set-course').value = set.course || ''
  $('#set-subject').value = set.subject || 'Mathematics (long)'
  $('#set-mode').value = set.mode || 'practice'
  $('#set-time').value = set.timeLimitMin ?? ''
  $('#set-purple').checked = set.tier === 'purple'
  $('#set-description').value = set.description || ''
  $('#set-save-state').textContent = ''
  renderSetView()
  location.hash = 'set=' + id
  renderList()
  renderCrumb()
  if (isPhone()) setSidebar(false)
  restoreScroll('set:' + id)
  if (focusTitle) $('#set-title').select()
}

function renderSetView() {
  const set = state.sets.find((s) => s.id === state.setView)
  if (!set) return closeTask()
  const crumbs = $('#set-crumbs')
  crumbs.classList.toggle('hidden', !Lobbies.setKey(set))
  if (Lobbies.setKey(set)) crumbs.innerHTML = lobbyCrumbs(set, { home: true }) + `<span aria-current="page">${ldot(set.level)}${esc(Lobbies.levelShort(set.level))}</span>`
  const purple = set.tier === 'purple'
  $('#set-view').classList.toggle('purple', purple)
  // the set's area: its glyph tile and the strip over its head (a set outside the lobbies has none)
  const area = areaOf(set.lobby)
  $('#set-view .set-head-box').className = `task-head set-head-box a-${area}`
  $('#set-tile').textContent = set.lobby ? glyphOf(set.lobby) : AREA_GLYPH.none
  $('#set-tile').className = `tile l a-${area}`
  $('#set-mode').querySelector('option[value="exam"]').disabled = purple
  $('#set-mode').title = purple ? 'University-level sets are always practice' : ''
  $('#set-time-wrap').classList.toggle('hidden', set.mode !== 'exam')
  const st = setStats(set)
  const hide = hideScores(set)
  $('#set-rows').innerHTML =
    st.tasks
      .map((t, i) => {
        const [cls, label] = statusOf(t, set)
        const show = !hide && t.lastScore != null
        const pct = show ? Math.round((100 * t.lastScore) / (t.maxPoints || 12)) : 0
        return `<tr data-id="${t.id}" tabindex="0">
          <td class="num">${i + 1}</td>
          <td>${Sets.effectiveMode(t, set) === 'scored' ? LOCK : ''}${esc(t.title)}${t.partCount ? `<span class="parts-badge">${t.partCount} parts</span>` : ''}</td>
          <td class="num">${t.maxPoints ?? ''}</td>
          <td class="num">${show ? t.lastScore : '–'}</td>
          <td><span class="status ${cls}">${label}</span></td>
          <td class="bar-col"><div class="mini-bar"><div style="width:${pct}%"></div></div></td>
        </tr>`
      })
      .join('') ||
    '<tr><td colspan="6" class="muted">No tasks in this set yet. “Add task to set” makes one here; tasks can also be dragged onto the set in the sidebar.</td></tr>'
  const pct = st.max ? Math.round((100 * st.points) / st.max) : 0
  $('#set-total').innerHTML = st.tasks.length
    ? `<tr><td></td><td>Total</td><td class="num">${st.max}</td><td class="num">${hide ? '–' : st.points}</td>
        <td>${hide ? 'Hidden until the exam is submitted' : `${pct}%<span class="tot-more"> of all points</span> · ${st.graded.length}/${st.tasks.length} graded${st.avg != null ? `<span class="tot-more">, avg ${st.avg}%</span>` : ''}`}</td>
        <td class="bar-col"><div class="mini-bar"><div style="width:${hide ? 0 : pct}%"></div></div></td></tr>`
    : ''
  renderExamPanel(set)
  $('#grade-set').classList.toggle('hidden', set.mode === 'exam')
  renderSetGrading()
}
// ---------------------------------------------------------------- exam mode
// A set with mode "exam": "Start exam" starts a timer (the set's time limit, default 360 min) in the top bar. Step
// checks are off unless allowed at the start, and nothing is graded until "Submit exam" (or the time is up). Then
// every task is graded in one go, and the first grading of each is its official score. The result page shows the
// total and the strongest and weakest tasks in the graders' own words; the table below it has the points per task.
const exam = { timer: null, submitting: false, retryAt: 0, warned: null, grading: null, resultKey: null, result: null }

const fmtMinutes = (min) => {
  const h = Math.floor(min / 60)
  const m = min % 60
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`
}
const fmtClock = (d) => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const fmtLeft = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
const examOn = (set) => ['running', 'timeup'].includes(Sets.examPhase(set))
const runningExam = () => state.sets.find(examOn)
function replaceSet(next) {
  const i = state.sets.findIndex((s) => s.id === next.id)
  if (i >= 0) state.sets[i] = next
  else state.sets.push(next)
}

function renderExamPanel(set) {
  const host = $('#set-exam')
  const phase = Sets.examPhase(set)
  const on = examOn(set)
  for (const id of ['#set-mode', '#set-time', '#set-purple']) $(id).disabled = on
  if (phase === 'none') {
    host.innerHTML = ''
    return
  }
  const n = (set.taskIds || []).length
  if (phase === 'ready') {
    const max = tasksOf(set).reduce((a, t) => a + (Number(t.maxPoints) || 0), 0)
    host.innerHTML = `<div class="exam-box">
      <p><strong>Exam mode.</strong> ${n} ${n === 1 ? 'task' : 'tasks'}, ${max} points, ${fmtMinutes(Sets.examMinutes(set))}. The results stay hidden until you submit the exam; then every task is graded, and those gradings are the official scores.</p>
      <div class="exam-actions">
        <button class="btn primary" id="exam-start"${n ? '' : ' disabled'}>Start exam</button>
        <label class="hint"><input type="checkbox" id="exam-allow-checks" /> Allow step checks during the exam (the real exam has none)</label>
      </div>
    </div>`
    return
  }
  if (on) {
    host.innerHTML = `<div class="exam-box running">
      <p><strong>Exam in progress.</strong> Started ${fmtClock(set.exam.startedAt)}, ends ${fmtClock(Sets.examEndsAt(set))}. Step checks are ${set.exam.allowChecks ? 'on' : 'off'}.</p>
      <div class="exam-actions">
        <span class="exam-left" data-exam-left></span>
        <button class="btn primary" id="exam-submit">Submit exam</button>
        <button class="btn ghost" id="exam-cancel">Cancel exam</button>
      </div>
    </div>`
    tickExam()
    return
  }
  if (exam.grading?.setId === set.id) return renderExamProgress()
  renderExamResult(set)
}

function renderExamProgress() {
  const g = exam.grading
  if (!g) return
  const pct = g.total ? Math.round((100 * g.done) / g.total) : 0
  const text = g.done < g.total ? `Graded ${g.done} of ${g.total}, ${GRADE_PARALLEL} at a time…` : 'Finishing…'
  if (state.setView === g.setId) {
    $('#set-exam').innerHTML = `<div class="exam-box"><p><strong>Grading the exam.</strong> ${text}</p><div class="exam-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${g.total}" aria-valuenow="${g.done}"><div style="--p:${pct / 100}"></div></div></div>`
  }
  tickExam()
}

async function renderExamResult(set) {
  const host = $('#set-exam')
  const key = set.id + ':' + set.taskIds.map((id) => rowOf(id)?.updatedAt || '').join(',')
  if (exam.resultKey !== key) {
    exam.resultKey = key
    exam.result = null
    host.innerHTML = '<div class="exam-box"><p class="muted">Loading the result…</p></div>'
    const tasks = (await Promise.all(set.taskIds.map((id) => store.get(id).catch(() => null)))).filter(Boolean)
    if (exam.resultKey !== key) return
    exam.result = Sets.examResult(tasks)
  }
  if (state.setView !== set.id || !exam.result) return
  const r = exam.result
  const took = Math.round((Date.parse(set.exam.submittedAt) - Date.parse(set.exam.startedAt)) / 60000)
  const item = (x, note) => `<li><a href="#${x.id}" data-open="${x.id}">${x.n}. ${esc(x.title)}</a> <span class="pts">${x.points}/${x.max}</span>${note ? `<div class="note">${richText(note)}</div>` : ''}</li>`
  host.innerHTML = `<div class="exam-result">
    <h2>Exam result</h2>
    <div class="exam-total"><span class="num">${r.points}</span><span class="den">/ ${r.max}</span><span class="pct">${r.pct}%</span></div>
    <p class="muted">Submitted ${fmtDate(set.exam.submittedAt)}${took > 0 ? ` after ${fmtMinutes(took)}` : ''} · ${r.graded} of ${r.total} ${r.total === 1 ? 'task' : 'tasks'} graded</p>
    ${r.graded < r.total ? `<div class="exam-missing">${r.total - r.graded} ${r.total - r.graded === 1 ? 'task is' : 'tasks are'} not graded yet. <button class="btn" id="exam-grade-rest">Grade ${r.total - r.graded === 1 ? 'it' : 'them'} now</button></div>` : ''}
    ${r.strongest.length || r.weakest.length ? `<div class="exam-cols">
      <div><h3>Strongest</h3><ul class="plain">${r.strongest.map((x) => item(x, x.note)).join('') || '<li class="muted">None</li>'}</ul></div>
      <div><h3>Weakest</h3><ul class="plain">${r.weakest.map((x) => item(x, x.note)).join('') || '<li class="muted">None: every task has full points.</li>'}</ul></div>
    </div>` : ''}
    ${r.issues.length ? `<h3>Where points went</h3><p class="exam-issues">${r.issues.map((i) => `${esc(i.label)} ${i.major + i.minor}${i.major ? ` <span class="muted">(${i.major} major)</span>` : ''}`).join(' · ')}</p>` : ''}
    <p class="muted small">Points per task are in the table below. Open a task to read its official grading.</p>
  </div>`
}

// the top bar: the running exam's timer, or the progress of its grading
function tickExam() {
  const bar = $('#topbar')
  const g = exam.grading
  if (g) {
    bar.dataset.mode = 'grading'
    bar.innerHTML = `<span class="timer">${ic('grade')}Grading<span class="tl"> the exam</span>: ${Math.min(g.done + 1, g.total)} of ${g.total}</span>`
    return
  }
  const set = runningExam()
  if (!set) {
    if (bar.dataset.mode) {
      bar.innerHTML = ''
      delete bar.dataset.mode
    }
    clearInterval(exam.timer)
    exam.timer = null
    return
  }
  if (!exam.timer) exam.timer = setInterval(tickExam, 1000)
  const left = Sets.examEndsAt(set) - Date.now()
  if (left <= 0) {
    bar.dataset.mode = 'timeup'
    bar.innerHTML = '<span class="timer low">Time is up<span class="tl">: submitting the exam…</span></span>'
    if (!exam.submitting && Date.now() >= exam.retryAt) submitExam(set.id, { auto: true })
    return
  }
  if (bar.dataset.mode !== 'running:' + set.id) {
    bar.dataset.mode = 'running:' + set.id
    bar.innerHTML = `<span class="timer" role="timer">${ic('timer')}<span class="tt"></span><span class="tl"> left</span></span><a href="#set=${set.id}" class="exam-name" data-open-set="${set.id}">${esc(set.title)}</a><button type="button" class="btn" data-submit-exam="${set.id}">Submit<span class="tl">&nbsp;exam</span></button>`
  }
  const txt = fmtLeft(left) + ' left'
  const tm = bar.querySelector('.timer')
  tm.querySelector('.tt').textContent = fmtLeft(left)
  tm.classList.toggle('low', left < 10 * 60000)
  document.querySelectorAll('[data-exam-left]').forEach((el) => (el.textContent = txt))
  if (left < 10 * 60000 && exam.warned !== set.id) {
    exam.warned = set.id
    toast('10 minutes left in the exam.')
  }
}

async function startExam() {
  const set = state.sets.find((s) => s.id === state.setView)
  if (!set || !set.taskIds.length) return
  if (setSaveTimer) await saveSet()
  const s = state.sets.find((x) => x.id === set.id)
  const allowChecks = $('#exam-allow-checks')?.checked === true
  if (!confirm(`Start the exam? The timer runs for ${fmtMinutes(Sets.examMinutes(s))}.`)) return
  try {
    const next = await store.updateSet(s.id, { exam: { startedAt: new Date().toISOString(), minutes: Sets.examMinutes(s), allowChecks } })
    replaceSet(next)
    exam.warned = null
    renderList()
    tickExam()
    driveChanged()
    await openTask(next.taskIds[0])
  } catch (e) {
    toast('Could not start the exam: ' + e.message)
  }
}

async function cancelExam() {
  const set = state.sets.find((s) => s.id === state.setView)
  if (!set || !confirm('Cancel the exam? Nothing is graded and the timer stops. Your answers stay.')) return
  try {
    replaceSet(await store.updateSet(set.id, { exam: null }))
    renderSetView()
    renderList()
    tickExam()
    driveChanged()
  } catch (e) {
    toast('Could not cancel the exam: ' + e.message)
  }
}

async function submitExam(setId, { auto = false } = {}) {
  const set = state.sets.find((s) => s.id === setId)
  if (exam.submitting || !set || !examOn(set)) return
  if (!auto && !confirm('Submit the exam? Every task is graded now, and these gradings are the official scores.')) return
  exam.submitting = true
  try {
    await flushSave()
    const next = await store.updateSet(set.id, { exam: { ...set.exam, submittedAt: new Date().toISOString() } })
    replaceSet(next)
    if (auto) toast('Time is up: the exam was submitted.')
    await gradeExam(next)
  } catch (e) {
    exam.retryAt = Date.now() + 30000
    toast('Could not submit the exam: ' + e.message)
  } finally {
    exam.submitting = false
  }
}

// grades every task of a submitted exam that has no official grading yet (all of them, or the rest after an
// interruption); each grading is the task's official score
async function gradeExam(set) {
  const ids = [...set.taskIds]
  exam.grading = { setId: set.id, done: 0, total: ids.length, title: '', failed: [] }
  await openSetView(set.id)
  renderList()
  await pool(ids, GRADE_PARALLEL, async (id) => {
    try {
      const t = await store.get(id)
      exam.grading.title = t.title
      renderExamProgress()
      if (!t.officialGrade) await gradeStored(t, set)
    } catch (e) {
      exam.grading.failed.push({ id, error: e.message })
    }
    exam.grading.done++
    renderExamProgress()
  })
  const { failed } = exam.grading
  exam.grading = null
  exam.resultKey = null
  await loadTasks()
  tickExam()
  driveChanged()
  if (failed.length) toast(`${failed.length} ${failed.length === 1 ? 'task' : 'tasks'} could not be graded: ${failed[0].error}`)
}

// the grade request for a task as stored (the exam) or as in the editor (state)
function gradeRequest(src) {
  const parts = src.parts?.length ? src.parts : null
  const extra = { lang: state.lang === 'fi' ? 'fi' : 'en' }
  if (parts) extra.parts = parts.map((p) => ({ id: p.id, items: extractItems(p.answerHtml), promptItems: extractItems(p.promptHtml || p.promptHtmlFi) }))
  return { items: parts ? [] : extractItems(src.answerHtml), promptItems: extractItems(src.promptHtml || src.promptHtmlFi), extra }
}
async function gradeStored(t, set) {
  // the grader gets a step check: while checks are held the cloud and the browser notebook make it themselves
  if (!(Sets.checksLocked(t, set) && (isCloud() || store === browserStore))) {
    const lists = t.parts?.length ? t.parts.map((p) => [extractItems(p.answerHtml), p.id]) : [[extractItems(t.answerHtml)]]
    for (const [items, partId] of lists) if (items.some((i) => i.kind === 'math')) await store.check(t.id, items, partId)
  }
  const { items, promptItems, extra } = gradeRequest(t)
  return store.grade(t.id, items, promptItems, extra)
}

// runs fn over items with at most n at a time (gradings run in parallel; each one is a normal single-task grading)
async function pool(items, n, fn) {
  const queue = [...items]
  const worker = async () => {
    while (queue.length) await fn(queue.shift())
  }
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, worker))
}
const GRADE_PARALLEL = 3

// ---------------------------------------------------------------- grading a whole set
// "Grade answered" in a practice set: every task with an answer that is new or changed since its last grading is
// graded, three at a time. Each grading is exactly what the Grade button does for one task (same grader, same
// marking guidelines, same step check first), so grading a set is only faster, never coarser.
const setGrading = { run: null }
const answerIn = (html) => Boolean(String(html || '').replace(/<[^>]*>/g, '').trim()) || /<img/i.test(String(html || ''))
function answeredTask(t) {
  return t.parts?.length ? t.parts.some((p) => answerIn(p.answerHtml)) : answerIn(t.answerHtml)
}
function changedSinceGrading(t) {
  const last = (t.gradings || []).at(-1)
  if (!last) return true
  if (t.parts?.length) {
    const snaps = new Map((last.partSnapshots || []).map((x) => [x.id, x.answerHtml || '']))
    return t.parts.some((p) => (p.answerHtml || '') !== (snaps.get(p.id) ?? ''))
  }
  return (t.answerHtml || '') !== (last.answerSnapshot || '')
}
function renderSetGrading() {
  const r = setGrading.run
  const btn = $('#grade-set')
  if (!btn) return
  btn.disabled = Boolean(r)
  btn.textContent = r ? `Grading ${r.done}/${r.total}…` : 'Grade answered'
}
async function gradeSet(setId) {
  const set = state.sets.find((s) => s.id === setId)
  if (!set || setGrading.run) return
  if (!state.config?.hasApiKey) return toast('Grading needs the Claude API key on the server.')
  if (set.mode === 'exam' || Sets.gradingWaits(set)) return toast('An exam set is graded when the exam is submitted.')
  await flushSave()
  const tasks = (await Promise.all((set.taskIds || []).map((id) => store.get(id).catch(() => null)))).filter(Boolean)
  const todo = tasks.filter((t) => answeredTask(t) && changedSinceGrading(t) && !gradingNow.has(t.id))
  if (!todo.length) return toast('Nothing new to grade: every answered task in this set is graded for its current answer.')
  const official = todo.filter((t) => Sets.effectiveMode(t, set) === 'scored' && !t.officialGrade)
  const msg =
    `Grade ${plural(todo.length, 'task', 'tasks')} with a new or changed answer, ${GRADE_PARALLEL} at a time?` +
    (official.length ? `\n\n${plural(official.length, 'scored task', 'scored tasks')}: this grading is the official score and can't be redone.` : '')
  if (!confirm(msg)) return
  const run = (setGrading.run = { setId, done: 0, total: todo.length, points: 0, max: 0, failed: [] })
  for (const t of todo) gradingNow.set(t.id, { title: t.title || 'Untitled task' })
  renderSetGrading()
  renderList()
  if (openCopy(state.current?.id) && gradingNow.has(state.current.id)) updateCheckButtons()
  await pool(todo, GRADE_PARALLEL, async (t) => {
    try {
      const { after, ...entry } = await gradeStored(t, set)
      run.points += Number(after?.officialGrade?.points ?? entry.result.points) || 0
      run.max += Number(entry.result.max_points) || 0
      const row = rowOf(t.id)
      if (row) {
        row.lastScore = after?.officialGrade ? after.officialGrade.points : entry.result.points
        row.officialPoints = after?.officialGrade?.points
        row.gradedAt = entry.at
      }
      const open = openCopy(t.id)
      if (open) {
        if (!(open.gradings || []).some((g) => (entry.id && g.id === entry.id) || g.at === entry.at)) open.gradings = [...(open.gradings || []), entry]
        if (after) {
          open.officialGrade = after.officialGrade || undefined
          if (after.lastCheck) open.lastCheck = after.lastCheck
          renderSteps(open.lastCheck)
          renderScoreLine()
          renderModeSelect()
        }
        renderGrade(entry)
        renderHistory()
      }
    } catch (e) {
      run.failed.push({ id: t.id, title: t.title, error: e.message })
    } finally {
      gradingNow.delete(t.id)
      run.done++
      renderSetGrading()
      renderList()
      if (state.setView === setId) renderSetView()
    }
  })
  setGrading.run = null
  renderSetGrading()
  updateCheckButtons()
  await loadTasks()
  if (state.setView === setId) renderSetView()
  driveChanged()
  const graded = run.total - run.failed.length
  toast(
    `Graded ${plural(graded, 'task', 'tasks')}: ${run.points}/${run.max}` +
      (run.failed.length ? ` · ${run.failed.length} failed (${run.failed[0].title}: ${run.failed[0].error})` : ''),
  )
}

function bindExam() {
  $('#set-exam').addEventListener('click', (e) => {
    const b = e.target.closest('button, a[data-open]')
    if (!b) return
    if (b.dataset.open) {
      e.preventDefault()
      return openTask(b.dataset.open)
    }
    const set = state.sets.find((s) => s.id === state.setView)
    if (b.id === 'exam-start') startExam()
    else if (b.id === 'exam-submit' && set) submitExam(set.id)
    else if (b.id === 'exam-cancel') cancelExam()
    else if (b.id === 'exam-grade-rest' && set && !exam.grading) gradeExam(set)
  })
  $('#topbar').addEventListener('click', (e) => {
    const sub = e.target.closest('[data-submit-exam]')
    if (sub) return submitExam(sub.dataset.submitExam)
    const open = e.target.closest('[data-open-set]')
    if (open) {
      e.preventDefault()
      openSetView(open.dataset.openSet)
    }
  })
}

let setSaveTimer = null
function scheduleSetSave() {
  $('#set-save-state').textContent = 'Editing…'
  clearTimeout(setSaveTimer)
  setSaveTimer = setTimeout(saveSet, 600)
}
async function saveSet() {
  clearTimeout(setSaveTimer)
  setSaveTimer = null
  const id = state.setView
  if (!id) return
  const purple = $('#set-purple').checked
  if (purple) $('#set-mode').value = 'practice'
  const body = {
    title: $('#set-title').value.trim() || 'Untitled set',
    course: $('#set-course').value.trim(),
    subject: $('#set-subject').value,
    mode: $('#set-mode').value,
    timeLimitMin: $('#set-time').value,
    tier: purple ? 'purple' : '',
    description: $('#set-description').value,
  }
  const set = state.sets.find((s) => s.id === id)
  if (set) Object.assign(set, body, { timeLimitMin: Number(body.timeLimitMin) || set.timeLimitMin })
  renderList()
  await queueSave('set', id, body, { base: set?.updatedAt, title: body.title })
  const mine = saves.pending.get(`set:${id}`)
  if (mine && state.setView === id) $('#set-save-state').textContent = saves.offline ? 'Offline: changes kept' : mine.gone ? 'Deleted elsewhere' : 'Not saved yet'
}

async function deleteSet() {
  const set = state.sets.find((s) => s.id === state.setView)
  if (!set) return
  await store.removeSet(set.id)
  closeTask()
  await loadTasks()
  driveChanged()
  toast(`Moved the set “${set.title || 'Untitled set'}” to the trash. Its tasks stay, outside any set.`, async () => {
    if (await restoreFromTrash('set', set.id, { quiet: true })) openSetView(set.id)
  })
}

// ---- a task inside a set: "Set · task 3 of 12", previous and next
// "Lobbies › Algebra I › Quadratic equations ›" for a set in a lobby
function lobbyCrumbs(set, { home = false } = {}) {
  const sep = '<span class="sep" aria-hidden="true">›</span>'
  return (home ? `<a href="#lobbies" data-lobby-link="">Lobbies</a>${sep}` : '') +
    `<a href="#lobby=${esc(set.lobby)}" data-lobby-link="${esc(set.lobby)}">${esc(lobbyTitle(set.lobby))}</a>${sep}` +
    `<a href="#lobby=${esc(set.lobby)}/${esc(set.topic)}" data-lobby-link="${esc(set.lobby)}/${esc(set.topic)}">${esc(topicTitle(set.lobby, set.topic))}</a>${sep}`
}
function renderSetNav() {
  const t = state.current
  const set = t ? setOf(rowOf(t.id) || t) : null
  const nav = $('#set-nav')
  nav.classList.toggle('hidden', !set)
  if (!set) return
  const ids = tasksOf(set).map((x) => x.id)
  const i = ids.indexOf(t.id)
  nav.classList.toggle('purple', set.tier === 'purple')
  // a lobby set: Algebra I › Quadratic equations › II · task 3 of 6, each part a link
  const lob = Lobbies.setKey(set)
  $('#set-nav-crumbs').innerHTML = lob ? lobbyCrumbs(set) : ''
  $('#set-nav-title').innerHTML = lob ? `${ldot(set.level)}${esc(Lobbies.levelShort(set.level))}${set.setNo > 1 ? ` · set ${set.setNo}` : ''}` : esc(set.title)
  $('#set-nav-title').title = lob ? set.title : ''
  $('#set-nav-pos').textContent = `· task ${i + 1} of ${ids.length}`
  $('#prev-task').disabled = i <= 0
  $('#next-task').disabled = i < 0 || i >= ids.length - 1
}
// the task's head: the area strip and glyph, the points, and chips for what the full fields (under Details) say
function renderTaskHead() {
  const t = state.current
  if (!t) return
  // physics: the answer's hint says how units are read
  const hint = $('#answer-hint')
  hint.dataset.base ||= hint.textContent
  hint.textContent = hint.dataset.base + ($('#subject').value === 'Physics' ? ' Units as text or after a space (12 N) are checked too.' : '')
  const set = setOf(rowOf(t.id) || t)
  const area = areaOf(set?.lobby)
  const head = $('#task-head')
  head.className = `task-head a-${area}`
  $('#task-tile').textContent = set?.lobby ? glyphOf(set.lobby) : spaceOf($('#subject').value) === 'physics' ? 'ħ' : AREA_GLYPH.none
  $('#task-tile').className = `tile l a-${area}`
  const mode = Sets.effectiveMode(t, set)
  const max = Number($('#max-points').value) || t.maxPoints || 12
  $('#task-points').textContent = `${mode === 'scored' ? 'Scored' : 'Drill'} · ${max} p`
  $('#task-crumb').innerHTML = set ? '' : esc(state.member ? 'Notebook · not in a set' : 'In this browser')
  const chips = []
  const subject = $('#subject').value
  if (subject && subject !== SPACES[state.space].defaultSubject) chips.push(`<span class="chip-s">${esc(subject)}</span>`)
  if (set && !set.lobby) chips.push(`<a class="chip-s" href="#set=${esc(set.id)}">${ic('list')}${esc(set.title || 'Untitled set')}</a>`)
  if (set?.mode === 'exam') chips.push(`<span class="chip-s">${ic('timer')}Exam</span>`)
  const src = $('#source').value.trim()
  if (src && !(set?.lobby && src.startsWith(lobbyTitle(set.lobby)))) chips.push(`<span class="chip-s" title="Source">${esc(src)}</span>`)
  if (t.officialGrade) chips.push(`<span class="chip-s">${ic('lock')}Official ${t.officialGrade.points}/${t.officialGrade.max_points}</span>`)
  if (t.copyOf) chips.push(`<a class="chip-s" href="#${esc(t.copyOf)}">${ic('copy')}A practice copy</a>`)
  if (state.parts?.length) chips.push(`<span class="chip-s">${plural(state.parts.length, 'part', 'parts')}</span>`)
  const link = $('#origin-link')
  if (!link.classList.contains('hidden')) chips.push(`<a class="chip-s" href="${esc(link.href)}" target="_blank" rel="noopener"><img class="gdrive-logo" src="google-drive-logo.png" alt="" width="12" height="12" />In Drive</a>`)
  $('#task-chips').innerHTML = chips.join('')
}

// ---------------------------------------------------------------- inline step badges
// After a step check, each checked formula in the answer gets its badge (an icon and a word) at the right edge of the
// answer card, level with the formula. They are drawn over the editor, never into it, and go once the answer changes.
const badgeUi = { check: null, frame: 0 }
const BADGE = { ok: ['ok', 'ok', 'OK'], warn: ['warn', 'warn', 'Check'], error: ['error', 'warn', 'Error'], unknown: ['unknown', 'info', 'Unverified'] }
const normLatex = (s) => String(s || '').replace(/\s+/g, '')
function renderStepBadges(check) {
  badgeUi.check = check?.results?.length && !state.parts?.length ? check : null
  placeStepBadges()
  // the editor and its formula images settle a moment after the task opens
  for (const ms of [120, 600]) setTimeout(placeStepBadges, ms)
}
function clearStepBadges() {
  badgeUi.check = null
  const host = $('#step-badges')
  if (host) host.innerHTML = ''
}
function placeStepBadges() {
  const host = $('#step-badges')
  if (!badgeUi.check || !state.current) return void (host.innerHTML = '')
  const box = $('#answer-block').getBoundingClientRect()
  const imgs = [...$('#answer-host').querySelectorAll('img')].filter((img) => /math\.svg\?latex=/.test(img.getAttribute('src') || ''))
  let k = 0
  const out = []
  for (const r of badgeUi.check.results) {
    const b = BADGE[r.status]
    let j = k
    while (j < imgs.length && normLatex(imgs[j].getAttribute('alt')) !== normLatex(r.latex)) j++
    if (j >= imgs.length) continue
    k = j + 1
    const rect = imgs[j].getBoundingClientRect()
    if (!b || !rect.height) continue
    out.push(`<span class="pill step-badge ${b[0]}" style="top:${Math.round(rect.top - box.top + rect.height / 2)}px" title="${esc(String(r.message || '').replace(/\$/g, ''))}">${ic(b[1])}${b[2]}</span>`)
  }
  host.innerHTML = out.join('')
}
const badgeSize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
  cancelAnimationFrame(badgeUi.frame)
  badgeUi.frame = requestAnimationFrame(placeStepBadges)
}) : null

// ---------------------------------------------------------------- the ribbon: Formula, Text, ⇒, ⇔ in the real editor
// The buttons act on the editor that had the focus last (the answer by default); they keep the caret where it was.
let lastEditorHost = null
document.addEventListener('focusin', (e) => {
  const h = e.target.closest?.('.editor-host')
  if (h) lastEditorHost = h
})
function ribbonEditor() {
  const host = lastEditorHost && document.body.contains(lastEditorHost) && !lastEditorHost.classList.contains('hidden') ? lastEditorHost : $('#answer-host')
  return host.querySelector('.rich-text-editor[contenteditable], .rich-text-editor [contenteditable], [contenteditable="true"]')
}
// the caret is in an editor (or a formula in it) now
const caretInEditor = () => Boolean(document.activeElement?.closest?.('.editor-host'))
function focusEditorEnd(el) {
  el.focus()
  const sel = getSelection()
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}
function ribbonAction(what) {
  if (!state.current) return
  if (tabsLayout()) setPhoneTab('answer')
  const el = ribbonEditor()
  if (!el) return
  const inFormula = Boolean(document.activeElement?.closest?.('.math-editor, .math-editor-equation-field'))
  if (!caretInEditor()) focusEditorEnd(el)
  const key = (k, opts = {}) => (document.activeElement || el).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, bubbles: true, cancelable: true, ...opts }))
  if (what === 'formula') {
    if (!inFormula) key('e', { ctrlKey: true, keyCode: 69, which: 69 })
  } else if (what === 'text') {
    if (inFormula) key('Escape', { keyCode: 27, which: 27 })
  } else {
    const sym = what === 'implies' ? ' ⇒ ' : ' ⇔ '
    if (inFormula) key('Escape', { keyCode: 27, which: 27 })
    setTimeout(() => document.execCommand('insertText', false, sym), inFormula ? 30 : 0)
  }
}

// ---------------------------------------------------------------- Copy link and Save as image
async function copyTaskLink() {
  const t = state.current
  if (!t) return
  let url = location.href
  let note = state.member ? 'Link copied: it opens this task in your notebook.' : 'Link copied: it opens this page in this browser only.'
  // a lobby task: the public lobby page has it for anyone
  if (!state.member && t.packRef) {
    url = new URL(`lobby/${t.packRef.split('/')[0]}#${t.packRef.replace(/\//g, '--')}`, new URL('.', location.href)).href
    note = 'Link copied: the public lobby page with this task, for anyone.'
  }
  try {
    await navigator.clipboard.writeText(url)
    toast(note)
  } catch {
    toast('Could not copy the link: ' + url)
  }
}
const asDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(r.result)
  r.onerror = () => reject(r.error)
  r.readAsDataURL(blob)
})
// the statement and the answer as a PNG (light, on white): the page is drawn as SVG on a canvas, with its formulas
// and pictures inlined so the canvas can be saved
async function saveAsImage() {
  const t = state.current
  if (!t) return
  const btn = $('#save-image')
  btn.disabled = true
  try {
    await flushSave()
    const title = $('#title').value.trim() || 'Untitled task'
    const stmt = (state.lang === 'fi' ? state.promptHtmlFi || state.promptHtml : state.promptHtml || state.promptHtmlFi) || ''
    const parts = state.parts?.length
      ? state.parts.map((p) => `<h3>${esc(p.label)})</h3><div>${safeHtml(state.lang === 'fi' ? p.promptHtmlFi || p.promptHtml : p.promptHtml)}</div><div class="ans">${safeHtml(p.answerHtml || '')}</div>`).join('')
      : ''
    const W = 820
    const doc = document.createElement('div')
    doc.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml')
    doc.innerHTML = `<style>
      .d{box-sizing:border-box;width:${W}px;padding:32px 36px 28px;background:#fff;color:#1d2126;font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif}
      .d h1{font-size:22px;line-height:1.25;margin:0 0 16px;font-weight:650}.d h3{font-size:14px;margin:16px 0 4px}
      .d .l{font-size:11.5px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:#5f656c;margin:18px 0 6px}
      .d .ans{border-left:3px solid #0b5f9e;padding:2px 0 2px 14px}.d img{vertical-align:middle;max-width:100%}
      .d .f{margin-top:22px;padding-top:10px;border-top:1px solid #e3e3de;font-size:12px;color:#5f656c}
    </style><div class="d"><h1>${esc(title)}</h1><div class="l">Task</div><div>${safeHtml(stmt)}</div>${parts || `<div class="l">Answer</div><div class="ans">${safeHtml(state.answerHtml || '') || '<span style="color:#5f656c">No answer yet.</span>'}</div>`}<div class="f">Written in Desq · desqlab.com</div></div>`
    for (const img of doc.querySelectorAll('img')) {
      try {
        img.setAttribute('src', await asDataUrl(await (await fetch(img.src)).blob()))
      } catch {
        img.remove()
      }
    }
    // measure it on the page, off screen
    const probe = doc.cloneNode(true)
    Object.assign(probe.style, { position: 'fixed', left: '-10000px', top: '0' })
    document.body.appendChild(probe)
    await Promise.all([...probe.querySelectorAll('img')].map((i) => i.complete ? null : new Promise((r) => { i.onload = i.onerror = r })))
    const H = Math.ceil(probe.querySelector('.d').getBoundingClientRect().height)
    probe.remove()
    const xml = new XMLSerializer().serializeToString(doc)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject width="100%" height="100%">${xml}</foreignObject></svg>`
    const img = new Image()
    await new Promise((resolve, reject) => {
      img.onload = resolve
      img.onerror = () => reject(new Error('the page could not be drawn'))
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    })
    const scale = 2
    const canvas = document.createElement('canvas')
    canvas.width = W * scale
    canvas.height = H * scale
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.scale(scale, scale)
    ctx.drawImage(img, 0, 0)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('the browser did not make the image')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'desq-task'}.png`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 4000)
    toast('Saved as an image.')
  } catch (e) {
    toast('Could not save the image: ' + e.message)
  } finally {
    btn.disabled = false
  }
}
async function stepTask(delta) {
  const t = state.current
  const set = t ? setOf(rowOf(t.id) || t) : null
  if (!set) return
  const ids = tasksOf(set).map((x) => x.id)
  const next = ids[ids.indexOf(t.id) + delta]
  if (!next) return
  const btn = document.activeElement
  await openTask(next)
  // at the end of the set the pressed button turns off: the focus moves to the other one, not to the page
  if (btn?.disabled && (btn.id === 'next-task' || btn.id === 'prev-task')) $(btn.id === 'next-task' ? '#prev-task' : '#next-task').focus()
}
function renderTaskSetSelect() {
  const sel = $('#task-set')
  const row = state.current ? rowOf(state.current.id) || state.current : null
  sel.innerHTML =
    '<option value="">None</option>' +
    state.sets.map((s) => `<option value="${s.id}">${esc(s.title)}${s.course ? ` (${esc(s.course)})` : ''}</option>`).join('')
  sel.value = row?.setId && state.sets.some((s) => s.id === row.setId) ? row.setId : ''
}
async function moveCurrentToSet(setId) {
  const t = state.current
  if (!t) return
  const row = rowOf(t.id) || t
  const target = state.sets.find((s) => s.id === setId)
  if (target) await changeMembership(`Moved to “${target.title}”.`, () => store.setTasks(setId, { add: [t.id] }))
  else if (row.setId) await changeMembership('Took the task out of its set.', () => ungroup([t.id]))
  const fresh = rowOf(t.id)
  if (state.current?.id === t.id) state.current.setId = fresh?.setId
  renderSetNav()
}

// ---- theme (B9): light, dark or the system's; the inline script in index.html sets it before the first paint
const THEME_NAME = { system: 'system', light: 'light', dark: 'dark' }
const darkQuery = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null
function themeChoice() {
  try {
    const t = localStorage.getItem('desq-theme')
    return t === 'light' || t === 'dark' ? t : 'system'
  } catch {
    return 'system'
  }
}
function applyTheme() {
  const c = themeChoice()
  const dark = c === 'dark' || (c === 'system' && Boolean(darkQuery?.matches))
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  tintBrowserBar()
  const b = $('#theme-btn')
  if (b) {
    const next = dark ? 'light' : 'dark'
    b.setAttribute('aria-label', `Switch to the ${next} theme (now ${THEME_NAME[c]}${c === 'system' ? `, ${dark ? 'dark' : 'light'}` : ''})`)
    b.title = `Switch to the ${next} theme`
  }
  document.querySelectorAll('#theme-seg [data-theme-choice]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.themeChoice === c)))
}
// the browser's own bar: the space colour on light, the dark panel on dark (as the header below it)
function tintBrowserBar() {
  const m = document.querySelector('meta[name="theme-color"]')
  if (m) m.content = document.documentElement.dataset.theme === 'dark' ? '#1b1e22' : state.space === 'physics' ? '#0891b2' : '#0b5f9e'
}
function setTheme(c) {
  try {
    if (c === 'system') localStorage.removeItem('desq-theme')
    else localStorage.setItem('desq-theme', c)
  } catch {}
  applyTheme()
}
function bindTheme() {
  // the header button flips between light and dark; Settings also offers "follow the system"
  $('#theme-btn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')
  $('#theme-seg').onclick = (e) => {
    const b = e.target.closest('[data-theme-choice]')
    if (b) setTheme(b.dataset.themeChoice)
  }
  darkQuery?.addEventListener?.('change', applyTheme)
  window.addEventListener('storage', (e) => {
    if (e.key === 'desq-theme') applyTheme()
  })
  applyTheme()
}

// ---- undo toast
let toastTimer = null
let toastUndo = null
// open: the whole toast is a button that runs it (a grading that finished on another task opens that task)
function toast(message, undo, { open } = {}) {
  const el = $('#toast')
  clearTimeout(toastTimer)
  toastUndo = undo || null
  el.innerHTML = open
    ? `<button type="button" class="toast-open"><span>${esc(message)}</span><span class="toast-go">Open</span></button>`
    : `<span>${esc(message)}</span>${undo ? '<button type="button" id="toast-undo">Undo</button>' : ''}`
  el.classList.remove('hidden')
  if (undo) $('#toast-undo').onclick = runToastUndo
  if (open)
    el.querySelector('.toast-open').onclick = () => {
      clearTimeout(toastTimer)
      el.classList.add('hidden')
      open()
    }
  toastTimer = setTimeout(() => {
    el.classList.add('hidden')
    toastUndo = null
  }, open ? 15000 : 9000)
}
async function runToastUndo() {
  const undo = toastUndo
  toastUndo = null
  $('#toast').classList.add('hidden')
  if (!undo) return
  try {
    await undo()
  } catch (e) {
    toast('Could not undo: ' + e.message)
  }
}
const typing = (el) => Boolean(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.closest?.('[contenteditable="true"]')))

// ---------------------------------------------------------------- editors
// what a screen reader calls each editor
function editorLabel(hostId) {
  if (hostId === 'prompt-host') return 'Task statement'
  if (hostId === 'prompt-fi-host') return 'Task statement in Finnish'
  if (hostId === 'answer-host') return 'Your answer'
  const m = /^part-(.+)-(en|fi|answer)$/.exec(hostId)
  const p = m && state.parts?.find((x) => x.id === m[1])
  if (p) return `Part ${p.label}) ${m[2] === 'answer' ? 'answer' : m[2] === 'fi' ? 'statement in Finnish' : 'statement'}`
  return 'Editor'
}
function mountEditor(hostId, initialValue, onChange) {
  const host = document.getElementById(hostId)
  host.innerHTML = ''
  const container = document.createElement('div')
  host.appendChild(container)
  const name = editorLabel(hostId)
  const label = () => {
    const el = container.querySelector('.rich-text-editor')
    el?.setAttribute('aria-label', name)
    return Boolean(el)
  }
  queueMicrotask(() => label() || setTimeout(label, 50))
  queueMicrotask(() => watchToolbar(container) || setTimeout(() => watchToolbar(container), 50))
  return window.makeRichText({
    container,
    // the editor shows its initial value as HTML: only Desq's own tags and attributes go in (sanitize.js)
    initialValue: sanitizeHtml(initialValue || ''),
    baseUrl: BASE,
    language: 'FI',
    allowedFileTypes: ['image/png', 'image/jpeg', 'image/gif'],
    // keep formulas and our own pasted images, also under a path prefix such as /desq
    invalidImageSelector: 'img:not(img[src^="data"], img[src*="/math.svg?latex="], img[src*="/images/"])',
    onValueChange: onChange,
    getPasteSource: (file) => store.pasteImage(file),
  })
}

// The editor's symbol toolbar is pinned under the header while an editor has the focus (it comes and goes with
// the focus). Its height is published as --rte-tb-h, so the page can keep the line being edited below it; its
// formula button gets an English name (the editor package speaks only Finnish and Swedish).
const touchOnly = () => matchMedia('(hover: none) and (pointer: coarse)').matches
const formulaKeyHint = () => (touchOnly() ? 'Formulas: Σ Formula in the bar at the top.' : 'Formulas: Ctrl+E')
const toolbarEl = () => [...document.querySelectorAll('.rich-text-editor-toolbar-root [data-testid="toolbar"]')].find((el) => el.getBoundingClientRect().height > 0)
let toolbarH = 0
function publishToolbar() {
  const h = Math.round(toolbarEl()?.getBoundingClientRect().height || 0)
  if (h === toolbarH) return
  toolbarH = h
  document.documentElement.style.setProperty('--rte-tb-h', h + 'px')
  if (h) keepCaretInView()
}
const toolbarSize = typeof ResizeObserver === 'function' ? new ResizeObserver(publishToolbar) : null
function watchToolbar(container) {
  const root = container.querySelector('.rich-text-editor-toolbar-root')
  if (!root) return false
  const fix = () => {
    for (const b of root.querySelectorAll('button')) {
      for (const n of b.childNodes) if (n.nodeType === 3 && n.nodeValue.trim() === 'Lisää kaava') n.nodeValue = 'Formula'
      if (/Formula$/.test(b.textContent) && !b.title) b.title = 'Add a formula (Ctrl+E)'
    }
    root.querySelectorAll('[data-testid="toolbar"]').forEach((tb) => toolbarSize?.observe(tb))
    publishToolbar()
  }
  new MutationObserver(fix).observe(root, { childList: true, subtree: true })
  fix()
  return true
}
// the formula or the line being edited stays below the toolbar (it is drawn over the page, nothing moves down)
function keepCaretInView() {
  const tb = toolbarEl()
  if (!tb) return
  const field = document.querySelector('.editor-host .math-editor-equation-field.mq-focused')
  let rect = field?.getBoundingClientRect()
  if (!field) {
    const sel = getSelection()
    if (!sel.rangeCount || !sel.anchorNode?.parentElement?.closest('.editor-host')) return
    const rects = sel.getRangeAt(0).getClientRects()
    rect = rects[rects.length - 1] || sel.getRangeAt(0).getBoundingClientRect()
  }
  if (!rect || !rect.height) return
  const below = tb.getBoundingClientRect().bottom + 8
  if (rect.top < below) scroller().scrollBy({ top: rect.top - below - 8 })
}
let caretFrame = 0
document.addEventListener('selectionchange', () => {
  if (!toolbarH || caretFrame) return
  caretFrame = requestAnimationFrame(() => {
    caretFrame = 0
    keepCaretInView()
  })
})

// ---------------------------------------------------------------- task view
async function openTask(id) {
  // the picked row answers at once; the task may take a moment to load
  const picked = document.querySelectorAll(`#task-list li[data-id="${id}"], #set-rows tr[data-id="${id}"], #review-list [data-id="${id}"]`)
  picked.forEach((r) => r.classList.add('opening'))
  await flushSave()
  let t
  try {
    t = withUnsaved(await store.get(id))
  } catch (e) {
    toast(saves.offline || e instanceof TypeError ? 'Offline: this task opens when the connection is back.' : 'Could not open the task: ' + e.message)
    return
  } finally {
    picked.forEach((r) => r.classList.remove('opening'))
  }
  clearHighlights()
  saveScroll()
  state.current = t
  renderConflict()
  state.promptHtml = t.promptHtml || ''
  state.promptHtmlFi = t.promptHtmlFi || ''
  state.answerHtml = t.answerHtml || ''
  state.answerText = t.answerText || ''
  showView('task')
  renderSetNav()
  renderTaskSetSelect()
  // Details (subject, source, points, set, grading) stays as it was left
  try {
    $('#task-details').open = localStorage.getItem('desq-details') === '1'
  } catch {}
  $('#title').value = t.title || ''
  $('#subject').value = t.subject || 'Mathematics (long)'
  if (spaceOf(t.subject) !== state.space) setSpace(spaceOf(t.subject))
  $('#source').value = t.source || ''
  const link = /^https:\/\/(docs|drive)\.google\.com\//.test(t.origin?.link || '') ? t.origin.link : null
  $('#origin-link').classList.toggle('hidden', !link)
  if (link) $('#origin-link').href = link
  $('#max-points').value = t.maxPoints ?? 12
  $('#guidelines').value = t.guidelines || ''
  // closed by default: the guidelines usually contain the answer; open after a grading or by click
  $('#guidelines-block').open = Boolean(t.guidelines) && Boolean((t.gradings || []).length)
  state.saved = { en: state.promptHtml, fi: state.promptHtmlFi }
  state.pendingFrom = null
  mountPrompt('en')
  mountPrompt('fi')
  renderLang()
  scheduleTranslate(0)
  mountAnswer()
  state.parts = t.parts?.length ? t.parts.map((p) => ({ ...p })) : null
  state.partSaved = Object.fromEntries((state.parts || []).map((p) => [p.id, { en: p.promptHtml || '', fi: p.promptHtmlFi || '' }]))
  renderParts()
  renderModeSelect()
  renderScoreLine()
  renderTaskHead()
  renderSteps(t.lastCheck)
  const last = (t.gradings || []).at(-1)
  const grading = gradingNow.has(t.id)
  if (grading) $('#tab-grade').innerHTML = GRADE_BUSY
  else renderGrade(last)
  renderHistory()
  leanUi.err = {}
  setTab(last || grading ? 'grade' : 'steps')
  $('#save-state').textContent = `Saved ${fmtDate(t.updatedAt)}`
  renderSaveState()
  location.hash = id
  renderList()
  renderCrumb()
  // on a phone the task gets the screen; "Tasks" brings the list back
  if (isPhone()) setSidebar(false)
  // each task keeps its own scroll position, a task not seen yet opens at its top
  restoreScroll(id)
}

function mountAnswer() {
  mountEditor('answer-host', state.answerHtml, (a) => {
    if (a.answerHtml === state.answerHtml) return
    clearStepBadges()
    state.answerHtml = a.answerHtml
    state.answerText = a.answerText
    scheduleSave()
  })
}

// ---------------------------------------------------------------- multi-part tasks: a), b), c)
// The task's own statement is the shared introduction; each part has its own statement (EN/FI), answer and step
// check. maxPoints is the sum of the parts.
function renderParts() {
  const parts = state.parts || []
  const has = parts.length > 0
  $('#answer-block').classList.toggle('hidden', has)
  $('#prompt-title').textContent = has ? 'Introduction' : 'Task'
  $('#max-points').disabled = has
  $('#max-points').title = has ? 'The sum of the parts' : ''
  if (has) $('#max-points').value = Sets.partsTotal(parts)
  const fi = state.lang === 'fi'
  $('#parts').innerHTML = parts
    .map(
      (p) => `<section class="block part" data-part="${esc(p.id)}">
        <div class="block-head"><h2>Part ${esc(p.label)})</h2>
          <label class="hint">Points<input type="number" class="part-max" min="0" max="60" value="${Number(p.maxPoints) || 0}" aria-label="Points for part ${esc(p.label)}" /></label>
          <span class="part-tools">
            <button type="button" class="btn ghost part-check">Check steps</button>
            <button type="button" class="btn ghost danger part-remove">Remove part</button>
          </span>
        </div>
        <div id="part-${p.id}-en" class="editor-host prompt part-prompt${fi ? ' hidden' : ''}"></div>
        <div id="part-${p.id}-fi" class="editor-host prompt part-prompt${fi ? '' : ' hidden'}" lang="fi"></div>
        <h3>Answer ${esc(p.label)})</h3>
        <div id="part-${p.id}-answer" class="editor-host answer part-answer"></div>
      </section>`,
    )
    .join('')
  for (const p of parts) mountPart(p)
  $('#add-part').textContent = has ? `Add part ${Sets.PART_LABELS[parts.length] || ''})` : 'Split into parts a), b)'
  updateCheckButtons()
}
function mountPart(p, which = ['en', 'fi', 'answer']) {
  if (which.includes('en'))
    mountEditor(`part-${p.id}-en`, p.promptHtml, (a) => {
      if (a.answerHtml === p.promptHtml) return
      p.promptHtml = a.answerHtml
      p.editedSide = 'en'
      scheduleSave()
    })
  if (which.includes('fi'))
    mountEditor(`part-${p.id}-fi`, p.promptHtmlFi, (a) => {
      if (a.answerHtml === p.promptHtmlFi) return
      p.promptHtmlFi = a.answerHtml
      p.editedSide = 'fi'
      scheduleSave()
    })
  if (which.includes('answer'))
    mountEditor(`part-${p.id}-answer`, p.answerHtml, (a) => {
      if (a.answerHtml === p.answerHtml) return
      p.answerHtml = a.answerHtml
      p.answerText = a.answerText
      scheduleSave()
    })
}
const newPart = (label, maxPoints = 4) => ({ id: randomHex(4), label, maxPoints, promptHtml: '', promptHtmlFi: '', answerHtml: '', answerText: '', lastCheck: null })
// labels follow the order (a, b, c ...) unless they were something else to begin with
function relabel(parts) {
  if (parts.every((p) => /^[a-z]$/.test(p.label))) parts.forEach((p, i) => (p.label = Sets.PART_LABELS[i]))
}
function addPart() {
  if (!state.current) return
  const parts = state.parts ? state.parts : []
  if (!parts.length) {
    // a one-part task becomes part a), taking its answer and points with it; part b) comes next
    const a = newPart('a', Number($('#max-points').value) || 12)
    Object.assign(a, { answerHtml: state.answerHtml || '', answerText: state.answerText || '' })
    parts.push(a)
    state.answerHtml = ''
    state.answerText = ''
    mountAnswer()
  }
  const p = newPart(Sets.PART_LABELS[parts.length] || String(parts.length + 1))
  parts.push(p)
  state.parts = parts
  state.partSaved[p.id] = { en: '', fi: '' }
  renderParts()
  renderSteps(state.current.lastCheck)
  scheduleSave()
  document.querySelector(`#part-${p.id}-${state.lang === 'fi' ? 'fi' : 'en'} [contenteditable]`)?.focus()
}
function removePart(id) {
  const taskId = state.current?.id
  const parts = state.parts || []
  const i = parts.findIndex((p) => p.id === id)
  if (i < 0) return
  const [p] = parts.splice(i, 1)
  // the last part going: its answer becomes the task's answer again (the reverse of "Split into parts")
  const movedBack = !parts.length && hasAnswer(p.answerHtml) && !hasAnswer(state.answerHtml)
  if (movedBack) {
    state.answerHtml = p.answerHtml
    state.answerText = p.answerText
    mountAnswer()
  }
  relabel(parts)
  renderParts()
  renderSteps(state.current.lastCheck)
  scheduleSave()
  toast(`Removed part ${p.label}).`, async () => {
    if (state.current?.id === taskId && state.parts !== undefined) {
      state.parts = state.parts || []
      state.parts.splice(Math.min(i, state.parts.length), 0, p)
      if (movedBack) {
        state.answerHtml = ''
        state.answerText = ''
        mountAnswer()
      }
      relabel(state.parts)
      renderParts()
      renderSteps(state.current.lastCheck)
      scheduleSave()
    } else {
      const t = await store.get(taskId)
      const list = t.parts || []
      list.splice(Math.min(i, list.length), 0, p)
      await store.update(taskId, { parts: list, ...(movedBack ? { answerHtml: '', answerText: '' } : {}) })
    }
  })
}
const hasAnswer = (html) => Boolean(String(html || '').replace(/<br\s*\/?>|&nbsp;|\s/gi, '').length)

// Step checks and gradings that are running, by task id. Each keeps going when another task is opened, and its result
// goes to the task it was started for: shown if that task is open, in its sidebar row in any case ("Grading…" meanwhile).
const checkingNow = new Map() // task id -> number of checks running
const gradingNow = new Map() // task id -> { title }
// the open copy of a task, if it is open now (closing a task and opening it again gives a new copy)
const openCopy = (id) => (state.current?.id === id ? state.current : null)
const taskShown = (id) => Boolean(openCopy(id)) && !$('#editor-view').classList.contains('hidden')

// what a check works on, taken when it starts: the task and the answers in its editors (all parts, or some)
function checkJob(only) {
  const parts = state.parts?.length ? only || state.parts : null
  return {
    t: state.current,
    inParts: Boolean(parts),
    lists: parts ? parts.map((p) => ({ partId: p.id, items: extractItems(p.answerHtml) })) : [{ partId: null, items: extractItems(state.answerHtml) }],
  }
}
async function checkTask({ t, inParts, lists }, { quiet } = {}) {
  const id = t.id
  const todo = lists.filter((x) => x.items.some((i) => i.kind === 'math'))
  if (!todo.length) {
    if (!quiet && openCopy(id)) {
      if (inParts) {
        renderSteps()
        setTab('steps')
      } else $('#tab-steps').innerHTML = '<p class="muted">No formulas in the answer yet.</p>'
    }
    return null
  }
  checkingNow.set(id, (checkingNow.get(id) || 0) + 1)
  updateCheckButtons()
  try {
    const checks = []
    for (const { partId, items } of todo) {
      const check = await store.check(id, items, partId || undefined)
      checks.push(check)
      const open = openCopy(id)
      if (open && partId) {
        const p = state.parts?.find((x) => x.id === partId)
        if (p) p.lastCheck = check
      } else if (open) open.lastCheck = check
      else if (!partId) t.lastCheck = check
    }
    driveChanged()
    const row = rowOf(id)
    if (row) {
      row.checked = true
      row.stepErrors = checks.reduce((a, c) => a + c.results.filter((r) => r.status === 'error').length, 0)
      renderList()
    }
    if (openCopy(id)) {
      renderSteps(openCopy(id).lastCheck)
      if (!quiet) setTab('steps')
    }
    return inParts ? checks : checks[0]
  } catch (e) {
    if (openCopy(id)) {
      $('#tab-steps').innerHTML = `<div class="error-box">${esc(e.message)}</div>`
      if (inParts && !quiet) setTab('steps')
    } else if (!quiet) toast(`Step check failed: ${t.title || 'Untitled task'}: ${e.message}`)
    return null
  } finally {
    const n = (checkingNow.get(id) || 1) - 1
    if (n) checkingNow.set(id, n)
    else checkingNow.delete(id)
    updateCheckButtons()
  }
}

// the statement of each part follows in the other language too (the owner only), as the introduction does
let partTranslateTimer = null
function schedulePartTranslations(delay = 4000) {
  clearTimeout(partTranslateTimer)
  if (!state.config?.canTranslate || !state.parts?.length) return
  partTranslateTimer = setTimeout(translateParts, delay)
}
async function translateParts() {
  const t = state.current
  if (!t || !state.parts) return
  if (unsavedTask(t.id)) return schedulePartTranslations(1500)
  for (const p of [...state.parts]) {
    const saved = state.partSaved[p.id] || { en: '', fi: '' }
    const en = p.promptHtml || ''
    const fi = p.promptHtmlFi || ''
    let from = null
    if (en !== saved.en && fi !== saved.fi) from = p.editedSide || 'en'
    else if (en !== saved.en) from = 'en'
    else if (fi !== saved.fi) from = 'fi'
    else if (en.trim() && !fi.trim()) from = 'en'
    else if (fi.trim() && !en.trim()) from = 'fi'
    state.partSaved[p.id] = { en, fi }
    if (!from || !(from === 'en' ? en : fi).trim()) continue
    const target = from === 'en' ? 'fi' : 'en'
    const before = target === 'fi' ? fi : en
    try {
      const r = await store.translate(t.id, from, p.id)
      if (r.stale || state.current !== t) continue
      const now = state.parts?.find((x) => x.id === p.id)
      if (!now || (target === 'fi' ? now.promptHtmlFi || '' : now.promptHtml || '') !== before) continue // edited meanwhile
      if (target === 'fi') now.promptHtmlFi = r.promptHtmlFi
      else now.promptHtml = r.promptHtml
      state.partSaved[p.id] = { en: now.promptHtml || '', fi: now.promptHtmlFi || '' }
      mountPart(now, [target])
      driveChanged()
    } catch {}
  }
}

// ---------------------------------------------------------------- drill and scored tasks
const isCloud = () => Boolean(state.config?.googleClientId)
// in the cloud a scored task's step checks wait for its official grading (the local server keeps them); during an
// exam they are off everywhere unless the exam was started with them
const setOfCurrent = () => (state.current ? setOf(rowOf(state.current.id) || state.current) : null)
function checksHeld(t = state.current) {
  if (!t) return false
  const set = setOf(rowOf(t.id) || t)
  return Sets.examChecksOff(set) || (isCloud() && Sets.checksLocked(t, set))
}
const heldText = () =>
  Sets.examChecksOff(setOfCurrent())
    ? 'Step checks are off during the exam, as in the real exam.'
    : 'Scored task: step checks open after the official grading, as in the real exam.'
function updateCheckButtons() {
  const held = checksHeld()
  const title = held ? heldText() : ''
  // checks and gradings run per task: the buttons show the open task's own, another task's run leaves them free
  const id = state.current?.id
  const checking = Boolean(id && checkingNow.has(id))
  const grading = Boolean(id && gradingNow.has(id))
  const c = $('#check-btn')
  c.disabled = held || checking
  c.textContent = checking ? 'Checking…' : 'Check steps'
  c.title = title
  document.querySelectorAll('.part-check').forEach((b) => {
    b.disabled = held || checking
    b.title = title
  })
  // an exam's tasks are graded when it is submitted
  const waits = Sets.gradingWaits(setOfCurrent())
  const g = $('#grade-btn')
  g.disabled = waits || grading
  g.textContent = grading ? 'Grading…' : 'Grade answer'
  g.title = waits ? 'Graded when you submit the exam' : ''
}
function renderModeSelect() {
  const t = state.current
  if (!t) return
  const set = setOf(rowOf(t.id) || t)
  const sel = $('#grading-mode')
  const purple = set?.tier === 'purple'
  const exam = set?.mode === 'exam'
  sel.value = Sets.effectiveMode(t, set)
  sel.disabled = purple || exam || Boolean(t.copyOf)
  sel.title = t.copyOf
    ? Sets.COPY_IS_DRILL
    : purple
    ? 'University-level sets are always drill'
    : exam
      ? 'The tasks of an exam count as scored'
      : 'Drill: grade as often as you like. Scored: the first grading is the official score and it locks.'
  const opt = sel.querySelector('option[value="scored"]')
  opt.disabled = t.gradingMode !== 'scored' && (t.gradings || []).length > 0
  opt.textContent = opt.disabled ? 'Scored (only before the first grading)' : 'Scored'
}
async function changeMode(value) {
  const t = state.current
  if (!t) return
  try {
    const r = await store.update(t.id, { gradingMode: value })
    t.gradingMode = r.gradingMode === 'scored' ? 'scored' : undefined
    if (r.refused) toast(r.refused)
    const row = rowOf(t.id)
    if (row) row.gradingMode = t.gradingMode
    renderList()
    driveChanged()
  } catch (e) {
    toast('Could not change the grading mode: ' + e.message)
  }
  renderModeSelect()
  renderScoreLine()
  updateCheckButtons()
  renderSteps(t.lastCheck)
}
// Official 7/12 · Best practice 12/12
function renderScoreLine() {
  const t = state.current
  const el = $('#score-line')
  if (!t) return el.classList.add('hidden')
  const set = setOf(rowOf(t.id) || t)
  const og = t.officialGrade
  if (hideScores(set) || (!og && Sets.effectiveMode(t, set) !== 'scored')) return el.classList.add('hidden')
  const best = Sets.bestPractice(t)
  el.innerHTML = og
    ? `${LOCK}<strong>Official ${og.points}/${og.max_points}</strong>${best ? ` · Best practice ${best.points}/${best.max}` : ''}`
    : `${LOCK}Scored task: the first grading is the official score.`
  el.classList.remove('hidden')
}

// ---------------------------------------------------------------- the sidebar: folds on desktop, an overlay when narrow
// Under 900px (and on short touch screens) the sidebar is an overlay over the page with a scrim; opening something
// from it closes it. On wider screens the toggle folds it away (remembered in this browser).
const PHONE_Q = '(max-width: 900px), (pointer: coarse) and (max-height: 500px) and (max-width: 1000px)'
const isPhone = () => window.matchMedia(PHONE_Q).matches
// up to 1280px a task shows either its page or its results: Answer, Steps, Grade (the same width as in style.css)
const tabsLayout = () => window.matchMedia('(max-width: 1280px)').matches
function setSidebar(open) {
  document.body.classList.toggle('sidebar-collapsed', !open)
  if (!isPhone()) {
    try {
      localStorage.setItem('desq-sidebar', open ? '1' : '0')
    } catch {}
  } else if (open) $('#sidebar').querySelector('.nav a, .nav button, button')?.focus({ preventScroll: true })
  syncSidebarToggle()
}
function syncSidebarToggle() {
  const open = !document.body.classList.contains('sidebar-collapsed')
  $('#sidebar-toggle').setAttribute('aria-expanded', String(open))
  $('#sidebar').inert = !open && isPhone()
  document.querySelector('[data-tb="tasks"]')?.setAttribute('aria-expanded', String(open))
}

// ---------------------------------------------------------------- scroll positions
// What scrolls the page: #main, on every screen (the page itself never scrolls; the panes do)
const scroller = () => $('#main')
// what is open now, as the key its scroll position is kept under: a task id, 'set:<id>' or 'lobby:<id>'
function viewKey() {
  if (state.current) return state.current.id
  if (state.setView) return 'set:' + state.setView
  if (state.lobbyView) return 'lobby:' + state.lobbyView
  return null
}
function saveScroll() {
  const k = viewKey()
  if (!k) return
  state.scroll[k] = scroller().scrollTop
}
// a view opens where it was left, or at its top (the editors settle their height a moment later)
let anchorT = 0
function restoreScroll(key) {
  const y = (key && state.scroll[key]) || 0
  const el = scroller()
  el.scrollTop = y
  if (!y) return
  // while the view settles, the browser's scroll anchoring would shift the page by what grows above the old place
  el.style.overflowAnchor = 'none'
  clearTimeout(anchorT)
  anchorT = setTimeout(() => (el.style.overflowAnchor = ''), 450)
  for (const ms of [120, 400]) setTimeout(() => viewKey() === key && el.scrollTop < y && (el.scrollTop = y), ms)
}

// ---------------------------------------------------------------- saving that can be trusted (B8)
// Every edit goes into a queue that is also kept in this browser (localStorage) until the server has it. Saves
// retry with a growing pause while offline or failing; a reload restores what was not saved yet (and asks when
// the task was changed elsewhere meanwhile); leaving the page with unsaved edits asks first. The indicator in
// the top bar says where things stand: Saved, Saving, Offline (changes kept), Not saved.
const TAB_ID = (() => {
  try {
    let id = sessionStorage.getItem('desq-tab')
    if (!id) sessionStorage.setItem('desq-tab', (id = Math.random().toString(36).slice(2, 10)))
    return id
  } catch {
    return 'tab'
  }
})()
const UNSAVED = 'desq-unsaved:'
const saves = {
  pending: new Map(), // 'task:<id>' | 'set:<id>' -> { kind, id, title, body, base, at, held?, gone? }
  live: new Map(), // key -> what the open task needs after its save (not kept in localStorage)
  sending: null,
  attempt: null,
  retryTimer: null,
  failures: 0,
  error: '',
  offline: typeof navigator !== 'undefined' && navigator.onLine === false,
  open: false,
}
const saveOwner = () => state.config?.user || (store === browserStore ? 'browser' : 'server')
const waiting = () => [...saves.pending.values()].filter((e) => !e.held && !e.gone)
const unsavedTask = (id) => (state.current?.id === id && state.dirty) || Boolean(saves.pending.get(`task:${id}`))

function persistUnsaved() {
  try {
    const key = UNSAVED + TAB_ID
    if (!saves.pending.size) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify({ owner: saveOwner(), beat: Date.now(), entries: [...saves.pending.values()] }))
  } catch {}
}

function queueSave(kind, id, body, { base = '', title = '', live = null } = {}) {
  const key = `${kind}:${id}`
  const prev = saves.pending.get(key)
  saves.pending.set(key, { kind, id, title: title || body.title || '', body, base: prev?.base || base || '', at: new Date().toISOString() })
  if (live) saves.live.set(key, live)
  persistUnsaved()
  renderSaveState()
  return pumpSaves()
}

// one attempt at everything that waits (resolves when it is saved, or when the attempt failed and a retry is set)
function pumpSaves() {
  if (!saves.attempt) saves.attempt = drainSaves().finally(() => (saves.attempt = null))
  return saves.attempt
}

async function drainSaves() {
  clearTimeout(saves.retryTimer)
  saves.retryTimer = null
  for (;;) {
    const entry = waiting()[0]
    if (!entry) break
    const key = `${entry.kind}:${entry.id}`
    saves.sending = entry
    renderSaveState()
    try {
      const r = entry.kind === 'task' ? await store.update(entry.id, entry.body) : await store.updateSet(entry.id, entry.body)
      // a newer edit of the same thing may have come in meanwhile: it stays queued, now based on this save
      const now = saves.pending.get(key)
      if (now === entry) saves.pending.delete(key)
      else if (now) now.base = r.updatedAt || now.base
      const live = saves.live.get(key)
      if (now === entry) saves.live.delete(key)
      Object.assign(saves, { failures: 0, error: '', offline: false })
      persistUnsaved()
      afterSave(entry, r, live, now !== entry)
    } catch (e) {
      const gone = e.status === 404 || /^not found$/i.test(e.message)
      if (gone) {
        entry.gone = true
        persistUnsaved()
        continue
      }
      saves.failures++
      saves.offline = e instanceof TypeError || navigator.onLine === false
      const transient = saves.offline || !e.status || e.status >= 500 || e.status === 408 || e.status === 429
      saves.error = saves.offline ? '' : e.message || 'unknown error'
      const wait = transient ? Math.min(30000, 2000 * 2 ** Math.min(saves.failures - 1, 4)) : 60000
      saves.retryTimer = setTimeout(pumpSaves, wait)
      break
    } finally {
      saves.sending = null
      renderSaveState()
    }
  }
}

// what the page shows once something is saved
function afterSave(entry, r, live, newer) {
  if (entry.kind === 'set') {
    const i = state.sets.findIndex((x) => x.id === entry.id)
    // keep the fields of a newer edit that is still on its way
    if (i >= 0) state.sets[i] = { ...r, ...(newer ? saves.pending.get(`set:${entry.id}`)?.body || {} : {}) }
    if (state.setView === entry.id && !newer) $('#set-save-state').textContent = `Saved ${fmtDate(r.updatedAt)}`
    renderList()
    renderCourseList()
    if (state.setView === entry.id && !newer) renderSetView()
    driveChanged()
    return
  }
  const row = rowOf(entry.id)
  if (row) row.updatedAt = r.updatedAt
  if (state.current?.id === entry.id) {
    state.current.updatedAt = r.updatedAt
    const parts = live?.parts
    if (parts && state.parts === parts) {
      if (!parts.length) state.parts = null // every part removed: a one-part task again
      state.current.parts = state.parts ? state.parts.map((p) => ({ ...p })) : undefined
      schedulePartTranslations()
    }
    if (!newer && !state.dirty) $('#save-state').textContent = `Saved ${fmtDate(r.updatedAt)}`
    if (versionsOpen()) loadVersions()
    // an edited statement clears its Lean approval on the server (sets.js applyTaskEdit): show that at once
    if (r?.leanState) {
      state.current.lean = r.leanState.lean || undefined
      for (const p of state.parts || []) p.lean = r.leanState.parts.find((x) => x.id === p.id)?.lean || undefined
      if (leanOpen()) renderLean()
    }
    const enChanged = entry.body.promptHtml !== state.saved.en
    const fiChanged = entry.body.promptHtmlFi !== state.saved.fi
    state.saved = { en: entry.body.promptHtml, fi: entry.body.promptHtmlFi }
    if (enChanged || fiChanged) {
      state.pendingFrom = enChanged && fiChanged ? state.editedSide : enChanged ? 'en' : 'fi'
      scheduleTranslate()
    }
    if (searchUi.docs) {
      searchUi.docs.set(entry.id, Search.searchDoc({ ...state.current, parts: state.parts || [] }))
      searchUi.stamp = indexStamp()
    }
  }
  renderList()
  driveChanged()
}

function scheduleSave() {
  state.dirty = true
  $('#save-state').textContent = 'Editing…'
  renderSaveState()
  clearTimeout(state.saveTimer)
  state.saveTimer = setTimeout(flushSave, 700)
}

// the open task's edits go into the queue (synchronous, so it also works while the page is closing)
function captureEdits() {
  clearTimeout(state.saveTimer)
  if (!state.current || !state.dirty) return
  state.dirty = false
  const body = {
    title: $('#title').value.trim() || 'Untitled task',
    subject: $('#subject').value,
    source: $('#source').value.trim(),
    maxPoints: Number($('#max-points').value) || 12,
    guidelines: $('#guidelines').value,
    promptHtml: state.promptHtml,
    promptHtmlFi: state.promptHtmlFi,
    answerHtml: state.answerHtml,
    answerText: state.answerText,
  }
  const parts = state.parts
  if (parts) {
    body.parts = parts.map((p) => ({
      id: p.id, label: p.label, maxPoints: Number(p.maxPoints) || 0,
      promptHtml: p.promptHtml || '', promptHtmlFi: p.promptHtmlFi || '', answerHtml: p.answerHtml || '', answerText: p.answerText || '',
    }))
    if (parts.length) body.maxPoints = Sets.partsTotal(parts)
  }
  const { parts: _sent, ...plain } = body
  Object.assign(state.current, plain)
  // the sidebar shows the change at once
  const row = rowOf(state.current.id)
  if (row) Object.assign(row, { title: body.title, subject: body.subject, source: body.source, maxPoints: body.maxPoints, partCount: state.parts?.length || undefined, answered: Sets.taskStatus({ answerHtml: body.answerHtml, parts: state.parts || [] }).answered })
  queueSave('task', state.current.id, body, { base: state.current.updatedAt, live: { parts } })
  renderList()
}

// hand the edits over and wait for this attempt; offline it returns at once and the queue keeps them
async function flushSave() {
  captureEdits()
  if (waiting().length || saves.attempt) await pumpSaves()
}

// a task opened while its edits wait (offline): show them, not the older copy from the server
function withUnsaved(t) {
  const e = saves.pending.get(`task:${t.id}`)
  if (!e || e.held || e.gone) return t
  return { ...t, ...e.body, parts: e.body.parts ?? t.parts }
}

// ---- the indicator in the top bar, and the list behind it
function renderSaveState() {
  const el = $('#save-indicator')
  if (!el) return
  const list = [...saves.pending.values()]
  const held = list.filter((e) => e.held)
  const gone = list.filter((e) => e.gone)
  const wait = list.filter((e) => !e.held && !e.gone)
  let cls = 'saved'
  let text = 'Saved'
  if (held.length || gone.length || (saves.error && wait.length)) [cls, text] = ['error', 'Not saved']
  else if (saves.offline && wait.length) [cls, text] = ['offline', 'Offline · changes kept']
  else if (state.dirty || wait.length || saves.sending) [cls, text] = ['saving', 'Saving…']
  const show = cls !== 'saved' || state.current || state.setView
  el.classList.toggle('hidden', !show)
  el.className = `save-ind ${cls}${show ? '' : ' hidden'}`
  el.querySelector('.si-text').textContent = text
  el.title = cls === 'saved' ? 'Everything is saved' : cls === 'saving' ? 'Saving your changes' : cls === 'offline' ? 'No connection: your changes are kept in this browser and saved when it is back' : 'Some changes are not saved: open for details'
  // the open task's own line
  if (state.current) {
    const mine = saves.pending.get(`task:${state.current.id}`)
    if (mine?.held) $('#save-state').textContent = 'Unsaved text kept: see the top bar'
    else if (mine?.gone) $('#save-state').textContent = 'Deleted elsewhere: see the top bar'
    else if (mine && saves.offline) $('#save-state').textContent = 'Offline: changes kept'
    else if (mine && saves.error) $('#save-state').textContent = 'Not saved yet'
  }
  if (saves.open) renderSaveMenu()
}

function renderSaveMenu() {
  const menu = $('#save-menu')
  const list = [...saves.pending.values()]
  const name = (e) => `“${esc(e.title || (e.kind === 'set' ? 'Untitled set' : 'Untitled task'))}”`
  const rows = []
  const wait = list.filter((e) => !e.held && !e.gone)
  if (wait.length && saves.offline) rows.push(`<li><p>Offline. ${plural(wait.length, 'change is', 'changes are')} kept in this browser and saved as soon as the connection is back.</p><div class="sm-actions"><button type="button" class="btn small" data-save-act="retry">Try now</button></div></li>`)
  else if (wait.length && saves.error) rows.push(`<li><p>Not saved: ${esc(saves.error)}. Desq tries again by itself; your changes are kept in this browser.</p><div class="sm-actions"><button type="button" class="btn small" data-save-act="retry">Try now</button></div></li>`)
  else if (wait.length) rows.push(`<li><p>Saving ${plural(wait.length, 'change', 'changes')}…</p></li>`)
  for (const e of list.filter((x) => x.held)) {
    rows.push(`<li><p>${name(e)}: text from ${esc(fmtDate(e.at))} that was not saved, but the task was changed elsewhere since.</p><div class="sm-actions"><button type="button" class="btn small primary" data-save-act="use" data-key="${e.kind}:${e.id}">Use my text</button><button type="button" class="btn small" data-save-act="copy" data-key="${e.kind}:${e.id}">Save it as a copy</button></div><p class="hint">“Use my text” keeps the other version under Versions.</p></li>`)
  }
  for (const e of list.filter((x) => x.gone)) {
    rows.push(`<li><p>${name(e)} was deleted elsewhere, so the latest changes could not be saved.</p><div class="sm-actions">${e.kind === 'task' ? `<button type="button" class="btn small primary" data-save-act="copy" data-key="${e.kind}:${e.id}">Save it as a new task</button>` : `<button type="button" class="btn small" data-save-act="drop" data-key="${e.kind}:${e.id}">OK</button>`}</div></li>`)
  }
  if (!rows.length) rows.push(`<li><p>Everything is saved.</p></li>`)
  menu.innerHTML = `<ul>${rows.join('')}</ul>`
}

function toggleSaveMenu(open = !saves.open) {
  saves.open = open
  $('#save-menu').classList.toggle('hidden', !open)
  $('#save-indicator').setAttribute('aria-expanded', String(open))
  if (open) renderSaveMenu()
}

async function saveMenuAction(act, key) {
  const e = key ? saves.pending.get(key) : null
  if (act === 'retry') return pumpSaves()
  if (!e) return
  if (act === 'use') {
    delete e.held
    persistUnsaved()
    await pumpSaves()
    if (state.current?.id === e.id && !saves.pending.has(key)) await reloadOpenTask(e.id)
    toast(`Used your text for “${e.title || 'Untitled task'}”. The other version is under Versions.`)
  } else if (act === 'copy' && e.kind === 'task') {
    const t = await store.create({ ...e.body, title: `${e.body.title || 'Untitled task'} (unsaved copy)` })
    if (e.body.answerHtml || e.body.parts) await store.update(t.id, e.body.parts ? { parts: e.body.parts, answerHtml: e.body.answerHtml, answerText: e.body.answerText } : { answerHtml: e.body.answerHtml, answerText: e.body.answerText })
    saves.pending.delete(key)
    persistUnsaved()
    await loadTasks()
    toast(`Saved as a new task: “${t.title}”.`)
    await openTask(t.id)
  } else if (act === 'drop') {
    saves.pending.delete(key)
    persistUnsaved()
  }
  renderSaveState()
  if (!saves.pending.size) toggleSaveMenu(false)
}

// after loading the notebook: pick up what this tab (before a reload) or a closed tab did not save
async function restoreUnsaved() {
  const me = saveOwner()
  const found = []
  try {
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith(UNSAVED)) continue
      let blob = null
      try {
        blob = JSON.parse(localStorage.getItem(k))
      } catch {}
      const age = Date.now() - (blob?.beat || 0)
      if (!blob || age > 30 * 864e5) {
        localStorage.removeItem(k) // older than a month
        continue
      }
      if (blob.owner !== me) continue // another notebook (account) on this browser
      if (k !== UNSAVED + TAB_ID && age < 30000) continue // another open tab is still on it
      found.push(...(blob.entries || []))
      if (k !== UNSAVED + TAB_ID) localStorage.removeItem(k)
    }
  } catch {}
  if (!found.length) return
  let auto = 0
  for (const e of found) {
    const key = `${e.kind}:${e.id}`
    if (e.held || e.gone) {
      saves.pending.set(key, e)
      continue
    }
    if (e.kind === 'set') {
      const set = state.sets.find((x) => x.id === e.id)
      if (!set) e.gone = true
      saves.pending.set(key, e)
      auto += set ? 1 : 0
      continue
    }
    const row = rowOf(e.id)
    if (!row) {
      e.gone = true
    } else if (row.updatedAt !== e.base) {
      // saved since: by the page before the reload (the same text), or elsewhere (then ask)
      const t = await store.get(e.id).catch(() => null)
      const same = t && Object.keys(e.body).every((f) => JSON.stringify(f === 'parts' ? (t.parts || []).map((p) => ({ id: p.id, label: p.label, maxPoints: Number(p.maxPoints) || 0, promptHtml: p.promptHtml || '', promptHtmlFi: p.promptHtmlFi || '', answerHtml: p.answerHtml || '', answerText: p.answerText || '' })) : t[f] ?? '') === JSON.stringify(e.body[f] ?? ''))
      if (same) continue
      e.held = true
    } else auto++
    saves.pending.set(key, e)
  }
  persistUnsaved()
  renderSaveState()
  const held = [...saves.pending.values()].filter((e) => e.held || e.gone).length
  if (held) toast(`${plural(held, 'change was', 'changes were')} not saved last time: see “Not saved” in the top bar.`)
  else if (auto) toast(`Saving ${plural(auto, 'change', 'changes')} that ${auto === 1 ? 'was' : 'were'} not saved last time.`)
  pumpSaves()
}

function bindSaving() {
  $('#save-indicator').onclick = () => toggleSaveMenu()
  $('#save-menu').addEventListener('click', (e) => {
    const b = e.target.closest('[data-save-act]')
    if (!b) return
    b.disabled = true
    saveMenuAction(b.dataset.saveAct, b.dataset.key).catch((err) => toast('Could not do that: ' + err.message)).finally(() => (b.disabled = false))
  })
  // a click outside closes it (the path is the one at the click: an action may re-render the menu meanwhile)
  document.addEventListener('click', (e) => {
    if (saves.open && !e.composedPath().some((n) => n.id === 'save-menu' || n.id === 'save-indicator')) toggleSaveMenu(false)
  })
  document.addEventListener('keydown', (e) => {
    if (saves.open && e.key === 'Escape') {
      toggleSaveMenu(false)
      $('#save-indicator').focus()
    }
  })
  window.addEventListener('online', () => {
    saves.offline = false
    renderSaveState()
    pumpSaves()
  })
  window.addEventListener('offline', () => {
    saves.offline = true
    renderSaveState()
  })
  // leaving: everything typed goes into the queue (kept in this browser); ask first while it is not saved yet
  window.addEventListener('beforeunload', (e) => {
    captureEdits()
    persistUnsaved()
    if (waiting().length || saves.sending) {
      e.preventDefault()
      e.returnValue = ''
    }
  })
  // a phone may close a hidden tab without any warning: save when it is hidden
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave()
  })
  // keep this tab's copy marked as alive, so another tab does not take it over
  setInterval(() => saves.pending.size && persistUnsaved(), 10000)
}

// ---------------------------------------------------------------- EN | FI task statement
// Both statements have their own editor; the toggle only shows one or the other, so it is instant.
// For the owner the other language is made ahead of time, a few seconds after one of them is saved:
// edit the English and the Finnish follows, edit the Finnish and the English follows.
async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s || '')))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function mountPrompt(lang) {
  if (lang === 'fi') {
    mountEditor('prompt-fi-host', state.promptHtmlFi, (a) => {
      if (a.answerHtml === state.promptHtmlFi) return
      state.promptHtmlFi = a.answerHtml
      state.editedSide = 'fi'
      scheduleSave()
    })
  } else {
    mountEditor('prompt-host', state.promptHtml, (a) => {
      if (a.answerHtml === state.promptHtml) return
      state.promptHtml = a.answerHtml
      state.editedSide = 'en'
      scheduleSave()
    })
  }
}

function scheduleTranslate(delay = 4000) {
  clearTimeout(state.translateTimer)
  if (!state.config?.canTranslate) return
  state.translateTimer = setTimeout(translateIfNeeded, delay)
}

// which statement should the other one follow? null when they are in sync (or it can't be told)
async function translationNeeded(t) {
  const en = state.saved.en || ''
  const fi = state.saved.fi || ''
  const enInSync = t.promptFiSourceHash === (await sha256Hex(en))
  const fiInSync = t.promptFiHash === (await sha256Hex(fi))
  let from = state.pendingFrom
  if (!from) {
    // on opening: only when one is empty, or one was changed elsewhere (e.g. by a task-writing chat)
    if (en.trim() && !fi.trim()) from = 'en'
    else if (fi.trim() && !en.trim()) from = 'fi'
    else if (!enInSync && fiInSync) from = 'en'
    else if (!fiInSync && enInSync && t.promptFiHash) from = 'fi'
  }
  if (from === 'en' && (enInSync || !en.trim())) return null
  if (from === 'fi' && (fiInSync || !fi.trim())) return null
  return from
}

async function translateIfNeeded() {
  const t = state.current
  if (!t || state.translating === t.id || !state.config?.canTranslate) return
  if (unsavedTask(t.id)) return scheduleTranslate(1500) // wait until the latest edit is saved
  const from = await translationNeeded(t)
  if (!from) return
  const target = from === 'en' ? 'fi' : 'en'
  state.pendingFrom = null
  state.translating = t.id
  state.translatingTo = target
  t.translateError = null
  renderLang()
  const targetBefore = target === 'fi' ? state.promptHtmlFi : state.promptHtml
  try {
    const r = await store.translate(t.id, from)
    Object.assign(t, { promptFiSourceHash: r.promptFiSourceHash, promptFiHash: r.promptFiHash })
    if (!r.stale) driveChanged()
    if (r.stale) state.pendingFrom = from
    else if (state.current === t) {
      const targetNow = target === 'fi' ? state.promptHtmlFi : state.promptHtml
      // put the new text in the other editor, unless that one was edited meanwhile
      if (targetNow === targetBefore) {
        if (target === 'fi') state.promptHtmlFi = t.promptHtmlFi = r.promptHtmlFi
        else state.promptHtml = t.promptHtml = r.promptHtml
        state.saved[target] = target === 'fi' ? r.promptHtmlFi : r.promptHtml
        mountPrompt(target)
      }
    }
  } catch (e) {
    t.translateError = e.message
  } finally {
    state.translating = null
    if (state.current === t) {
      renderLang()
      if (!t.translateError && state.pendingFrom) scheduleTranslate(1000)
    }
  }
}

// model output is shown as HTML: keep only harmless markup
const safeHtml = (html) => sanitizeHtml(html)

function renderLang() {
  const fi = state.lang === 'fi'
  document.querySelectorAll('#lang-toggle button').forEach((b) => {
    b.classList.toggle('active', b.dataset.lang === state.lang)
    b.setAttribute('aria-pressed', b.dataset.lang === state.lang)
  })
  $('#prompt-host').classList.toggle('hidden', fi)
  $('#prompt-fi-host').classList.toggle('hidden', !fi)
  for (const p of state.parts || []) {
    document.getElementById(`part-${p.id}-en`)?.classList.toggle('hidden', fi)
    document.getElementById(`part-${p.id}-fi`)?.classList.toggle('hidden', !fi)
  }
  const t = state.current
  const auto = state.config?.canTranslate
  const fx = formulaKeyHint()
  $('#prompt-hint').textContent =
    state.translating === t?.id ? (state.translatingTo === 'fi' ? 'Making the Finnish version…' : 'Making the English version…')
    : t?.translateError ? 'Translation failed: ' + t.translateError
    : auto ? (fi ? `Finnish statement. Edit it and the English one follows. ${fx}` : `English statement. Edit it and the Finnish one follows. ${fx}`)
    : fi ? `Finnish statement (optional). ${fx}`
    : `Paste or write the task statement. ${fx}`
}

function setLang(lang) {
  state.lang = lang === 'fi' ? 'fi' : 'en'
  try {
    localStorage.setItem('desq-lang', state.lang)
  } catch {}
  renderLang()
  if (formulasOpen()) renderFormulas()
}

// ---------------------------------------------------------------- steps
function renderSteps(check) {
  renderStepBadges(state.parts?.length ? null : check)
  const host = $('#tab-steps')
  // a task in parts: the check of each part under its label
  if (state.parts?.length) {
    if (!state.parts.some((p) => p.lastCheck?.results?.length)) {
      host.innerHTML = checksHeld()
        ? `<p class="muted">${heldText()} The grading still checks the steps.</p>`
        : '<p class="muted">No steps checked yet. Run “Check steps”: each part is checked on its own.</p>'
      return
    }
    host.innerHTML = state.parts
      .map((p) => `<h3 class="part-steps-head">Part ${esc(p.label)})</h3>${p.lastCheck?.results?.length ? stepsHtml(p.lastCheck) : '<p class="muted">Not checked yet.</p>'}`)
      .join('')
    return
  }
  if (!check || !check.results?.length) {
    host.innerHTML = checksHeld()
      ? `<p class="empty">${heldText()} The grading still checks the steps.</p>`
      : state.current?.subject === 'Physics'
        ? '<p class="empty">Run “Check steps” to check each line: the unit and the value of every “=”, and the values you put into a formula. Write units as text or after a space (12 N).</p>'
        : '<p class="empty">Run “Check steps” to compare each formula with the one before it. Write one step per formula; text between formulas such as ⇔ or ⇒ is taken into account.</p>'
    return
  }
  host.innerHTML = stepsHtml(check)
}
function stepsHtml(check) {
  const counts = { ok: 0, warn: 0, error: 0 }
  for (const r of check.results) if (r.status in counts) counts[r.status]++
  const label = { ok: 'OK', warn: 'Check', error: 'Error', info: 'Start', unknown: 'Unverified', help: 'Help' }
  const mark = { ok: 'ok', warn: 'warn', error: 'err', help: 'tip' }
  const unverified = check.results.filter((r) => r.status === 'unknown').length
  return (
    `<div class="step-summary">
      <span class="pill ok">${ic('ok')}${counts.ok} OK</span>
      ${counts.warn ? `<span class="pill warn">${ic('warn')}${counts.warn} to check</span>` : ''}
      ${counts.error ? `<span class="pill error">${ic('close')}${plural(counts.error, 'error', 'errors')}</span>` : ''}
      ${unverified ? `<span class="pill unknown">${unverified} unverified</span>` : ''}
      <span class="muted">${fmtDate(check.at)}</span>
    </div>` +
    check.results
      .map(
        (r) => `<div class="step ${esc(r.status)}">
          <span class="mk ${mark[r.status] || ''}" aria-hidden="true"></span>
          <div class="formula">${mathImg(r.latex)}</div>
          <div class="msg"><span class="badge">${esc(label[r.status] || r.status)}</span>${richText(r.message)}</div>
          ${r.parsed ? `<details class="parsed"><summary>Read as</summary>${mathImg(r.parsed)}</details>` : ''}
        </div>`,
      )
      .join('')
  )
}

async function runCheck({ quiet } = {}) {
  if (!state.current || checksHeld()) return null
  const job = checkJob()
  if (!quiet) {
    setTab('steps')
    revealResults(document.activeElement === $('#check-btn') && '#tab-steps')
  }
  await flushSave()
  return checkTask(job, { quiet })
}
// A run started: on a phone or tablet the results sit below the editor, so they come into view (with the busy
// state in them). A run started from its button by keyboard moves the focus to the panel that gets the result,
// since the button is off while the run lasts and the focus would otherwise fall back to the page.
function revealResults(focusPanel, tab = 'steps') {
  // narrow screens show the answer or the results: the run's tab comes forward
  if (tabsLayout()) setPhoneTab(tab)
  if (focusPanel) $(focusPanel).focus({ preventScroll: true })
}
// narrow screens: Answer, Steps or Grade gets the screen (style.css body[data-ptab])
function setPhoneTab(name) {
  document.body.dataset.ptab = name
  document.querySelectorAll('#phone-tabs [data-ptab]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.ptab === name))
    b.tabIndex = b.dataset.ptab === name ? 0 : -1
  })
  if (name !== 'answer') setTab(name)
}

// ---------------------------------------------------------------- Lean (part C, lean.js)
// The Lean tab: the task's statement as a Lean theorem (the student approves it), then "Verify with Lean", which
// translates the steps into a Lean proof and shows, per step, ✓ proved, ✓ proved with help, ✗ not proved (with
// what Lean could not show) or ? not formalised. A task in parts has this per part.
const leanUi = { status: null, timer: null, busy: {}, err: {}, feedback: {}, token: 0 }
const leanOpen = () => state.current && !$('#tab-lean').classList.contains('hidden')
const leanTargets = () => (state.parts?.length ? state.parts.map((p) => ({ partId: p.id, label: p.label, obj: p })) : [{ partId: null, label: null, obj: state.current }])
const leanTarget = (partId) => leanTargets().find((x) => (x.partId || null) === (partId || null))

async function openLean() {
  renderLean()
  pollLean(true)
  // the stored Lean data may have changed on the server (an edited statement clears the approval)
  const t = state.current
  try {
    const fresh = await store.get(t.id)
    if (state.current !== t) return
    t.lean = fresh.lean
    for (const p of state.parts || []) p.lean = (fresh.parts || []).find((x) => x.id === p.id)?.lean
    renderLean()
  } catch {}
}

// Is Lean awake? Asking wakes it; while it loads Mathlib the tab asks again every 10 seconds.
async function pollLean(now = false) {
  clearTimeout(leanUi.timer)
  if (!state.config?.canLean) return
  if (!now && !leanOpen() && !Object.keys(leanUi.busy).length) return
  try {
    leanUi.status = await store.leanStatus()
  } catch (e) {
    leanUi.status = { ready: false, starting: true, error: e.message }
  }
  if (leanOpen()) renderLeanStatus()
  if (!leanUi.status?.ready) leanUi.timer = setTimeout(() => pollLean(), 10000)
}
const leanReady = async () => {
  for (let i = 0; i < 60 && !leanUi.status?.ready; i++) {
    await pollLean(true)
    if (!leanUi.status?.ready) await new Promise((r) => setTimeout(r, 10000))
  }
  return Boolean(leanUi.status?.ready)
}

function leanStatusHtml() {
  const s = leanUi.status
  if (!s) return '<p class="lean-status muted" role="status">Checking whether Lean is awake…</p>'
  if (s.available === false) return '<p class="lean-status muted">Lean checking is not set up here.</p>'
  if (s.ready) return `<p class="lean-status muted" role="status"><span class="dot ok" aria-hidden="true"></span>Lean is ready${s.lean ? ` · Lean ${esc(s.lean)}` : ''}${s.mathlib ? ` · Mathlib ${esc(String(s.mathlib).slice(0, 12))}` : ''}</p>`
  return '<p class="lean-status muted" role="status"><span class="dot busy" aria-hidden="true"></span>Lean is starting. After a pause it takes a few minutes to load Mathlib; you can keep working meanwhile.</p>'
}
function renderLeanStatus() {
  const el = $('#tab-lean .lean-status')
  if (el) el.outerHTML = leanStatusHtml()
}

// the request body: the statement (or a part's introduction and its own statement) and the answer, as in the editors
function leanBody(partId) {
  const lang = state.lang === 'fi' ? 'fi' : 'en'
  const intro = extractItems(state.promptHtml || state.promptHtmlFi)
  if (!partId) return { lang, promptItems: intro, items: extractItems(state.answerHtml) }
  const p = state.parts.find((x) => x.id === partId)
  return { lang, partId, promptItems: intro, partPromptItems: extractItems(p.promptHtml || p.promptHtmlFi), items: extractItems(p.answerHtml) }
}

// busy, errors and feedback per task and part: a run keeps going (and its state stays with its task) when another
// task is opened
const leanKey = (partId, id = state.current?.id) => `${id}--${partId || 'task'}`
async function leanDo(partId, action, extra = {}) {
  const t = state.current
  const key = leanKey(partId, t.id)
  if (leanUi.busy[key]) return
  leanUi.busy[key] = action
  leanUi.err[key] = null
  renderLean()
  try {
    await flushSave()
    if ((action === 'statement' || action === 'run') && !(await leanReady())) throw new Error('Lean did not start. Try again in a few minutes.')
    let r
    for (let tries = 0; ; tries++) {
      try {
        r = await store.lean(t.id, { action, ...leanBody(partId), ...extra })
        break
      } catch (e) {
        // the checker went to sleep between the status and the request: wait for it and try once more
        if (!/Lean is starting/.test(e.message) || tries) throw e
        leanUi.status = { ready: false, starting: true }
        if (!(await leanReady())) throw e
      }
    }
    const x = state.current?.id === t.id && leanTarget(partId)
    if (x) x.obj.lean = r.lean
    if (action === 'statement') leanUi.feedback[key] = null
    driveChanged()
  } catch (e) {
    leanUi.err[key] = e.message
  } finally {
    delete leanUi.busy[key]
    if (state.current?.id === t.id) renderLean()
  }
}

function renderLean() {
  const host = $('#tab-lean')
  if (!state.current || !host) return
  const targets = leanTargets()
  const parts = targets.length > 1 || targets[0].partId
  host.innerHTML =
    leanStatusHtml() +
    targets.map((x) => `<section class="lean-target" data-part="${esc(x.partId || '')}">${parts ? `<h3 class="part-steps-head">Part ${esc(x.label)})</h3>` : ''}${leanTargetHtml(x)}</section>`).join('') +
    leanHelpHtml()
}

function leanTargetHtml({ partId, obj }) {
  const key = leanKey(partId)
  const lean = obj?.lean || null
  const busy = leanUi.busy[key]
  const err = leanUi.err[key] ? `<div class="error-box">${esc(leanUi.err[key])}</div>` : ''
  if (busy === 'statement') return `<p class="muted" role="status">Writing the task as a Lean theorem and checking that Lean can read it…</p><div class="skel-block" aria-hidden="true"><span class="skel w75"></span><span class="skel w60"></span></div>`
  if (!lean) {
    return `${err}<p class="muted">Lean checks a formal version of your steps against a theorem made from the task statement. First Desq writes that theorem; you check that it says what the task says.</p>
      <button type="button" class="btn" data-lean="statement">Formalise the task</button>`
  }
  if (lean.suitable === false) {
    return `${err}<p><strong>Not suitable for this task.</strong> ${esc(lean.reason || '')}</p>
      <p class="muted">Lean is strong on algebra, inequalities, number theory, sequences and basic analysis, and weak on geometry and word problems. The grader still checks the whole answer.</p>
      <button type="button" class="link-btn" data-lean="statement">Try formalising it anyway</button>`
  }
  const approved = Boolean(lean.approvedAt)
  const fb = leanUi.feedback[key]
  let html = `${err}<div class="lean-statement ${approved ? 'approved' : ''}">
      <p class="lean-readable">${esc(lean.readable || '')}</p>
      <details class="lean-code"><summary>The theorem in Lean</summary><pre>${esc(lean.statement)}</pre>${lean.answerType ? `<p class="muted">ANSWER stands for your final answer (${esc(lean.answerType)}): Lean fills it in from your steps, so the statement does not give the answer away.</p>` : ''}</details>
      ${approved ? `<p class="lean-approved"><span aria-hidden="true">✓</span> You approved this statement ${fmtDate(lean.approvedAt)}. <button type="button" class="link-btn" data-lean="change">Change it</button></p>` : ''}
    </div>`
  if (!approved) {
    html += `${lean.statementEdited ? '<p class="muted">The task statement was edited, so check this again.</p>' : ''}
      <p class="muted">Does this say exactly what the task asks, with all its conditions? A wrong statement makes every check meaningless.</p>
      <div class="lean-actions"><button type="button" class="btn primary" data-lean="approve">Approve</button>
      <button type="button" class="btn" data-lean="change">It's not right…</button></div>`
  }
  if (fb != null) {
    html += `<div class="lean-feedback"><label for="lean-fb-${esc(key)}">What is wrong with it? (optional)</label>
      <textarea id="lean-fb-${esc(key)}" rows="2" data-fb="${esc(key)}" placeholder="For example: x must be positive">${esc(fb)}</textarea>
      <div class="lean-actions"><button type="button" class="btn" data-lean="restatement">Formalise again</button> <button type="button" class="link-btn" data-lean="cancel">Cancel</button></div></div>`
  }
  if (!approved) return html
  const held = checksHeld()
  html += `<div class="lean-actions"><button type="button" class="btn primary" data-lean="run" ${busy || held ? 'disabled' : ''} ${held ? `title="${esc(heldText())}"` : ''}>${busy === 'run' ? 'Verifying…' : 'Verify with Lean'}</button>${held ? ` <span class="muted">${esc(heldText())}</span>` : ''}</div>`
  if (busy === 'run') html += `<p class="muted" role="status">Translating your steps into Lean and checking each one. This takes about a minute.</p><div class="skel-block" aria-hidden="true"><span class="skel w90"></span><span class="skel w75"></span><span class="skel w85"></span></div>`
  else if (lean.lastRun) html += leanRunHtml(lean.lastRun, obj)
  return html
}

const LEAN_BADGE = { ok: ['ok', '✓ Proved'], help: ['help', '✓ Proved with help'], fail: ['error', '✗ Not proved'], none: ['unknown', '? Not formalised'] }

function leanRunHtml(run, obj) {
  if (run.unsuitable) return `<p class="muted">${esc(run.reason || 'Lean could not check this answer.')}</p>`
  const c = Lean.counts(run.results)
  const answerItems = extractItems(obj === state.current ? state.answerHtml : obj.answerHtml)
  const changed = run.stepsKey && run.stepsKey !== Lean.stepsKey(Lean.studentSteps(answerItems).steps)
  const verdict = run.proved
    ? run.ok
      ? '<p class="lean-verdict ok"><span aria-hidden="true">✓</span> Lean proved the whole theorem from your steps.</p>'
      : '<p class="lean-verdict help"><span aria-hidden="true">✓</span> Lean proved the theorem, but some steps needed help.</p>'
    : '<p class="lean-verdict error"><span aria-hidden="true">✗</span> Lean could not prove the theorem from your steps.</p>'
  const findingFor = (n) => (run.findings || []).filter((f) => f.step === n)
  const rows = (run.results || [])
    .map((r) => {
      const [cls, label] = LEAN_BADGE[r.status] || ['unknown', r.status]
      const extra =
        r.status === 'fail'
          ? `${r.explanation ? `<p>${esc(r.explanation)}</p>` : ''}${r.claim ? `<p class="lean-claim">Lean could not show: <code>${esc(r.claim)}</code></p>` : ''}${r.goal ? `<p class="lean-claim">Goal left: <code>${esc(r.goal)}</code></p>` : ''}${r.message ? `<details class="parsed"><summary>Lean's message</summary><pre>${esc(r.message)}</pre></details>` : ''}`
          : r.status === 'help'
            ? '<p class="muted">The step is right, but Lean needed a stronger tactic or a helper lemma than the reasoning written here.</p>'
            : r.status === 'none'
              ? `<p class="muted">${esc(r.note || 'Not formalised.')}</p>`
              : ''
      const finds = findingFor(r.n)
        .map((f) => `<p class="lean-finding"><strong>${f.kind === 'conclusion' ? 'The steps do not reach the claim.' : 'Finding.'}</strong> ${esc(f.text)}${f.goal ? ` <code>${esc(f.goal)}</code>` : ''}</p>`)
        .join('')
      return `<div class="step ${cls}"><div class="formula">${mathImg(r.latex)}</div><div class="msg"><span class="badge">${label}</span>${extra}${finds}</div></div>`
    })
    .join('')
  const loose = (run.findings || []).filter((f) => f.step == null || !(run.results || []).some((r) => r.n === f.step))
  return `<div class="lean-run">
    ${verdict}
    ${changed ? '<p class="muted"><strong>Your answer changed since this check.</strong> Verify again to check the new version; the grader only sees a Lean result that matches the answer.</p>' : ''}
    <div class="step-summary">
      <span class="pill ok">${c.ok} proved</span>${c.help ? `<span class="pill help">${c.help} with help</span>` : ''}
      <span class="pill error">${c.fail} not proved</span><span class="pill unknown">${c.none} not formalised</span>
      <span class="muted">${fmtDate(run.at)}</span>
    </div>
    ${run.answerReadable ? `<p class="muted">Your final answer, as Lean read it: <strong>${esc(run.answerReadable)}</strong></p>` : ''}
    ${rows}
    ${loose.map((f) => `<p class="lean-finding">${esc(f.text)}${f.message ? `<details class="parsed"><summary>Lean's message</summary><pre>${esc(f.message)}</pre></details>` : ''}</p>`).join('')}
    ${run.source ? `<details class="lean-code"><summary>The Lean file</summary><pre>${esc(run.source)}</pre></details>` : ''}
    <p class="muted lean-versions">${run.leanVersion ? `Lean ${esc(run.leanVersion)}` : ''}${run.mathlibRev ? ` · Mathlib ${esc(String(run.mathlibRev).slice(0, 12))}` : ''}</p>
  </div>`
}

function leanHelpHtml() {
  return `<details class="lean-help"><summary>What Lean checks</summary><ul>
    <li>Lean checks the formal skeleton of your answer: each formula step is translated into Lean and has to be proved from the steps before it. Your explanations in words are not checked by Lean; the grader reads them.</li>
    <li><strong>✓ Proved</strong> means Lean proved that step of the formal version. The statement you approved is what makes this meaningful, so read it carefully before approving.</li>
    <li><strong>✗ Not proved</strong> means Lean could not prove the step from what came before: often a lost solution, a missing condition (dividing by something that can be zero, squaring both sides) or a missing case.</li>
    <li><strong>? Not formalised</strong> means the step was only words, a picture, or too far for the standard tactics. It is not marked wrong.</li>
    <li><strong>✓ Proved with help</strong> means the step is right, but Lean needed a stronger tactic than your written reasoning. It is shown apart from your own ✓.</li>
    <li>Lean and Mathlib are strong on algebra, inequalities, number theory, sequences and series, and basic real analysis (limits, derivatives, integrals). They are weak on synthetic geometry and on word problems that need modelling; for those the Lean tab says the task is not suitable rather than giving a false ✗.</li>
    <li>Each formalisation and each check counts as one grading in the daily allowance.</li>
  </ul></details>`
}

function bindLean() {
  $('#tab-lean').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lean]')
    if (!b || !state.current) return
    const partId = b.closest('.lean-target')?.dataset.part || null
    const key = leanKey(partId)
    const x = leanTarget(partId)
    const act = b.dataset.lean
    if (act === 'statement') leanDo(partId, 'statement')
    else if (act === 'approve') leanDo(partId, 'approve', { statement: x?.obj?.lean?.statement })
    else if (act === 'run') leanDo(partId, 'run')
    else if (act === 'change') {
      leanUi.feedback[key] = ''
      renderLean()
      $(`#lean-fb-${key}`)?.focus()
    } else if (act === 'cancel') {
      leanUi.feedback[key] = null
      renderLean()
    } else if (act === 'restatement') leanDo(partId, 'statement', { feedback: leanUi.feedback[key] || '' })
  })
  $('#tab-lean').addEventListener('input', (e) => {
    if (e.target.dataset.fb) leanUi.feedback[e.target.dataset.fb] = e.target.value
  })
}

// ---------------------------------------------------------------- grading
function renderGrade(entry) {
  const host = $('#tab-grade')
  if (Sets.gradingWaits(setOfCurrent())) {
    host.innerHTML = `<p class="muted">${Sets.GRADING_WAITS} Until then the results stay hidden.</p>`
    return
  }
  if (!entry) {
    host.innerHTML = state.config?.hasApiKey
      ? '<p class="empty">No grading yet. “Grade answer” gives points per criterion and what would earn full points.</p>'
      : '<p class="empty">Add your API key to the <code>.env</code> file in the app folder (ANTHROPIC_API_KEY=…) and restart the app to enable grading.</p>'
    return
  }
  // the numbers are numbers whatever the stored grading holds (they go into the page as they are)
  const g = { ...entry.result, points: Number(entry.result.points) || 0, max_points: Number(entry.result.max_points) || 0 }
  const fa = g.final_answer || {}
  const faCls = fa.correct === true ? 'yes' : fa.correct === false ? 'no' : ''
  const faLabel = !fa.stated ? 'No clear final answer' : fa.correct === true ? 'Final answer correct' : fa.correct === false ? 'Final answer wrong' : 'Final answer'
  const full = g.points >= g.max_points
  const quality = Number.isFinite(g.quality) ? Math.max(0, Math.min(100, g.quality)) : null
  const t = state.current
  const official = Boolean(entry.official || (entry.id && t?.officialGrade?.gradingId === entry.id))
  const scoredTask = t?.officialGrade || (t && Sets.effectiveMode(t, setOf(rowOf(t.id) || t)) === 'scored')
  const og = t?.officialGrade
  const snapshot = official && og
    ? og.parts?.length
      ? og.parts.map((p) => `<h4>${esc(p.label)})</h4>${safeHtml(p.answerHtml)}`).join('')
      : safeHtml(og.answerHtml)
    : ''
  const pct = g.max_points > 0 ? Math.max(0, Math.min(100, Math.round((100 * g.points) / g.max_points))) : 0
  host.innerHTML = `
    ${official ? `<div class="official-tag">${ic('lock')}Official score · locked</div>` : scoredTask ? '<div class="official-tag practice">Practice grading</div>' : ''}
    <div class="g-top score"><div class="ring" style="background: conic-gradient(var(--${full ? 'ok' : 'accent-text'}) ${pct}%, var(--track) 0)" role="img" aria-label="${g.points} of ${g.max_points} points"><div class="ring-in"><b class="num">${g.points}</b><span class="den">/ ${g.max_points}</span></div></div>
      <div class="g-bars"><div class="row"><span class="muted">Points</span><b>${pct}%</b></div><div class="bar ok" aria-hidden="true"><i style="width:${pct}%"></i></div>
      ${quality != null ? `<div class="row"><span class="muted" title="How close the answer is to a model answer, mathematics and written reasoning together">Quality</span><b class="quality">${quality}</b></div><div class="bar pur" aria-hidden="true"><i style="width:${quality}%"></i></div>` : ''}</div></div>
    ${official && snapshot ? `<details class="submitted"><summary>Answer as submitted</summary><div class="snap">${snapshot}</div></details>` : ''}
    <p class="verdict">${richText(g.verdict)}</p>
    ${Array.isArray(g.parts) && g.parts.length ? `<div class="g-section"><h3>Points per part</h3>${g.parts
      .map((p) => `<div class="crit"><span>Part ${esc(p.label)})</span><span class="pts">${esc(p.points)}/${esc(p.max_points)}</span><span class="c-comment">${richText(p.comments)}</span></div>`)
      .join('')}</div>` : ''}
    <div class="fa ${faCls}"><strong>${faLabel}.</strong> ${richText(fa.comment)}</div>
    ${improvementsHtml(g, full)}
    <div class="g-section"><h3>Points</h3>
      ${(g.criteria || [])
        .map(
          (c) => `<div class="crit"><span class="mk ${Number(c.awarded) >= Number(c.possible) ? 'ok' : Number(c.awarded) > 0 ? 'warn' : 'err'}" aria-hidden="true"></span><span>${richText(c.criterion)}</span><span class="pts">${esc(c.awarded)}/${esc(c.possible)}</span>
          ${c.comment ? `<span class="c-comment">${richText(c.comment)}</span>` : ''}</div>`,
        )
        .join('')}
    </div>
    ${(g.issues || []).length ? `<div class="g-section"><h3>Issues</h3>
      ${g.issues
        .map(
          (i) => `<div class="issue ${i.severity === 'major' ? 'major' : 'minor'}"><div class="i-head">${esc(i.severity)} · ${esc(String(i.type).replace('_', ' '))}</div>
          <div>${richText(i.step)}</div><div>${richText(i.explanation)}</div>
          <div class="i-fix"><strong>Fix:</strong> ${richText(i.fix)}</div></div>`,
        )
        .join('')}</div>` : ''}
    ${(g.strengths || []).length ? `<div class="g-section"><h3>Strengths</h3><ul class="plain">${g.strengths.map((s) => `<li>${richText(s)}</li>`).join('')}</ul></div>` : ''}
    ${g.to_full_points && !full ? `<div class="g-section"><h3>For full points</h3><p>${richText(g.to_full_points)}</p></div>` : ''}
    ${nextOnPathHtml()}
    ${state.member ? '' : `<div class="note guest-note">This page is saved in this browser only. <button type="button" class="lnk" data-signin>Sign in with Google</button> to keep it, track your progress and follow a path through the lobbies.</div>`}
    <div class="usage">${esc(entry.model)} · ${fmtDate(entry.at)}${entry.usage ? ` · ${entry.usage.input_tokens} in / ${entry.usage.output_tokens} out tokens` : ''}</div>`
}
// Narrow screens, the Grade tab with a grading on it: the bar at the bottom offers what comes after a grade (Try
// again, and the next task of the set or grading again) instead of Check steps / Grade answer
function nextUngraded(t) {
  const set = t ? setOf(rowOf(t.id) || t) : null
  if (!set || hideScores(set)) return null
  const ts = tasksOf(set)
  const i = ts.findIndex((x) => x.id === t.id)
  return [...ts.slice(i + 1), ...ts.slice(0, Math.max(0, i))].find((x) => x.lastScore == null) || null
}
function renderGradeBar() {
  const t = state.current
  const shown = Boolean(t && $('#tab-grade .g-top'))
  $('#results').toggleAttribute('data-graded', shown)
  if (!shown) return
  const next = nextUngraded(t)
  const b = $('#gb-next')
  b.dataset.next = next?.id || ''
  b.innerHTML = next ? `Next task${ic('next')}` : 'Grade again'
  b.disabled = !next && $('#grade-btn').disabled
}
// "Next on your path": the next task of the set that is not graded yet (signed in)
function nextOnPathHtml() {
  const t = state.current
  if (!t || !state.member) return ''
  const set = setOf(rowOf(t.id) || t)
  if (!set || hideScores(set)) return ''
  const ts = tasksOf(set)
  const n = nextUngraded(t)
  const left = ts.filter((x) => x.lastScore == null && x.id !== t.id).length
  if (!n) return `<div class="note next-card a-${areaOf(set.lobby)}"><div class="eyebrow" style="margin-bottom: 6px">Next on your path</div><p>Every task of ${esc(setLabel(set) || 'this set')} is graded.</p>${set.lobby ? `<a class="lnk" href="#lobby=${esc(set.lobby)}/${esc(set.topic)}">The next level →</a>` : `<a class="lnk" href="#set=${esc(set.id)}">The set →</a>`}</div>`
  return `<div class="note next-card a-${areaOf(set.lobby)}"><div class="eyebrow" style="margin-bottom: 6px">Next on your path</div>
    <div class="row"><span class="tile" aria-hidden="true">${esc(set.lobby ? glyphOf(set.lobby) : AREA_GLYPH.none)}</span><span>Task ${ts.indexOf(n) + 1} of ${ts.length} · ${esc(n.title || 'Untitled task')}<span class="ns">${left === 1 ? `One more task finishes ${esc(setLabel(set) || 'the set')}` : `${left} tasks left in ${esc(setLabel(set) || 'the set')}`}</span></span></div>
    <a class="lnk" href="#${esc(n.id)}" style="display: inline-block; margin-top: 8px">Next task →</a></div>`
}

// "How to improve": shown whenever the answer is not flawless, also at full points
const TIP_GROUPS = [
  ['points', 'Costs points'],
  ['clarity', 'Clearer for the grader'],
  ['polish', 'Polish'],
]
function improvementsHtml(g, full) {
  const tips = Array.isArray(g.improvements) ? g.improvements : []
  if (!tips.length) {
    return full && Array.isArray(g.improvements) ? '<div class="improve perfect"><h3>How to improve</h3><p>Nothing to add: this is a model answer.</p></div>' : ''
  }
  const groups = TIP_GROUPS.map(([key, label]) => {
    const list = tips.filter((t) => (t.priority || 'clarity') === key)
    if (!list.length) return ''
    return `<div class="tip-group ${key}"><div class="tip-label">${label}</div><ul>${list
      .map((t) => `<li>${richText(t.tip)}${t.example ? `<div class="tip-example">${richText(t.example)}</div>` : ''}</li>`)
      .join('')}</ul></div>`
  }).join('')
  const intro = full
    ? 'Full points, but not a perfect answer yet. These would make it closer to a model answer:'
    : 'Most important first:'
  return `<div class="improve"><h3>How to improve</h3><p class="muted">${intro}</p>${groups}</div>`
}

// the other attempts at the same task: the original and its copies (copyOf), newest first
function attemptsHtml() {
  const t = state.current
  if (!t) return ''
  const root = t.copyOf || t.id
  const others = state.tasks.filter((x) => x.id !== t.id && (x.id === root || x.copyOf === root)).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
  if (!others.length) return ''
  return `<h3 class="attempts-head">Earlier attempts</h3><ul class="attempts">${others
    .map((x) => {
      const hide = hideScores(setOf(x))
      const score = x.lastScore != null && !hide ? `<span class="h-pts">${x.lastScore}/${x.maxPoints || 12}</span>` : `<span class="muted small">${x.lastScore != null ? 'graded' : 'not graded'}</span>`
      return `<li><a href="#${esc(x.id)}" data-attempt="${esc(x.id)}">${esc(x.title || 'Untitled task')}</a><span class="muted small">${esc(fmtDate(x.gradedAt || x.createdAt))}</span>${score}</li>`
    })
    .join('')}</ul>`
}
function renderHistory() {
  const host = $('#tab-history')
  const gs = state.current?.gradings || []
  if (gs.length && Sets.gradingWaits(setOfCurrent())) {
    host.innerHTML = '<p class="muted">Hidden until the exam is submitted.</p>'
    return
  }
  if (!gs.length) {
    host.innerHTML = '<p class="muted">No gradings yet. Every grading is kept here with a snapshot of the answer it graded.</p>' + attemptsHtml()
    return
  }
  const max = Number(state.current.maxPoints) || 12
  const isOfficial = (g) => Boolean(g.official || (g.id && state.current.officialGrade?.gradingId === g.id))
  host.innerHTML =
    historyChart(gs, max, isOfficial) +
    gs
      .map((g, i) => ({ g, i }))
      .reverse()
      .map(({ g, i }) => `<button type="button" class="hist" data-i="${i}"><span>${fmtDate(g.at)}${isOfficial(g) ? '<span class="h-tag">Official</span>' : ''}</span><span class="h-pts ${scoreClass(g.result.points, g.result.max_points)}">${g.result.points}/${g.result.max_points}</span></button>`)
      .join('') +
    attemptsHtml()
}
// The scores of a task's gradings, oldest first: one column per grading (the last 40) on a 0 to full-marks scale,
// the latest in the space colour with its score on top (while the columns are wide enough), the earlier ones a lighter step. Each column opens its
// grading; the list below is the table view.
function historyChart(all, maxDefault, isOfficial) {
  const first = Math.max(0, all.length - 40)
  const gs = all.slice(first)
  const maxOf = (g) => Number(g.result.max_points) || maxDefault
  const sameMax = gs.every((g) => maxOf(g) === maxOf(gs[0]))
  const m = maxOf(gs[0])
  // gridlines at 0, half and full marks: in points when every grading had the same maximum, else in per cent
  const ticks = sameMax ? [m, m % 2 ? null : m / 2, 0] : ['100%', '50%', '0%']
  const day = (at) => fmtDate(at).replace(/\s+\d{1,2}:\d{2}$/, '')
  const time = (at) => (fmtDate(at).match(/\d{1,2}:\d{2}$/) || [''])[0]
  const oneDay = day(gs[0].at) === day(gs.at(-1).at)
  const xLabel = (g) => (oneDay ? time(g.at) || day(g.at) : day(g.at))
  const cols = gs
    .map((g, k) => {
      const i = first + k
      const pts = g.result.points
      const pct = Math.max(0, Math.min(100, (100 * pts) / maxOf(g)))
      const latest = k === gs.length - 1
      const tip = `${fmtDate(g.at)} · ${pts}/${maxOf(g)}${isOfficial(g) ? ' · Official' : ''}`
      // the tooltip leans inwards near the ends, so it stays inside the panel
      const side = latest && gs.length > 1 ? ' tip-end' : k === 0 || k < gs.length / 3 ? ' tip-start' : k >= (2 * gs.length) / 3 ? ' tip-end' : ''
      return `<button type="button" class="hc-col${latest ? ' latest' : ''}${side}" data-i="${i}" data-tip="${esc(tip)}" aria-label="${esc(tip)}. Open this grading" style="--h:${pct.toFixed(1)}%">${latest && gs.length <= 8 ? `<span class="hc-val">${pts}/${maxOf(g)}</span>` : ''}<span class="hc-bar"></span></button>`
    })
    .join('')
  const label = `Scores of ${gs.length === 1 ? 'the grading' : `the last ${gs.length} gradings, oldest first`}: ${gs.map((g) => `${g.result.points}/${maxOf(g)}`).join(', ')}`
  return `<figure class="hchart" role="group" aria-label="${esc(label)}">
    <div class="hc-y" aria-hidden="true">${ticks.map((t) => `<span>${t ?? ''}</span>`).join('')}</div>
    <div class="hc-plot"><div class="hc-grid" aria-hidden="true"><i></i><i></i><i></i></div><div class="hc-cols">${cols}<div class="hc-x" aria-hidden="true"><span>${esc(xLabel(gs[0]))}</span>${gs.length > 1 ? `<span>${esc(xLabel(gs.at(-1)))}</span>` : ''}</div></div></div>
  </figure>`
}

const GRADE_BUSY =
  '<p class="muted" role="status">Checking steps and grading the whole answer…</p><div class="skel-block" aria-hidden="true"><span class="skel w40"></span><span class="skel w90"></span><span class="skel w75"></span><span class="skel w60"></span><span class="skel w85"></span></div>'
// Grades the open task. Several gradings can run at once (one per task): the result goes to the task it was
// started for and shows only if that task is open; otherwise a toast says it is ready and opens it.
async function runGrade() {
  if (!state.current) return
  if (!state.config?.hasApiKey) {
    renderGrade(null)
    setTab('grade')
    return
  }
  const t0 = state.current
  const id = t0.id
  if (gradingNow.has(id)) return
  if (Sets.gradingWaits(setOfCurrent())) {
    setTab('grade')
    $('#tab-grade').innerHTML = `<p class="muted">${Sets.GRADING_WAITS}</p>`
    return
  }
  if (Sets.effectiveMode(t0, setOfCurrent()) === 'scored' && !t0.officialGrade && !confirm("Scored task: your first grading counts and can't be redone.")) return
  // what is graded is what the editors hold now, whichever task is open when the result comes back
  const title = $('#title').value.trim() || t0.title || 'Untitled task'
  const req = gradeRequest(state)
  const job = checksHeld(t0) ? null : checkJob()
  const pressed = document.activeElement === $('#grade-btn')
  gradingNow.set(id, { title })
  updateCheckButtons()
  setTab('grade')
  $('#tab-grade').innerHTML = GRADE_BUSY
  revealResults(pressed && '#tab-grade', 'grade')
  renderList()
  try {
    await flushSave()
    if (job) await checkTask(job, { quiet: true })
    const { after, ...entry } = await store.grade(id, req.items, req.promptItems, req.extra)
    gradingNow.delete(id)
    const open = openCopy(id)
    for (const t of new Set([t0, open])) {
      if (!t) continue
      // a copy opened after the server saved the grading has it already
      if (!(t.gradings || []).some((g) => (entry.id && g.id === entry.id) || g.at === entry.at)) t.gradings = [...(t.gradings || []), entry]
      if (after) {
        t.officialGrade = after.officialGrade || undefined
        if (after.lastCheck) t.lastCheck = after.lastCheck
      }
    }
    if (after && open) {
      for (const pc of after.partChecks || []) {
        const p = state.parts?.find((x) => x.id === pc.id)
        if (p && pc.lastCheck) p.lastCheck = pc.lastCheck
      }
    }
    driveChanged()
    const ref = open || t0
    const row = rowOf(id)
    if (row) {
      row.lastScore = ref.officialGrade ? ref.officialGrade.points : entry.result.points
      row.officialPoints = ref.officialGrade?.points
      row.gradedAt = entry.at
    }
    if (open) {
      if ((open.guidelines || '').trim()) $('#guidelines-block').open = true
      if (after) {
        renderSteps(open.lastCheck)
        renderScoreLine()
        renderModeSelect()
      }
      renderGrade(entry)
      renderHistory()
    }
    if (!taskShown(id)) toast(`Grading ready: ${title} ${entry.result.points}/${entry.result.max_points}`, null, { open: () => openTaskAnywhere(id) })
  } catch (e) {
    gradingNow.delete(id)
    if (openCopy(id)) $('#tab-grade').innerHTML = `<div class="error-box">${esc(e.message)}</div>`
    if (!taskShown(id)) toast(`Grading failed: ${title}: ${e.message}`, null, { open: () => openTaskAnywhere(id) })
  } finally {
    gradingNow.delete(id)
    updateCheckButtons()
    renderList()
  }
}

// ---------------------------------------------------------------- tabs, events
function setTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => {
    const on = b.dataset.tab === name
    b.classList.toggle('active', on)
    b.setAttribute('aria-selected', String(on))
    b.tabIndex = on ? 0 : -1
  })
  for (const t of ['steps', 'grade', 'lean', 'history', 'versions']) $('#tab-' + t).classList.toggle('hidden', t !== name)
  // narrow screens: History, Versions or Lean bring the results forward (no phone tab is theirs)
  if (!['steps', 'grade'].includes(name) && document.body.dataset.ptab) {
    document.body.dataset.ptab = 'more'
    document.querySelectorAll('#phone-tabs [data-ptab]').forEach((b) => b.setAttribute('aria-selected', 'false'))
  }
  // the phone tabs follow a tab picked while the results show
  if ((name === 'steps' || name === 'grade') && document.body.dataset.ptab && document.body.dataset.ptab !== 'answer') {
    document.body.dataset.ptab = name
    document.querySelectorAll('#phone-tabs [data-ptab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.ptab === name)))
  }
  if (name === 'versions') loadVersions()
  if (name === 'lean') openLean()
}

// ---------------------------------------------------------------- version history (B2, versions.js)
// The last 50 saved versions of the task's editable fields. A preview shows what restoring one would change
// (red goes away, green comes back); "Restore" applies it, which is itself a new version, so it can be undone.
const versionsUi = { taskId: null, list: [], key: null, token: 0, ptoken: 0 }
let mdModule = null
const loadMd = () => (mdModule ||= import('./mdconv.js').catch((e) => {
  mdModule = null
  throw e
}))
const versionsOpen = () => state.current && !$('#tab-versions').classList.contains('hidden')
function fmtWhen(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const today = new Date()
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === today.toDateString()) return `Today ${time}`
  if (d.toDateString() === new Date(today - 864e5).toDateString()) return `Yesterday ${time}`
  return fmtDate(iso)
}
async function loadVersions() {
  const t = state.current
  if (!t) return
  const host = $('#tab-versions')
  const token = ++versionsUi.token
  if (versionsUi.taskId !== t.id) {
    versionsUi.taskId = t.id
    versionsUi.key = null
    versionsUi.list = []
    host.innerHTML = '<p class="muted">Loading versions…</p>'
  }
  if (state.dirty) await flushSave()
  let list
  try {
    list = await store.listVersions(t.id)
  } catch (e) {
    if (token === versionsUi.token) host.innerHTML = `<div class="error-box">${esc(e.message)}</div>`
    return
  }
  if (token !== versionsUi.token || state.current?.id !== t.id) return
  const same = list.length === versionsUi.list.length && list.every((v, i) => v.key === versionsUi.list[i].key && v.savedAt === versionsUi.list[i].savedAt)
  versionsUi.list = list
  if (!list.length) {
    host.innerHTML = '<p class="muted">No earlier versions yet. Desq keeps the last 50 saved versions of this task (your edits, edits made in Google Drive, and restores), so you can go back to any of them.</p>'
    return
  }
  if (same && host.querySelector('.versions')) return
  if (!list.some((v) => v.key === versionsUi.key)) versionsUi.key = (list[1] || list[0]).key
  renderVersions()
}
function renderVersions() {
  const { list, key } = versionsUi
  $('#tab-versions').innerHTML =
    `<ol class="versions" aria-label="Saved versions, newest first">${list
      .map(
        (v, i) => `<li><button type="button" class="version${v.key === key ? ' active' : ''}" data-key="${v.key}" aria-pressed="${v.key === key}">
          <span class="v-time">${esc(fmtWhen(v.savedAt))}</span><span class="v-via">${i === 0 ? '<span class="v-now">Now</span>' : ''}${esc(Versions.VIA_LABEL[v.via] || 'Saved')}</span></button></li>`,
      )
      .join('')}</ol><div class="version-preview" id="version-preview"></div>`
  if (key) showVersion(key)
}
function diffHtml(a, b) {
  const ops = Versions.diffWords(a, b)
  return ops
    .map(([op, text], i) => {
      if (op === '+') return `<ins>${esc(text)}</ins>`
      if (op === '-') return `<del>${esc(text)}</del>`
      if (text.length <= 240) return esc(text)
      // a long stretch that stays the same: only its ends
      const head = i === 0 ? '' : text.slice(0, 90)
      const tail = i === ops.length - 1 ? '' : text.slice(-90)
      return `${esc(head)}<span class="diff-gap" aria-label="unchanged text"> … </span>${esc(tail)}`
    })
    .join('')
}
// the open task as it is in the editors (saved: loadVersions saves first)
const openTaskFields = () => Versions.fieldsOf({ ...state.current, parts: state.parts || [] })
async function showVersion(key) {
  const t = state.current
  const pv = $('#version-preview')
  if (!t || !pv) return
  versionsUi.key = key
  document.querySelectorAll('#tab-versions .version').forEach((b) => {
    b.classList.toggle('active', b.dataset.key === key)
    b.setAttribute('aria-pressed', String(b.dataset.key === key))
  })
  const token = ++versionsUi.ptoken
  pv.innerHTML = '<p class="muted">Loading…</p>'
  let v
  let md
  try {
    ;[v, md] = await Promise.all([store.getVersion(t.id, key), loadMd()])
  } catch (e) {
    if (token === versionsUi.ptoken) pv.innerHTML = `<div class="error-box">${esc(e.message)}</div>`
    return
  }
  if (token !== versionsUi.ptoken || state.current?.id !== t.id) return
  const toText = (html) => md.htmlToMd(html || '').trim()
  const changes = Versions.changedText(openTaskFields(), v.fields, toText)
  const meta = versionsUi.list.find((x) => x.key === key) || v
  pv.innerHTML = `<div class="v-head"><strong>${esc(fmtWhen(meta.savedAt))}</strong> · ${esc(Versions.VIA_LABEL[meta.via] || 'Saved')}</div>
    ${
      changes.length
        ? `<p class="hint">Restoring this version: <del>red</del> goes away, <ins>green</ins> comes back.</p>` +
          changes.map((c) => `<h4 class="diff-field">${esc(c.label)}</h4><div class="diff">${diffHtml(c.a, c.b) || '<span class="muted">(empty)</span>'}</div>`).join('')
        : '<p class="muted">The same as the task now.</p>'
    }
    <div class="v-actions"><button type="button" class="btn primary" id="version-restore"${changes.length ? '' : ' disabled'}>Restore this version</button></div>`
  $('#version-restore').onclick = () => restoreVersion(key)
}
async function reloadOpenTask(id) {
  state.dirty = false
  await loadTasks()
  if (state.current?.id === id || !state.current) await openTask(id)
  setTab('versions')
}
async function restoreVersion(key) {
  const t = state.current
  if (!t) return
  await flushSave()
  const meta = versionsUi.list.find((x) => x.key === key)
  const btn = $('#version-restore')
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Restoring…'
  }
  try {
    const now = (await store.listVersions(t.id))[0]?.key // the task as it is now, for Undo
    await store.restoreVersion(t.id, key)
    driveChanged()
    versionsUi.key = null
    await reloadOpenTask(t.id)
    toast(`Restored the version from ${fmtWhen(meta?.savedAt)}.`, now && now !== key ? async () => {
      await store.restoreVersion(t.id, now)
      driveChanged()
      versionsUi.key = null
      await reloadOpenTask(t.id)
    } : undefined)
  } catch (e) {
    toast('Could not restore: ' + e.message)
    if (btn) {
      btn.disabled = false
      btn.textContent = 'Restore this version'
    }
  }
}

// ---------------------------------------------------------------- the Review queue, Try again, Duplicate (B4)
const reviewItems = () => Sets.reviewQueue(state.tasks, { hidden: (t) => hideScores(setOf(t)) })
// the queue of the space that is open (each space keeps its own work)
const reviewInSpace = () => reviewItems().filter(({ task }) => spaceOf(task.subject) === state.space)
async function openReview() {
  await flushSave()
  saveScroll()
  state.current = null
  state.dirty = false
  renderConflict()
  showView('review')
  if (location.hash !== '#review') location.hash = 'review'
  renderList()
  if (isPhone()) setSidebar(false)
  restoreScroll(null)
}
function daysAgo(days) {
  const d = Math.floor(days)
  return d < 1 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`
}
function renderReview() {
  // the lobby filter: only when some tasks are in lobby sets
  const lobbyIds = [...new Set(state.sets.filter((s) => Lobbies.setKey(s)).map((s) => s.lobby))]
  $('#review-filter-wrap').classList.toggle('hidden', !lobbyIds.length)
  if (state.reviewLobby && state.reviewLobby !== 'none' && !lobbyIds.includes(state.reviewLobby)) state.reviewLobby = ''
  $('#review-lobby').innerHTML = [['', 'All tasks'], ...lobbyIds.map((id) => [id, lobbyTitle(id)]), ['none', 'Not in a lobby']]
    .map(([v, l]) => `<option value="${esc(v)}"${v === (state.reviewLobby || '') ? ' selected' : ''}>${esc(l)}</option>`).join('')
  const want = state.reviewLobby || ''
  const rf = state.reviewFilter || 'all'
  const items = reviewInSpace().filter(({ task, low, old }) => {
    if (rf === 'low' && !low) return false
    if (rf === 'old' && !old) return false
    if (!want) return true
    const lob = Lobbies.setKey(setOf(task)) ? setOf(task).lobby : null
    return want === 'none' ? !lob : lob === want
  })
  $('#review-list').innerHTML = items.length
    ? items
        .map(({ task: t, started, pct, days, low, old, attempts }) => {
          const set = setOf(t)
          const why = [low ? 'under 75%' : '', old ? `graded ${daysAgo(days)}` : ''].filter(Boolean).join(', ')
          const meta = [t.subject, set ? set.title || 'Untitled set' : '', attempts > 1 ? `${attempts} attempts` : ''].filter(Boolean).map(esc).join(' · ')
          const cls = scoreClass(t.lastScore, t.maxPoints)
          return `<li class="review-row">
            <span class="tile a-${areaOf(set?.lobby)}" aria-hidden="true">${esc(set?.lobby ? glyphOf(set.lobby) : AREA_GLYPH.none)}</span>
            <span class="rv-score t-score ${cls}" title="Last grade">${Math.round(pct * 100)}%</span>
            <div class="rv-text"><a href="#${esc(t.id)}" data-id="${esc(t.id)}" class="rv-title">${esc(t.title || 'Untitled task')}</a>
              <span class="muted small">${meta}${meta ? ' · ' : ''}${t.lastScore}/${t.maxPoints || 12}, ${old ? '' : `graded ${daysAgo(days)}, `}${esc(why)}</span></div>
            <div class="rv-actions">${
              started
                ? `<button type="button" class="btn small" data-open="${esc(started.id)}" title="A fresh copy is waiting">Continue</button>`
                : `<button type="button" class="btn small" data-try="${esc(t.id)}" aria-label="Try again: ${esc(t.title || 'Untitled task')}">Try again</button>`
            }</div></li>`
        })
        .join('')
    : state.reviewLobby || rf !== 'all'
      ? '<li class="empty-note"><p>Nothing to review here right now.</p><p class="muted">Choose All to see the whole queue.</p></li>'
      : '<li class="empty-note"><p>Nothing to review right now.</p><p class="muted">A task comes here when its last grade is under 75%, or when it was graded more than 14 days ago.</p></li>'
}
// the task's statement in a new drill task (copyOf the first one), with an empty answer, outside any set
async function tryAgain(id) {
  await flushSave()
  const t = await store.get(id)
  const root = t.copyOf || t.id
  const family = state.tasks.filter((x) => x.id === root || x.copyOf === root)
  const base = (rowOf(root)?.title || t.title || 'Untitled task').replace(/ · try \d+$/, '')
  const copy = await store.create({
    title: `${base} · try ${family.length + 1}`,
    subject: t.subject, source: t.source, maxPoints: t.maxPoints,
    promptHtml: t.promptHtml || '', promptHtmlFi: t.promptHtmlFi || '', guidelines: t.guidelines || '',
    parts: t.parts?.length ? t.parts.map((p) => ({ id: p.id, label: p.label, maxPoints: p.maxPoints, promptHtml: p.promptHtml || '', promptHtmlFi: p.promptHtmlFi || '', answerHtml: '', answerText: '' })) : undefined,
    copyOf: root,
    gradingMode: 'drill',
  })
  driveChanged()
  await loadTasks()
  await openTaskAnywhere(copy.id)
  toast('A fresh copy with an empty answer. The earlier attempts are under History.', async () => {
    await store.remove(copy.id)
    driveChanged()
    if (state.current?.id === copy.id) closeTask()
    await loadTasks()
  })
}
// the whole task, answer included; a scored task gives a drill copy linked to it (copyOf)
async function duplicateTask() {
  if (!state.current) return
  await flushSave()
  const t = await store.get(state.current.id)
  const scored = Sets.effectiveMode(t, setOf(rowOf(t.id) || t)) === 'scored' || t.officialGrade
  const copy = await store.create({
    title: `${t.title || 'Untitled task'} (copy)`,
    subject: t.subject, source: t.source, maxPoints: t.maxPoints,
    promptHtml: t.promptHtml || '', promptHtmlFi: t.promptHtmlFi || '', guidelines: t.guidelines || '',
    parts: t.parts?.length ? t.parts.map((p) => ({ id: p.id, label: p.label, maxPoints: p.maxPoints, promptHtml: p.promptHtml || '', promptHtmlFi: p.promptHtmlFi || '', answerHtml: p.answerHtml || '', answerText: p.answerText || '' })) : undefined,
    ...(scored ? { copyOf: t.copyOf || t.id } : {}),
  })
  if (t.answerHtml && !t.parts?.length) await store.update(copy.id, { answerHtml: t.answerHtml, answerText: t.answerText || '' })
  driveChanged()
  await loadTasks()
  await openTaskAnywhere(copy.id)
  toast(scored ? 'Duplicated as a drill copy (a copy never gets an official score).' : 'Duplicated.', async () => {
    await store.remove(copy.id)
    driveChanged()
    if (state.current?.id === copy.id) closeTask()
    await loadTasks()
  })
}

// ---------------------------------------------------------------- the progress page (B5, progress.js)
const progressUi = { token: 0 }
async function openProgress() {
  await flushSave()
  saveScroll()
  state.current = null
  state.dirty = false
  renderConflict()
  showView('progress')
  if (location.hash !== '#progress') location.hash = 'progress'
  renderList()
  if (isPhone()) setSidebar(false)
  restoreScroll(null)
  await renderProgress()
}
const pctText = (v) => (v == null ? '·' : `${v}%`)
const pctClass = (v) => (v == null ? '' : v >= 75 ? 'good' : v >= 45 ? 'mid' : 'low')
// the larger sparkline: one bar per grading (the last 60), the average of the last five as a line
function trendSvg(trend) {
  const pts = trend.slice(-60)
  if (pts.length < 2) return '<p class="muted">The trend shows once there are two gradings.</p>'
  const W = 600
  const H = 150
  const bw = W / pts.length
  const y = (pct) => H - (H - 10) * (pct / 100)
  const roll = pts.map((_, i) => {
    const w = pts.slice(Math.max(0, i - 4), i + 1)
    return w.reduce((a, p) => a + p.pct, 0) / w.length
  })
  const bars = pts
    .map((p, i) => `<rect class="${pctClass(p.pct)}" x="${(i * bw + bw * 0.15).toFixed(1)}" y="${y(p.pct).toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${(H - y(p.pct)).toFixed(1)}" rx="2"><title>${esc(p.title)} · ${p.pct}% · ${esc(fmtDate(p.at))}</title></rect>`)
    .join('')
  const line = roll.map((v, i) => `${(i * bw + bw / 2).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
  const label = `Trend of the last ${pts.length} gradings, ${fmtDate(pts[0].at)} to ${fmtDate(pts.at(-1).at)}: the average of five went from ${Math.round(roll[4] ?? roll.at(-1))}% to ${Math.round(roll.at(-1))}%`
  return `<figure class="trend"><svg viewBox="0 0 ${W} ${H + 2}" role="img" aria-label="${esc(label)}" preserveAspectRatio="none">
      <line class="grid" x1="0" x2="${W}" y1="${y(50)}" y2="${y(50)}" /><line class="grid" x1="0" x2="${W}" y1="${y(100)}" y2="${y(100)}" />
      ${bars}<polyline class="roll" points="${line}" /></svg>
    <figcaption class="muted small"><span>${esc(fmtDate(pts[0].at))}</span><span>bars: each grading · line: average of the last five · grid: 50% and 100%</span><span>${esc(fmtDate(pts.at(-1).at))}</span></figcaption></figure>`
}
const miniSpark = (trend) =>
  trend.length
    ? `<span class="pg-spark" aria-hidden="true">${trend
        .slice(-16)
        .map((p) => `<i class="${pctClass(p.pct)}" style="height:${Math.max(8, p.pct)}%"></i>`)
        .join('')}</span>`
    : ''
function statLine(x) {
  const parts = [`<span class="pg-done">${x.done}/${x.total} done</span>`, `<span class="pg-avg ${pctClass(x.avg)}" title="Average">${pctText(x.avg)}</span>`]
  if (x.scoredCount) parts.push(`<span class="muted small" title="Scored average: official scores only">scored ${pctText(x.scoredAvg)}</span>`)
  if (x.purpleCount) parts.push(`<span class="pg-purple small" title="University-level sets">purple ${pctText(x.purpleAvg)}</span>`)
  return parts.join('')
}
async function renderProgress() {
  const host = $('#progress-body')
  const token = ++progressUi.token
  host.innerHTML = '<div class="skeleton-list" aria-label="Loading"><div></div><div></div><div></div></div>'
  let docs
  try {
    docs = await store.progressData()
  } catch (e) {
    host.innerHTML = `<div class="error-box">${esc(e.message)}</div>`
    return
  }
  if (token !== progressUi.token || !state.progressView) return
  // each space keeps its own progress
  docs = docs.filter((d) => spaceOf(d.subject) === state.space)
  const m = Progress.progressModel(docs, state.sets)
  const o = m.overall
  if (!o.total) {
    host.innerHTML = `<div class="empty-note"><p>No ${SPACE_NAME[state.space].toLowerCase()} tasks yet.</p><p class="muted">Write and grade a few tasks; their scores, the trend and the most frequent issues show here.</p></div>`
    return
  }
  // this week: the share of points and the quality of the gradings since Monday
  const week0 = startOfWeek()
  const wk = docs.flatMap((d) => (hideScores(setOf(rowOf(d.id) || d)) ? [] : d.gradings)).filter((g) => new Date(g.at) >= week0)
  const wkPct = wk.length ? Math.round((100 * wk.reduce((a, g) => a + g.points / (g.max || 12), 0)) / wk.length) : null
  const qs = docs.flatMap((d) => (hideScores(setOf(rowOf(d.id) || d)) ? [] : d.gradings.slice(-1))).map((g) => g.quality).filter((q) => Number.isFinite(q))
  const avgQ = qs.length ? Math.round(qs.reduce((a, b) => a + b, 0) / qs.length) : null
  const stat = (mark, value, label) => `<div class="card stat">${mark}<span><b>${value}</b><span class="l">${label}</span></span></div>`
  const stats = [
    stat('<span class="mk b ok" aria-hidden="true"></span>', `${o.done}<span class="muted small"> / ${o.total}</span>`, 'tasks graded'),
    stat('<span class="tile a-none" aria-hidden="true">%</span>', pctText(wkPct), wk.length ? `of points this week · ${plural(wk.length, 'grading', 'gradings')}` : 'of points this week · none yet'),
    stat('<span class="tile" style="--acs: var(--purple-soft); --act: var(--purple)" aria-hidden="true">Q</span>', avgQ ?? '·', 'average quality, latest gradings'),
    stat('<span class="tile a-none" aria-hidden="true">' + ic('lock') + '</span>', pctText(o.scoredAvg), o.scoredCount ? `scored average · ${plural(o.scoredCount, 'official score', 'official scores')}` : 'scored average · no official scores yet'),
  ].join('')
  // by lobby and level: done per level, as bars in the lobby's colour
  const lRank0 = (id) => ((i) => (i < 0 ? 1e3 : i))((catalog || []).findIndex((l) => l.id === id))
  const plob = [...m.lobbies].sort((a, b) => lRank0(a.lobby) - lRank0(b.lobby)).map((l) => {
    const lv = {}
    for (const tp of l.topics) for (const st of tp.sets) {
      const k = String(st.level)
      lv[k] ||= { done: 0, total: 0 }
      lv[k].done += st.done
      lv[k].total += st.total
    }
    const bars = Lobbies.LEVEL_ORDER.filter((k) => lv[k]).map((k) => {
      const w = lv[k].total ? Math.round((100 * lv[k].done) / lv[k].total) : 0
      return `<span>${ldot(k)}${esc(Lobbies.levelShort(k))}</span><div class="bar area" role="img" aria-label="${esc(Lobbies.levelShort(k))}: ${lv[k].done} of ${lv[k].total} done"><i style="width:${w}%"></i></div><span class="v">${lv[k].done}/${lv[k].total}</span>`
    }).join('')
    return `<div class="pset a-${areaOf(l.lobby)}"><span class="row"><span class="tile" aria-hidden="true">${esc(glyphOf(l.lobby))}</span><span><a href="#lobby=${esc(l.lobby)}"><b>${esc(lobbyTitle(l.lobby))}</b></a><span class="muted small">${l.done} / ${l.total} tasks${l.avg != null ? ` · ${l.avg}%` : ''}</span></span></span><div class="lbars">${bars}</div></div>`
  }).join('')
  // graded per day: the last seven days
  const dayN = Array.from({ length: 7 }, (_, i) => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    d.setDate(d.getDate() - 6 + i)
    return { d, n: 0 }
  })
  for (const p of o.trend) {
    const t = new Date(p.at)
    const x = dayN.find(({ d }) => t >= d && t < new Date(d.getTime() + 864e5))
    if (x) x.n++
  }
  const top = Math.max(1, ...dayN.map((x) => x.n))
  const chart = `<div class="chart" role="img" aria-label="Gradings per day, the last seven days: ${dayN.map((x) => x.n).join(', ')}">${dayN.map((x, i) => `<div class="${i === 6 ? 'now' : ''}"><span class="n">${x.n || ''}</span><i style="height:${Math.round((100 * x.n) / top)}%"></i>${esc(x.d.toLocaleDateString('en-GB', { weekday: 'short' }))}</div>`).join('')}</div>`
  // weak spots: the level sets (or other sets) with the lowest average, done at least once
  const weakSets = [...m.lobbies.flatMap((l) => l.topics.flatMap((tp) => tp.sets.map((st) => ({ ...st, lobby: l.lobby, topic: tp.topic })))), ...m.groups.flatMap((g) => g.sets)]
    .filter((x) => !x.hidden && x.avg != null && x.avg < 75)
    .sort((a, b) => a.avg - b.avg)
    .slice(0, 3)
  const weak = weakSets.map((x) => `<li class="li a-${areaOf(x.lobby)}"><span class="tile" aria-hidden="true">${esc(x.lobby ? glyphOf(x.lobby) : AREA_GLYPH.none)}</span><span class="x"><a href="#set=${esc(x.id)}" data-set="${esc(x.id)}">${esc(x.lobby ? `${topicTitle(x.lobby, x.topic)} · ${Lobbies.levelShort(x.level)}` : x.title)}</a><span>${x.avg}% · ${x.done} of ${x.total} done</span></span><a class="btn small" href="#set=${esc(x.id)}" data-set="${esc(x.id)}">Practise</a></li>`).join('')
  const top3 = `<section class="stats">${stats}</section>
    <div class="cols">
      <section><div class="sech"><h2>By lobby and level</h2></div>${plob ? `<div class="list">${plob}</div>` : '<p class="note">No lobby sets in this notebook yet. <a class="lnk" href="#lobbies">Add a lobby</a></p>'}</section>
      <section style="flex: 0 1 360px"><div class="sech"><h2>Graded per day</h2></div><div class="card" style="padding: 16px">${chart}</div>
        <div class="sech" style="margin-top: 20px"><h2>Weak spots</h2><span class="muted small">lowest scores first</span></div>${weak ? `<ul class="list">${weak}</ul>` : '<p class="note">No weak spots: every set done so far averages 75% or more.</p>'}</section>
    </div>`
  const card = (label, value, sub = '', cls = '') => `<div class="pg-card ${cls}"><div class="pg-label">${label}</div><div class="pg-value">${value}</div>${sub ? `<div class="muted small">${sub}</div>` : ''}</div>`
  const cards = [
    card('Tasks done', `${o.done}/${o.total}`, 'graded at least once'),
    card('Average', pctText(o.avg), 'official or latest grade', pctClass(o.avg) || 'none'),
    card('Scored average', pctText(o.scoredAvg), o.scoredCount ? `${plural(o.scoredCount, 'official score', 'official scores')}` : 'no official scores yet', pctClass(o.scoredAvg) || 'none'),
    card('Drill average', pctText(o.drillAvg), 'latest grading of drill tasks', pctClass(o.drillAvg) || 'none'),
    o.purpleCount ? card('Purple', pctText(o.purpleAvg), `${o.purpleDone}/${o.purpleCount} done in university-level sets`, 'purple') : '',
  ].join('')
  const groups = m.groups
    .map(
      (g) => `<div class="pg-course"><div class="pg-row pg-head"><span class="pg-name">${esc(g.course)}</span>${statLine(g)}${miniSpark(g.trend)}</div>
        ${g.sets.length ? `<ul class="pg-sets">${g.sets
          .map((s) => `<li class="pg-row${s.tier === 'purple' ? ' purple' : ''}"><a href="#set=${esc(s.id)}" data-set="${esc(s.id)}" class="pg-name">${esc(s.title)}</a>${
            s.hidden ? '<span class="muted small">exam not submitted: scores hidden</span>' : statLine(s) + miniSpark(s.trend)
          }</li>`)
          .join('')}</ul>` : ''}</div>`,
    )
    .join('')
  // lobby › topic › level sets, in the catalog's order
  const lRank = (id) => ((i) => (i < 0 ? 1e3 : i))((catalog || []).findIndex((l) => l.id === id))
  const tRank = (lid, tid) => ((i) => (i < 0 ? 1e3 : i))(catalog?.find((l) => l.id === lid)?.topics.findIndex((t) => t.id === tid) ?? -1)
  const lobbies = [...m.lobbies]
    .sort((a, b) => lRank(a.lobby) - lRank(b.lobby) || a.lobby.localeCompare(b.lobby))
    .map(
      (l) => `<div class="pg-course pg-lobby"><div class="pg-row pg-head"><a href="#lobby=${esc(l.lobby)}" class="pg-name">${esc(lobbyTitle(l.lobby))}</a>${statLine(l)}${miniSpark(l.trend)}</div>
        ${[...l.topics]
          .sort((a, b) => tRank(l.lobby, a.topic) - tRank(l.lobby, b.topic))
          .map(
            (tp) => `<div class="pg-topic"><div class="pg-row"><a href="#lobby=${esc(l.lobby)}/${esc(tp.topic)}" class="pg-name">${esc(topicTitle(l.lobby, tp.topic))}</a>${statLine(tp)}${miniSpark(tp.trend)}</div>
              <ul class="pg-sets">${tp.sets
                .map((s) => `<li class="pg-row"><a href="#set=${esc(s.id)}" data-set="${esc(s.id)}" class="pg-name">${ldot(s.level)}${esc(Lobbies.levelShort(s.level))}${s.setNo > 1 ? ` · set ${s.setNo}` : ''}</a>${
                  s.hidden ? '<span class="muted small">exam not submitted: scores hidden</span>' : statLine(s) + miniSpark(s.trend)
                }</li>`)
                .join('')}</ul></div>`,
          )
          .join('')}</div>`,
    )
    .join('')
  host.innerHTML = `${top3}
    <section class="pg-more-sec"><h2 class="pg-h">Most frequent issues</h2><div id="pg-issues">${issuesByType(m)}</div></section>
    <details class="pg-more"${progressUi.more ? ' open' : ''}><summary>More: the trend, every average, every topic and set</summary>
      <section class="pg-cards">${cards}</section>
      <section><h2 class="pg-h">Trend</h2>${trendSvg(o.trend)}</section>
      ${lobbies ? `<section><h2 class="pg-h">By lobby, topic and level</h2>${lobbies}</section>` : ''}
      ${groups ? `<section><h2 class="pg-h">${lobbies ? 'Other sets, by course' : 'By course and set'}</h2>${groups}</section>` : ''}
    </details>`
  if (m.issues.length && store.progressTopics && state.config?.canGroupTopics) loadTopics(m, token)
}
const taskLinks = (ids) =>
  ids
    .slice(0, 3)
    .map((id) => {
      const t = rowOf(id)
      return t ? `<a href="#${esc(id)}" data-task="${esc(id)}">${esc(t.title || 'Untitled task')}</a>` : ''
    })
    .filter(Boolean)
    .join(', ')
function issuesByType(m) {
  if (!m.byType.length) return '<p class="muted">No issues in the latest gradings. Well done.</p>'
  return `<ol class="pg-issues">${m.byType
    .map((k) => `<li><span class="pg-topic">${esc(k.label)}</span> <span class="muted small">${[k.major ? `${k.major} major` : '', k.minor ? `${k.minor} minor` : ''].filter(Boolean).join(', ')} · in ${plural(k.tasks.length, 'task', 'tasks')}</span><div class="small">${taskLinks(k.tasks)}</div></li>`)
    .join('')}</ol><p class="muted small">Grouped by the kind of mistake in each task's latest grading.</p>`
}
async function loadTopics(m, token) {
  const host = $('#pg-issues')
  const note = document.createElement('p')
  note.className = 'muted small'
  note.textContent = 'Grouping the graders’ comments by topic…'
  host.prepend(note)
  try {
    const r = await store.progressTopics(state.lang)
    if (token !== progressUi.token || !state.progressView) return
    if (!r.topics?.length) {
      note.remove()
      return
    }
    host.innerHTML = `<ol class="pg-issues">${r.topics
      .map((t) => `<li><span class="pg-topic">${esc(t.topic)}</span> <span class="muted small">${plural(t.count, 'comment', 'comments')} · in ${plural(t.tasks.length, 'task', 'tasks')}</span><div class="small">${esc(t.advice)}</div><div class="small">${taskLinks(t.tasks)}</div></li>`)
      .join('')}</ol><p class="muted small">The comments in each task's latest grading, grouped by topic by Claude${r.at ? ` (${esc(fmtDate(r.at))})` : ''}. Grouped again when the comments change.</p>`
  } catch (e) {
    if (token !== progressUi.token) return
    note.textContent = e.code === 'limit' ? 'Grouping by topic: the daily limit is reached, so the issues are grouped by kind.' : 'Could not group the comments by topic, so they are grouped by kind.'
  }
}

// ---------------------------------------------------------------- search across content (B3, search.js)
// The text of every task (an index from the server, or from IndexedDB) stays here until a task changes; matching,
// filters and snippets happen in the browser, so typing gives results at once.
const searchUi = { docs: null, stamp: '', at: 0, loading: null, token: 0, timer: null, terms: [] }
const indexStamp = () => `${state.tasks.length}|${state.tasks.reduce((m, t) => (String(t.updatedAt || '') > m ? String(t.updatedAt) : m), '')}`
function searchIndex() {
  const stamp = indexStamp()
  if (searchUi.docs && searchUi.stamp === stamp && Date.now() - searchUi.at < 120000) return Promise.resolve(searchUi.docs)
  searchUi.loading ||= store
    .searchIndex()
    .then((docs) => {
      searchUi.docs = new Map(docs.map((d) => [d.id, d]))
      searchUi.stamp = stamp
      searchUi.at = Date.now()
      return searchUi.docs
    })
    .finally(() => (searchUi.loading = null))
  return searchUi.loading
}
async function openSearch(q = '') {
  await flushSave()
  saveScroll()
  state.current = null
  state.dirty = false
  renderConflict()
  showView('search')
  if (location.hash !== '#search') location.hash = 'search'
  renderList()
  renderSearchFilters()
  const input = $('#content-search')
  if (q || !input.value) input.value = q
  if (isPhone()) setSidebar(false)
  restoreScroll(null)
  input.focus()
  await runSearch()
}
function renderSearchFilters() {
  const keep = (id, html) => {
    const el = $('#' + id)
    const v = el.value
    el.innerHTML = html
    el.value = [...el.options].some((o) => o.value === v) ? v : ''
  }
  const courses = [...new Set(state.sets.map((s) => (s.course || '').trim()).filter(Boolean))].sort()
  keep('sf-course', `<option value="">Any</option>${courses.map((c) => `<option>${esc(c)}</option>`).join('')}`)
  keep('sf-set', `<option value="">Any</option><option value="none">Not in a set</option>${state.sets.map((s) => `<option value="${esc(s.id)}">${esc(s.title || 'Untitled set')}</option>`).join('')}`)
}
function scheduleSearch(ms = 120) {
  clearTimeout(searchUi.timer)
  searchUi.timer = setTimeout(runSearch, ms)
}
async function runSearch() {
  clearTimeout(searchUi.timer)
  const token = ++searchUi.token
  const terms = Search.parseQuery($('#content-search').value)
  searchUi.terms = terms
  const f = { course: $('#sf-course').value, set: $('#sf-set').value, status: $('#sf-status').value, min: $('#sf-min').value.trim(), max: $('#sf-max').value.trim() }
  const filtering = Boolean(f.course || f.set || f.status || f.min || f.max)
  $('#sf-clear').classList.toggle('hidden', !filtering)
  const list = $('#search-results')
  if (!terms.length && !filtering) {
    list.innerHTML = ''
    $('#search-count').textContent = 'Type a word, or choose a filter to list tasks.'
    return
  }
  let docs = searchUi.docs
  if (!docs || searchUi.stamp !== indexStamp()) {
    if (!docs) {
      $('#search-count').textContent = 'Reading your tasks…'
      list.innerHTML = '<li class="skeleton-list" aria-hidden="true"><div></div><div></div><div></div></li>'
    }
    try {
      docs = await searchIndex()
    } catch (e) {
      if (token === searchUi.token) list.innerHTML = `<li class="error-box">${esc(e.message)}</li>`
      return
    }
  }
  if (token !== searchUi.token) return
  const rows = []
  for (const t of state.tasks) {
    const set = setOf(t)
    if (f.course && (set?.course || '').trim() !== f.course) continue
    if (f.set === 'none' ? Boolean(set) : f.set && t.setId !== f.set) continue
    const hidden = hideScores(set)
    if (f.status === 'unanswered' && t.answered) continue
    if (f.status === 'answered' && (!t.answered || t.lastScore != null)) continue
    if (f.status === 'graded' && t.lastScore == null) continue
    const pct = t.lastScore != null && !hidden ? Math.round((100 * t.lastScore) / (t.maxPoints || 12)) : null
    if (f.min || f.max) {
      if (pct == null) continue
      if (f.min && pct < Number(f.min)) continue
      if (f.max && pct > Number(f.max)) continue
    }
    const doc = docs.get(t.id) || Search.searchDoc(t) // made since the index was read: its title for now
    const m = Search.matchDoc(doc, terms)
    if (m) rows.push({ t, set, doc, m, pct })
  }
  rows.sort((a, b) => b.m.score - a.m.score || String(b.t.updatedAt || '').localeCompare(String(a.t.updatedAt || '')))
  const shown = rows.slice(0, 100)
  $('#search-count').textContent = rows.length
    ? `${plural(rows.length, 'task', 'tasks')}${rows.length > shown.length ? `, the first ${shown.length} shown` : ''}`
    : terms.length
      ? `Nothing found for ${terms.map((x) => `“${x}”`).join(' and ')}${filtering ? ' with these filters' : ''}. Try fewer words, or another spelling.`
      : 'No task matches these filters.'
  list.innerHTML = shown
    .map(({ t, set, doc, m, pct }) => {
      const status = pct != null ? `${pct}%` : t.lastScore != null ? 'graded' : t.answered ? 'answered' : 'not answered'
      const meta = [t.subject, set ? set.title || 'Untitled set' : '', set?.course, status].filter(Boolean).map(esc).join(' · ')
      const snips = Search.FIELDS.filter((k) => k !== 'title' && m.hits[k])
        .slice(0, 3)
        .map((k) => `<div class="sr-snip"><span class="sr-field">${Search.FIELD_LABEL[k]}</span> ${Search.snippets(doc[k], m.hits[k]).join(' ')}</div>`)
        .join('')
      return `<li class="search-result${set?.tier === 'purple' ? ' purple' : ''}"><a href="#${esc(t.id)}" data-id="${esc(t.id)}" class="sr-title">${Search.markHtml(doc.title || t.title || 'Untitled task', m.hits.title || [])}</a>
        <div class="sr-meta muted small">${meta}</div>${snips}</li>`
    })
    .join('')
}
async function openFromSearch(id) {
  const terms = searchUi.terms
  await openTaskAnywhere(id)
  // the words found, marked in the open task (CSS Custom Highlight API; ignored where it is missing)
  setTimeout(() => highlightTerms(terms), 60)
}
function highlightTerms(terms) {
  if (!window.CSS?.highlights || typeof Highlight === 'undefined') return
  CSS.highlights.delete('desq-search')
  if (!terms.length || !state.current) return
  const ranges = []
  const walker = document.createTreeWalker($('#editor-view'), NodeFilter.SHOW_TEXT)
  let n
  while ((n = walker.nextNode()) && ranges.length < 400) {
    const text = Search.fold(n.data)
    for (const term of terms) {
      for (let i = text.indexOf(term); i >= 0 && ranges.length < 400; i = text.indexOf(term, i + term.length)) {
        const r = new Range()
        r.setStart(n, i)
        r.setEnd(n, i + term.length)
        ranges.push(r)
      }
    }
  }
  if (ranges.length) CSS.highlights.set('desq-search', new Highlight(...ranges))
}
function clearHighlights() {
  if (window.CSS?.highlights) CSS.highlights.delete('desq-search')
}

// ---------------------------------------------------------------- the trash (B2)
async function openTrash() {
  await flushSave()
  saveScroll()
  state.current = null
  state.dirty = false
  renderConflict()
  showView('trash')
  if (location.hash !== '#trash') location.hash = 'trash'
  renderList()
  if (isPhone()) setSidebar(false)
  restoreScroll(null)
  // what the trash held last time may be out of date: placeholders until the list arrives
  $('#trash-body').innerHTML = '<div class="skeleton-list" aria-label="Loading the trash"><div></div><div></div><div></div></div>'
  await renderTrash()
}
async function renderTrash() {
  const host = $('#trash-body')
  let data
  try {
    data = await store.listTrash()
  } catch (e) {
    host.innerHTML = `<div class="error-box">${esc(e.message)}</div>`
    return
  }
  if (!state.trashView) return
  const row = (kind, x) => {
    const what = kind === 'set' ? ['Set', x.course, plural(x.taskCount, 'task', 'tasks')].filter(Boolean).join(' · ') : [x.subject, x.setId && state.sets.find((s) => s.id === x.setId)?.title].filter(Boolean).join(' · ')
    return `<li class="trash-row"><div class="trash-text"><span class="trash-title">${esc(x.title)}</span>
      <span class="muted small">${esc(what)}${x.deletedAt ? `${what ? ' · ' : ''}deleted ${esc(fmtWhen(x.deletedAt))}` : ''}</span></div>
      <button type="button" class="btn" data-restore="${kind}" data-id="${esc(x.id)}" aria-label="Restore ${esc(x.title)}">Restore</button></li>`
  }
  const section = (title, kind, xs) => (xs.length ? `<h2 class="trash-head">${title}</h2><ul class="trash-list">${xs.map((x) => row(kind, x)).join('')}</ul>` : '')
  host.innerHTML =
    !data.tasks.length && !data.sets.length
      ? '<div class="empty-note"><p>The trash is empty.</p><p class="muted">Deleted tasks and sets come here, and you can put them back from here.</p></div>'
      : section('Sets', 'set', data.sets) + section('Tasks', 'task', data.tasks)
}
async function restoreFromTrash(kind, id, { quiet = false } = {}) {
  try {
    const r = kind === 'set' ? await store.restoreSet(id) : await store.restoreTask(id)
    driveChanged()
    await loadTasks()
    if (!quiet) {
      toast(
        kind === 'set'
          ? `Restored the set “${r.set.title || 'Untitled set'}”${r.tasks ? ` with ${plural(r.tasks, 'task', 'tasks')}` : ''}.`
          : `Restored “${r.task.title || 'Untitled task'}”${r.set ? ` to the set “${r.set.title}”` : ''}.`,
      )
    }
    if (state.trashView) renderTrash()
    return r
  } catch (e) {
    toast('Could not restore: ' + e.message)
    return null
  }
}


// ---------------------------------------------------------------- Exams: the sets in exam mode
function renderExams() {
  const host = $('#exams-body')
  const sets = state.sets.filter((s) => s.mode === 'exam' && (spaceOf(s.subject) === state.space || tasksOf(s).some((t) => spaceOf(t.subject) === state.space)))
  const cards = sets.map((s) => {
    const st = setStats(s)
    const phase = Sets.examPhase(s)
    const n = st.tasks.length
    const max = st.tasks.reduce((a, t) => a + (Number(t.maxPoints) || 12), 0)
    const time = `${s.timeLimitMin || 360} min`
    if (phase === 'running' || phase === 'timeup') {
      return `<div class="card exam-card a-none"><span class="row"><span class="tile" aria-hidden="true">${ic('timer')}</span><span><b class="t">${esc(s.title || 'Untitled set')}</b><span class="muted small">running · ${plural(n, 'task', 'tasks')} · ${max} points</span></span></span>
        <p><span class="pill err">${ic('timer')}<span data-exam-left>${esc(fmtLeft(Sets.examEndsAt(s) - Date.now()))} left</span></span></p>
        <div class="row"><a class="btn primary" href="#set=${esc(s.id)}">Open the exam</a><button type="button" class="btn" data-submit-exam="${esc(s.id)}">Submit exam</button></div></div>`
    }
    if (s.exam?.submittedAt) {
      const got = st.tasks.reduce((a, t) => a + (t.officialPoints ?? t.lastScore ?? 0), 0)
      const pct = max ? Math.round((100 * got) / max) : 0
      return `<div class="card exam-card a-none"><span class="row"><span class="mk b ok" aria-hidden="true"></span><span><b class="t">${esc(s.title || 'Untitled set')}</b><span class="muted small">taken ${esc(fmtDate(s.exam.submittedAt))} · ${plural(n, 'task', 'tasks')} · ${time}</span></span></span>
        <div class="row" style="justify-content: space-between"><span class="muted">Result</span><b>${got} / ${max}</b></div><div class="bar ok" aria-hidden="true"><i style="width:${pct}%"></i></div>
        <a class="btn" href="#set=${esc(s.id)}">See the result page</a></div>`
    }
    return `<div class="card exam-card a-none"><span class="row"><span class="tile" aria-hidden="true">${ic('exam')}</span><span><b class="t">${esc(s.title || 'Untitled set')}</b><span class="muted small">${plural(n, 'task', 'tasks')} · ${max} points · ${time}</span></span></span>
      <p class="muted">Not taken yet. Works like the matriculation exam: one sitting, one submit.</p>
      <a class="btn primary" href="#set=${esc(s.id)}">${n ? 'Open and start' : 'Open the set'}</a></div>`
  }).join('')
  host.innerHTML = cards + `<button type="button" class="exam-new" id="exam-new">${ic('plus')}<span>New exam set</span><span class="small">Add tasks to it, then start it</span></button>`
}
async function newExamSet() {
  await flushSave()
  const subject = SPACES[state.space].defaultSubject
  const set = await store.createSet({ title: 'Untitled exam', subject, course: state.course || '', mode: 'exam' })
  // an older server ignores mode on create: set it after
  if (set.mode !== 'exam') await store.updateSet(set.id, { mode: 'exam' }).catch(() => {})
  await loadTasks()
  driveChanged()
  await openSetView(set.id, { focusTitle: true })
}

// ---------------------------------------------------------------- Connections: Drive, your Claude, the source
const IMPORT_EXAMPLE = {
  set: { id: 'maa05-homework-12-02', title: 'MAA05 homework 12/2', course: 'MAA05', subject: 'Mathematics (long)', mode: 'practice' },
  tasks: [{
    id: '2026-12-02-maa05-01', title: 'Sine law, ambiguous case', subject: 'Mathematics (long)', maxPoints: 6, gradingMode: 'scored',
    promptHtml: 'In a triangle, a = 5, b = 7 and α = 40°. Find every possible β.',
    promptHtmlFi: 'Kolmiossa a = 5, b = 7 ja α = 40°. Määritä kaikki mahdolliset β.',
    guidelines: '2 p: sine law set up. 2 p: both angles found. 2 p: both checked against the angle sum.',
  }],
}
function renderConnections() {
  const last = state.tasks.reduce((m, t) => (String(t.importedAt || '') > m ? String(t.importedAt) : m), '')
  $('#claude-pill').className = `pill${last ? ' ok' : ''}`
  $('#claude-pill').textContent = last ? `Last import ${timeShort(last)}` : 'No imports yet'
  if (!drive.sync) {
    $('#drive-pill').className = 'pill'
    $('#drive-pill').textContent = state.config?.googleClientId ? 'Not set up' : 'Cloud version only'
  } else renderDrive()
}
function renderClaudeMini() {
  const last = state.tasks.reduce((m, t) => (String(t.importedAt || '') > m ? String(t.importedAt) : m), '')
  const el = $('#claude-mini-state')
  el.textContent = last ? timeShort(last) : 'not yet'
  el.className = `m${last ? ' good' : ''}`
}

// ---------------------------------------------------------------- Settings
function renderSettings() {
  applyTheme()
  document.querySelectorAll('#lang-seg [data-lang-choice]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.langChoice === state.lang)))
  $('#goal-input').value = weeklyGoal()
}

// ---------------------------------------------------------------- About: the text of about.html, one source for both
let aboutP = null
async function renderAbout() {
  const host = $('#about-body')
  try {
    aboutP ||= fetch(`${BASE}/about.html`, { cache: 'no-cache' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
    const doc = new DOMParser().parseFromString(await aboutP, 'text/html')
    const art = doc.querySelector('article')
    host.innerHTML = art ? art.innerHTML : '<p class="empty">About Desq could not be read.</p>'
  } catch (e) {
    aboutP = null
    host.innerHTML = `<p class="empty">About Desq could not be loaded (${esc(e.message)}). <a href="about.html">Open the page</a>.</p>`
  }
  host.removeAttribute('aria-busy')
}

function bindPages() {
  $('#guide-body').addEventListener('click', placeClick)
  $('#exams-body').addEventListener('click', (e) => {
    if (e.target.closest('#exam-new')) return newExamSet()
    const sub = e.target.closest('[data-submit-exam]')
    if (sub) submitExam(sub.dataset.submitExam)
  })
  $('#copy-import').onclick = async () => {
    const text = JSON.stringify(IMPORT_EXAMPLE, null, 2)
    try {
      await navigator.clipboard.writeText(text)
      toast('Copied: an example for POST /api/import. Its full description is in the README.')
    } catch {
      toast('Could not copy. The format is in the README under “Adding tasks from a course chat”.')
    }
  }
  $('#lang-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lang-choice]')
    if (!b) return
    setLang(b.dataset.langChoice)
    renderSettings()
  })
  $('#goal-input').addEventListener('change', (e) => {
    const n = Math.round(Number(e.target.value))
    if (!(n >= 1 && n <= 200)) return void (e.target.value = weeklyGoal())
    try {
      localStorage.setItem(GOAL_KEY, String(n))
    } catch {}
    toast(`Weekly goal: ${plural(n, 'graded task', 'graded tasks')}.`)
  })
}

async function newTask({ setId } = {}) {
  await flushSave()
  // until the new task is open, nothing typed can land in the task that was open before
  const main = $('#main')
  main.inert = true
  try {
    const set = setId ? state.sets.find((s) => s.id === setId) : null
    const subject = set?.subject || (state.filter !== 'All' ? state.filter : SPACES[state.space].defaultSubject)
    const t = await store.create({ title: 'Untitled task', subject, ...(set ? { setId: set.id } : {}) })
    driveChanged()
    await loadTasks()
    main.inert = false
    await openTask(t.id)
  } finally {
    main.inert = false
  }
  $('#title').focus()
  $('#title').select()
}

function closeTask() {
  saveScroll()
  captureEdits()
  state.current = null
  state.dirty = false
  renderConflict()
  if (isPhone()) setSidebar(false)
  showView('empty')
  location.hash = ''
  renderList()
  restoreScroll(null)
}

// ---------------------------------------------------------------- command palette (Ctrl/Cmd+K) and shortcuts (?)
const SPACE_NAME = { math: 'Mathematics', physics: 'Physics' }
async function openSetAnywhere(id) {
  const set = state.sets.find((s) => s.id === id)
  if (set && spaceOf(set.subject) !== state.space) {
    setSpace(spaceOf(set.subject))
    renderList()
  }
  await openSetView(id)
  if (isPhone()) setSidebar(false)
}
async function openTaskAnywhere(id) {
  await openTask(id)
  renderList()
  if (isPhone()) setSidebar(false)
}

// what the palette offers right now: actions that can run in this state, then every task and set
// ---------------------------------------------------------------- formula sheet (B6)
// A drawer with the formulas the exam tables allow (public/formulas.js), closed by default, searchable in English
// and Finnish. The images come rendered from /formula-sheet.json (built once); a click copies a formula.
const formulaUi = { svgs: null, loading: null, urls: new Map(), builtFor: '', open: new Set(), returnFocus: null }
try {
  formulaUi.open = new Set(JSON.parse(localStorage.getItem('desq-formula-open') || '[]'))
} catch {}
const formulasOpen = () => !$('#formula-panel').classList.contains('hidden')

function toggleFormulas(show = !formulasOpen()) {
  if (show === formulasOpen()) {
    if (show) $('#fs-search').focus()
    return
  }
  $('#formula-panel').classList.toggle('hidden', !show)
  $('#formula-btn').setAttribute('aria-expanded', String(show))
  renderNav()
  if (show) {
    formulaUi.returnFocus = document.activeElement
    renderFormulas()
    $('#fs-search').focus()
    loadFormulaSvgs()
  } else {
    const back = formulaUi.returnFocus
    formulaUi.returnFocus = null
    if (back && back !== document.body && document.contains(back)) back.focus?.()
  }
}

function loadFormulaSvgs() {
  formulaUi.loading ||= fetch(`${BASE}/formula-sheet.json`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((svgs) => {
      // without the file each image comes from /math.svg instead
      formulaUi.svgs = svgs && typeof svgs === 'object' ? svgs : {}
      formulaUi.builtFor = ''
      if (formulasOpen()) renderFormulas()
    })
  return formulaUi.loading
}

function formulaSrc(tex) {
  const svg = formulaUi.svgs?.[tex]
  if (!svg) return `${BASE}/math.svg?latex=${encodeURIComponent(tex)}`
  if (!formulaUi.urls.has(tex)) formulaUi.urls.set(tex, URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })))
  return formulaUi.urls.get(tex)
}

function renderFormulas() {
  const body = $('#fs-body')
  if (!formulaUi.svgs) {
    body.innerHTML = '<div class="skeleton-list" aria-hidden="true"><div></div><div></div><div></div><div></div><div></div></div>'
    return
  }
  const key = `${state.space}|${state.lang}`
  if (formulaUi.builtFor !== key) {
    const fi = state.lang === 'fi'
    const name = (o) => (fi ? o.fi : o.en)
    const other = (o) => (fi ? o.en : o.fi)
    const groupName = { math: fi ? 'Matematiikka' : 'Mathematics', physics: fi ? 'Fysiikka' : 'Physics' }
    let group = ''
    let html = ''
    for (const sec of Formulas.orderedSections(state.space)) {
      if (sec.space !== group) {
        group = sec.space
        html += `<h3 class="fs-group">${groupName[group]}</h3>`
      }
      html += `<details class="fs-sec" data-sec="${sec.id}"${formulaUi.open.has(sec.id) ? ' open' : ''}><summary><span>${esc(name(sec))}</span><span class="fs-count">${sec.items.length}</span></summary><ul class="fs-list">`
      html += sec.items
        .map(
          (it, i) =>
            `<li data-i="${i}"><button type="button" class="fs-item" data-tex="${esc(it.tex)}" title="Copy"><span class="fs-name">${esc(name(it))}</span><span class="fs-alt" lang="${fi ? 'en' : 'fi'}">${esc(other(it))}</span><img alt="${esc(it.tex)}" src="${formulaSrc(it.tex)}" loading="lazy" decoding="async">${it.note ? `<span class="fs-note">${esc(fi ? it.note[1] : it.note[0])}</span>` : ''}<span class="sr-only">Copy</span></button></li>`,
        )
        .join('')
      html += '</ul></details>'
    }
    body.innerHTML = html + '<p class="fs-empty hidden" id="fs-empty" role="status"></p>'
    formulaUi.builtFor = key
  }
  filterFormulas()
}

function filterFormulas() {
  const body = $('#fs-body')
  if (!body.querySelector('.fs-sec')) return
  const q = $('#fs-search').value.trim()
  let shown = 0
  for (const det of body.querySelectorAll('.fs-sec')) {
    const sec = Formulas.SECTIONS.find((s) => s.id === det.dataset.sec)
    let n = 0
    for (const li of det.querySelectorAll('li')) {
      const ok = Formulas.matchItem(sec.items[li.dataset.i], sec, q)
      li.classList.toggle('hidden', !ok)
      if (ok) n++
    }
    det.classList.toggle('hidden', !n)
    det.querySelector('.fs-count').textContent = q ? `${n} of ${sec.items.length}` : String(sec.items.length)
    // while searching every section with a match is open; afterwards the ones the student opened
    det.open = q ? n > 0 : formulaUi.open.has(sec.id)
    shown += n
  }
  for (const h of body.querySelectorAll('.fs-group')) {
    let any = false
    for (let el = h.nextElementSibling; el && !el.classList.contains('fs-group'); el = el.nextElementSibling) {
      if (el.classList.contains('fs-sec') && !el.classList.contains('hidden')) any = true
    }
    h.classList.toggle('hidden', !any)
  }
  const empty = $('#fs-empty')
  empty.classList.toggle('hidden', shown > 0)
  empty.textContent = shown ? '' : `No formula matches “${q}”. Try another word, in English or Finnish.`
}

async function copyFormula(tex) {
  try {
    if (window.ClipboardItem && navigator.clipboard?.write) {
      // plain text (LaTeX) for a formula box, HTML (the formula image) for the answer itself
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([tex], { type: 'text/plain' }), 'text/html': new Blob([mathImg(tex)], { type: 'text/html' }) })])
    } else {
      await navigator.clipboard.writeText(tex)
    }
    toast(`Formula copied. Paste it into the answer with ${modKey()}+V.`)
  } catch {
    toast('Could not copy: the browser did not allow it.')
  }
}

function bindFormulas() {
  $('#formula-btn').onclick = () => toggleFormulas()
  $('#fs-close').onclick = () => toggleFormulas(false)
  $('#fs-search').oninput = filterFormulas
  $('#fs-body').onclick = (e) => {
    const b = e.target.closest('.fs-item')
    if (b) copyFormula(b.dataset.tex)
  }
  // remember which sections the student keeps open (not the ones a search opened)
  $('#fs-body').addEventListener(
    'toggle',
    (e) => {
      const det = e.target
      if (!det.classList?.contains('fs-sec') || $('#fs-search').value.trim()) return
      if (det.open) formulaUi.open.add(det.dataset.sec)
      else formulaUi.open.delete(det.dataset.sec)
      try {
        localStorage.setItem('desq-formula-open', JSON.stringify([...formulaUi.open]))
      } catch {}
    },
    true,
  )
  $('#formula-panel').addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    const input = $('#fs-search')
    if (input.value) {
      input.value = ''
      filterFormulas()
      input.focus()
    } else toggleFormulas(false)
  })
}

// ---------------------------------------------------------------- print / PDF (B7)
// A task or a whole set as a clean document (public/print.js) in #print-root, which replaces the page when
// printing. The browser's print dialog also saves it as PDF; formulas stay SVG, so they are vector graphics.
const printUi = { taskId: null, setId: null, title: '' }
const printSetOf = () => (printUi.setId ? state.sets.find((s) => s.id === printUi.setId) || null : null)
const radioValue = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value

function openPrint({ setId = null, paper = false } = {}) {
  const taskId = setId ? null : state.current?.id || null
  const set = setId ? state.sets.find((s) => s.id === setId) || null : taskId ? setOf(rowOf(taskId) || state.current) : null
  if (!taskId && !set) return toast('Open a task or a set to print it.')
  printUi.taskId = taskId
  printUi.setId = set?.id || null
  // "this task or the whole set" only when both make sense
  $('#print-scope-box').classList.toggle('hidden', !(taskId && set))
  document.querySelector(`input[name="print-scope"][value="${taskId ? 'task' : 'set'}"]`).checked = true
  if (set) $('#print-set-label').textContent = `The whole set “${set.title || 'Untitled set'}” (${plural((set.taskIds || []).length, 'task', 'tasks')})`
  document.querySelector(`input[name="print-mode"][value="${paper ? 'paper' : 'answers'}"]`).checked = true
  $('#print-lang').value = state.lang
  updatePrintOptions()
  printUi.returnFocus = document.activeElement
  $('#print-dialog').classList.remove('hidden')
  $('#print-go').focus()
}

function closePrintDialog() {
  $('#print-dialog').classList.add('hidden')
  const back = printUi.returnFocus
  printUi.returnFocus = null
  if (back && back !== document.body && document.contains(back)) back.focus?.()
}

function updatePrintOptions() {
  const paper = radioValue('print-mode') === 'paper'
  const scopeSet = radioValue('print-scope') === 'set' ? printSetOf() : printUi.taskId ? setOf(rowOf(printUi.taskId)) : null
  const hidden = Sets.gradingWaits(scopeSet)
  const box = $('#print-grading')
  box.disabled = paper || hidden
  if (box.disabled) box.checked = false
  $('#print-grading-hint').textContent = paper ? '(not on an exam paper)' : hidden ? '(hidden until the exam is submitted)' : ''
}

async function runPrint() {
  const scope = printUi.taskId && radioValue('print-scope') !== 'set' ? 'task' : 'set'
  const paper = radioValue('print-mode') === 'paper'
  const withGrading = $('#print-grading').checked && !paper
  const lang = $('#print-lang').value === 'fi' ? 'fi' : 'en'
  const set = scope === 'set' ? printSetOf() : null
  closePrintDialog()
  await flushSave()
  const ids = set ? set.taskIds || [] : [printUi.taskId]
  const tasks = (await Promise.all(ids.map((id) => store.get(id).catch(() => null)))).filter(Boolean)
  if (!tasks.length) return toast(set ? 'This set has no tasks to print.' : 'Could not load the task to print.')
  const gradingHidden = Sets.gradingWaits(set || setOf(rowOf(tasks[0].id) || tasks[0]))
  const html = Print.printDocument({ set, tasks }, { paper, withGrading, gradingHidden, lang, safe: safeHtml, rich: richText })
  const name = set ? set.title || 'Untitled set' : tasks[0].title || 'Untitled task'
  await printNow(html, paper ? `${name} (exam paper)` : name)
}

async function printNow(html, title) {
  const root = $('#print-root')
  root.innerHTML = html
  document.body.classList.add('printing')
  // the formulas must be loaded before the browser takes its snapshot
  const pending = [...root.querySelectorAll('img')].filter((i) => !i.complete)
  if (pending.length) {
    const slow = setTimeout(() => toast(`Preparing ${plural(pending.length, 'formula', 'formulas')} for printing...`), 600)
    const loaded = Promise.all(pending.map((i) => new Promise((r) => (i.addEventListener('load', r, { once: true }), i.addEventListener('error', r, { once: true })))))
    await Promise.race([loaded, new Promise((r) => setTimeout(r, 20000))])
    clearTimeout(slow)
    if ($('#toast').textContent.startsWith('Preparing')) $('#toast').classList.add('hidden')
  }
  // the title is the file name the browser suggests for a PDF
  printUi.title ||= document.title
  document.title = title
  window.print()
}

function endPrint() {
  document.body.classList.remove('printing')
  $('#print-root').innerHTML = ''
  if (printUi.title) document.title = printUi.title
  printUi.title = ''
}

// printing from the browser's menu without the dialog: the open task with its answer, as it is on screen
function printFallback() {
  if (document.body.classList.contains('printing') || !state.current || state.setView) return
  const t = { ...state.current, title: $('#title').value.trim() || 'Untitled task', source: $('#source').value.trim(), promptHtml: state.promptHtml, promptHtmlFi: state.promptHtmlFi, answerHtml: state.answerHtml, parts: state.parts || undefined }
  $('#print-root').innerHTML = Print.printDocument({ tasks: [t] }, { lang: state.lang, safe: safeHtml, rich: richText })
  document.body.classList.add('printing')
}

function bindPrint() {
  $('#print-task').onclick = () => openPrint()
  $('#print-set').onclick = () => state.setView && openPrint({ setId: state.setView })
  $('#grade-set').onclick = () => state.setView && gradeSet(state.setView)
  $('#print-close').onclick = closePrintDialog
  $('#print-cancel').onclick = closePrintDialog
  $('#print-go').onclick = runPrint
  $('#print-dialog').addEventListener('change', updatePrintOptions)
  $('#print-dialog').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closePrintDialog()
    }
  })
  $('#print-dialog').addEventListener('click', (e) => {
    if (e.target.id === 'print-dialog') closePrintDialog()
  })
  window.addEventListener('beforeprint', printFallback)
  window.addEventListener('afterprint', endPrint)
}

function paletteCommands() {
  const cmds = []
  const act = (label, run, extra = {}) => cmds.push({ group: 'Actions', label, run, ...extra })
  const t = state.current
  const viewSet = state.setView ? state.sets.find((s) => s.id === state.setView) : null
  const set = viewSet || setOfCurrent()
  act('New task', () => newTask(), { words: 'add create write' })
  if (viewSet) act(`New task in “${viewSet.title || 'Untitled set'}”`, () => newTask({ setId: viewSet.id }), { words: 'add create set' })
  act('New set', () => newSet(), { words: 'add create group sheet exam' })
  act(state.member ? 'Today' : 'Start', () => goHome(), { words: 'home start today plan map goal' })
  act('Lobbies', () => openLobbies(), { words: 'lobby areas packs catalog' })
  if (state.member) {
    act('Exams', () => openExams(), { words: 'exam mock timer sitting' })
    act('Connections: Google Drive, your Claude, GitHub', () => openConnections(), { words: 'drive google claude import export api github source' })
    act('Settings', () => openSettings(), { words: 'settings theme language goal account sign out' })
  } else act('Sign in', () => openSignIn(), { words: 'sign in account google log login register create' })
  act('How Desq works', () => openAbout(), { words: 'about help how it works privacy' })
  if (state.tasks.some((t) => !t.packRef)) act('Sort my tasks into lobbies', () => openSort(), { words: 'sort match move lobby topic level organise' })
  if (state.lobbyView) act('Add or update this lobby', () => addFromLobby(state.lobbyView), { words: 'add update pack lobby tasks' })
  for (const l of catalog || []) {
    cmds.push({ group: 'Lobbies', label: l.title, hint: l.courses.join(' · '), run: () => openLobby(l.id), words: `lobby ${l.courses.join(' ')} ${l.id}` })
  }
  if (t && !$('#check-btn').disabled) act('Check steps', () => runCheck(), { words: 'sympy verify step check' })
  if (t && !$('#grade-btn').disabled) act('Grade answer', () => runGrade(), { words: 'grade score points claude' })
  if (t && state.config?.canLean) {
    // a plain task with an approved statement starts the check; otherwise the Lean tab opens at its next step
    const ready = !state.parts?.length && t.lean?.approvedAt && !checksHeld()
    act(ready ? 'Verify with Lean' : 'Open the Lean tab', () => {
      setTab('lean')
      if (ready) leanDo(null, 'run')
    }, { words: 'lean mathlib proof formal verify theorem' })
  }
  if (t) {
    const other = state.lang === 'fi' ? 'en' : 'fi'
    act(other === 'fi' ? 'Show the statement in Finnish' : 'Show the statement in English', () => setLang(other), { words: 'language toggle en fi suomi english finnish', keys: other.toUpperCase() })
  }
  const otherSpace = state.space === 'math' ? 'physics' : 'math'
  act(`Switch to ${SPACE_NAME[otherSpace]}`, async () => {
    await flushSave()
    setSpace(otherSpace)
    if (state.current && spaceOf(state.current.subject) !== state.space) closeTask()
    renderList()
  }, { words: 'space subject mathematics physics' })
  const running = runningExam()
  if (running) act(`Submit the exam “${running.title || 'Untitled set'}”`, () => submitExam(running.id), { words: 'exam submit finish' })
  else if (set && set.mode === 'exam' && Sets.examPhase(set) === 'ready' && (set.taskIds || []).length) {
    act(`Start the exam “${set.title || 'Untitled set'}”`, async () => {
      if (state.setView !== set.id) await openSetAnywhere(set.id)
      startExam()
    }, { words: 'exam start timer' })
  }
  if (t && setOf(rowOf(t.id) || t)) {
    act('Next task in the set', () => stepTask(1), { keys: 'J' })
    act('Previous task in the set', () => stepTask(-1), { keys: 'K' })
  }
  if (t || viewSet) act(state.member ? 'Back to Today' : 'Back to Start', () => closeTask(), { words: 'close home empty back to the notebook' })
  if (!$('#drive-open').classList.contains('hidden')) act('Open from Google Drive', () => openDriveBrowser(), { words: 'google drive import file pdf' })
  if (drive.sync?.folderId && !drive.sync.disconnected) act('Sync with Google Drive now', () => runPass({ interactive: true }), { words: 'drive sync now' })
  act(document.body.classList.contains('sidebar-collapsed') ? 'Show the sidebar' : 'Hide the sidebar', () => setSidebar(document.body.classList.contains('sidebar-collapsed')), { words: 'sidebar task list tasks' })
  if (t) act('Versions of this task', () => setTab('versions'), { words: 'history undo restore earlier version' })
  if (t) act('Try again with an empty answer', () => tryAgain(t.id), { words: 'retry practise practice copy fresh review' })
  if (t) act('Duplicate this task', () => duplicateTask(), { words: 'copy clone' })
  act('Find your way: where things are', () => openGuide(), { words: 'help guide where find map tour how places navigation ohje apua' })
  act('Review: tasks to practise again', () => openReview(), { words: 'review practise practice queue spaced repetition retry' })
  act('Progress', () => openProgress(), { words: 'progress statistics stats average trend course issues' })
  act('Open the trash', () => openTrash(), { words: 'deleted restore bin trash undo' })
  act('Search in content', () => openSearch(''), { keys: '/', words: 'find statement answer guidelines filter course score' })
  if (t || viewSet) {
    act(viewSet ? 'Print this set' : 'Print this task', () => openPrint({ setId: viewSet?.id || null }), { keys: `${modKey()}+P`, words: 'print pdf paper save' })
    act('Print as exam paper', () => openPrint({ setId: viewSet?.id || null, paper: true }), { words: 'print pdf paper exam statements no answers' })
  }
  act(formulasOpen() ? 'Close the formula sheet' : 'Formula sheet', () => toggleFormulas(), { keys: 'F', words: 'formulas maol table tables taulukko taulukot kaava kaavat constants vakiot' })
  act('Keyboard shortcuts', () => palette.openSheet(), { keys: '?', words: 'help keys' })
  const theme = themeChoice()
  if (theme !== 'dark') act('Dark theme', () => setTheme('dark'), { words: 'theme dark night mode colours colors appearance' })
  if (theme !== 'light') act('Light theme', () => setTheme('light'), { words: 'theme light day mode colours colors appearance' })
  if (theme !== 'system') act('Theme: follow the system', () => setTheme('system'), { words: 'theme system auto automatic dark light mode appearance' })

  const setTitle = (id) => state.sets.find((s) => s.id === id)?.title || ''
  const tasks = [...state.tasks].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
  for (const x of tasks) {
    const st = x.setId ? setTitle(x.setId) : ''
    cmds.push({ group: 'Tasks', label: x.title || 'Untitled task', hint: [x.subject, st].filter(Boolean).join(' · '), words: [x.source, st, x.subject].filter(Boolean).join(' '), run: () => openTaskAnywhere(x.id) })
  }
  for (const s of state.sets) {
    const n = (s.taskIds || []).length
    cmds.push({ group: 'Sets', label: s.title || 'Untitled set', hint: ['Set', s.course, plural(n, 'task', 'tasks'), s.mode === 'exam' ? 'exam' : ''].filter(Boolean).join(' · '), words: [s.course, s.subject, s.description].filter(Boolean).join(' '), run: () => openSetAnywhere(s.id) })
  }
  // every topic of every lobby (found by typing; the empty palette shows the lobbies themselves above)
  for (const l of catalog || []) {
    for (const tp of l.topics) cmds.push({ group: 'Topics', label: `${l.title} › ${tp.title}`, hint: 'Topic', run: () => openLobby(l.id, tp.id), words: `topic lobby ${l.id} ${tp.id}` })
  }
  return cmds
}

function shortcutList() {
  const m = modKey()
  return [
    [`${m}+K`, 'Command palette: open a task or set, or run a command'],
    ['?', 'This list'],
    ['/', 'Search in statements, answers and guidelines'],
    ['F', 'Open or close the formula sheet'],
    [`${m}+P`, 'Print the task or set, or save it as PDF'],
    ['Ctrl+E', 'New formula in the editor'],
    [`${m}+S`, 'Save now (Desq also saves by itself)'],
    ['J / Ctrl+→', 'Next task in the set'],
    ['K / Ctrl+←', 'Previous task in the set'],
    ['Alt+↑ / Alt+↓', 'Move a task up or down in its set'],
    [`${m}+click / Shift+click`, 'Select several tasks in the sidebar'],
    [`${m}+Z`, 'Undo the last action, right after it (outside the editors)'],
    ['Esc', 'Close the palette or a dialog'],
  ]
}

const palette = createPalette({ commands: paletteCommands, shortcuts: shortcutList })

function bindPalette() {
  $('#palette-kbd').textContent = `${modKey()} K`
  $('#palette-btn').title = `Search tasks, lobbies and commands (${modKey()}+K)`
  $('#palette-btn').onclick = () => palette.open()
  // capture: works inside the editors too
  document.addEventListener(
    'keydown',
    (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopPropagation()
        palette.open()
      } else if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p' && (state.current || state.setView) && !palette.isOpen()) {
        // Ctrl+P: the print dialog of Desq (task or set, answers or exam paper) instead of printing the page
        e.preventDefault()
        e.stopPropagation()
        openPrint({ setId: state.setView || null })
      } else if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(document.activeElement) && !palette.isOpen()) {
        e.preventDefault()
        palette.openSheet()
      } else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(document.activeElement) && !palette.isOpen()) {
        e.preventDefault()
        openSearch(state.query)
      } else if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(document.activeElement) && !palette.isOpen()) {
        e.preventDefault()
        toggleFormulas()
      }
    },
    true,
  )
}

function bindShell() {
  // the logo goes home; a modified click opens a new tab as usual
  $('#home-link').addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return
    e.preventDefault()
    goHome()
  })
  // the space switch: in the header, and in the sidebar on phones
  document.querySelectorAll('.spaces').forEach((g) => g.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-space]')
    if (!b || b.dataset.space === state.space) return
    await flushSave()
    setSpace(b.dataset.space)
    // leave a task from the other space so each space only shows its own work
    if (state.current && spaceOf(state.current.subject) !== state.space) closeTask()
    else if (state.view === 'empty') renderHome()
    else if (state.lobbiesView) renderLobbies()
    else if (state.examsView) renderExams()
    else if (state.progressView) renderProgress()
    renderList()
  }))
  // the sidebar's views (links with a hash follow by themselves; the home link and the formula sheet are buttons)
  $('#side-nav').addEventListener('click', (e) => {
    const a = e.target.closest('[data-nav]')
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return
    if (a.dataset.nav === 'home') {
      e.preventDefault()
      goHome()
    } else if (a.dataset.nav === 'formulas') {
      toggleFormulas()
      if (isPhone()) setSidebar(false)
    } else if (isPhone() && location.hash === a.getAttribute('href')) setSidebar(false)
  })
  $('#sidebar').addEventListener('click', (e) => {
    // a link in the sidebar to where you are already: the overlay still closes
    const a = e.target.closest('a[href^="#"]')
    if (a && isPhone() && location.hash === a.getAttribute('href')) setSidebar(false)
  })
  $('#side-scrim').onclick = () => setSidebar(false)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    if (!$('#signin-dialog').classList.contains('hidden')) return closeSignIn()
    if (isPhone() && !document.body.classList.contains('sidebar-collapsed')) {
      setSidebar(false)
      $('#sidebar-toggle').focus()
    }
  })
  // the phone tab bar
  $('#tabbar').addEventListener('click', (e) => {
    const a = e.target.closest('[data-tb]')
    if (!a) return
    if (a.dataset.tb === 'tasks') return setSidebar(document.body.classList.contains('sidebar-collapsed'))
    if (a.dataset.tb === 'home') {
      e.preventDefault()
      goHome()
    }
  })
  window.matchMedia(PHONE_Q).addEventListener?.('change', (e) => {
    // across the breakpoint: the overlay starts closed, the desktop column comes back as it was
    let open = true
    try {
      open = localStorage.getItem('desq-sidebar') !== '0'
    } catch {}
    document.body.classList.toggle('sidebar-collapsed', e.matches || !open)
    syncSidebarToggle()
  })
  // sign in: the header, the sidebar note, the grade's note, Settings
  for (const id of ['#signin-top', '#signin-open', '#signin-settings']) $(id).onclick = () => openSignIn()
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-signin]')) openSignIn()
  })
  $('#signin-close').onclick = closeSignIn
  $('#signin-later').onclick = closeSignIn
  $('#signin-dialog').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeSignIn()
  })
  // the task: phone tabs, the ribbon
  $('#phone-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ptab]')
    if (b) setPhoneTab(b.dataset.ptab)
  })
  $('#phone-tabs').addEventListener('keydown', (e) => {
    const order = ['answer', 'steps', 'grade']
    const i = order.indexOf(document.body.dataset.ptab)
    const j = e.key === 'ArrowRight' ? (i + 1) % 3 : e.key === 'ArrowLeft' ? (i + 2) % 3 : -1
    if (j < 0) return
    e.preventDefault()
    setPhoneTab(order[j])
    $(`#phone-tabs [data-ptab="${order[j]}"]`).focus()
  })
  $('#ribbon').addEventListener('mousedown', (e) => {
    // the editor keeps its caret while a ribbon button is pressed
    if (e.target.closest('[data-rb]')) e.preventDefault()
  })
  $('#ribbon').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rb]')
    if (b) ribbonAction(b.dataset.rb)
  })
  // the Grade tab's bar follows what the tab shows
  new MutationObserver(renderGradeBar).observe($('#tab-grade'), { childList: true })
  $('#gb-try').onclick = () => state.current && tryAgain(state.current.id)
  $('#gb-next').onclick = (e) => (e.currentTarget.dataset.next ? openTask(e.currentTarget.dataset.next) : runGrade())
  $('#copy-link').onclick = copyTaskLink
  $('#save-image').onclick = saveAsImage
  $('#rb-print').onclick = () => openPrint()
  $('#rb-dup').onclick = () => duplicateTask()
  badgeSize?.observe($('#answer-host'))
  $('#task-details').addEventListener('toggle', (e) => {
    try {
      localStorage.setItem('desq-details', e.target.open ? '1' : '0')
    } catch {}
  })
  // the head follows its fields
  for (const id of ['max-points', 'source', 'subject']) $('#' + id).addEventListener('input', () => renderTaskHead())
  $('#title').addEventListener('input', () => renderCrumb())
  // the home: Start's buttons and ready tasks, Today's plan and map
  $('#home-body').addEventListener('click', (e) => {
    const el = e.target.closest('[data-home-act],[data-ready],[data-open-task],[data-try],[data-open-set],[data-open-lobby],[data-add-set]')
    if (placeClick(e)) return
    if (!el || e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    const d = el.dataset
    if (d.homeAct === 'blank') return newTask()
    if (d.homeAct === 'sample') {
      const r = startUi.ready[0]
      return r ? openPackTask(r.lobby.id, r.t.packRef) : newTask()
    }
    if (d.ready != null) {
      const r = startUi.ready[Number(d.ready)]
      if (!r) return
      el.setAttribute('aria-busy', 'true')
      return openPackTask(r.lobby.id, r.t.packRef).finally(() => el.removeAttribute('aria-busy'))
    }
    if (d.openTask) return openTask(d.openTask)
    if (d.try) return tryAgain(d.try)
    if (d.openSet) return openSetView(d.openSet)
    if (d.openLobby) {
      const [lid, tid] = d.openLobby.split('/')
      return openLobby(lid, tid || null)
    }
    if (d.addSet) {
      const [lid, tid, level, setNo] = d.addSet.split('|')
      return addFromLobby(lid, { topic: tid, level, setNo: Number(setNo) || 1 })
    }
  })
  // Review: all, low score, getting old
  $('#review-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rf]')
    if (!b) return
    state.reviewFilter = b.dataset.rf
    document.querySelectorAll('#review-seg [data-rf]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)))
    renderReview()
  })
  bindPages()
}

function bind() {
  bindShell()
  bindExam()
  bindPalette()
  bindTheme()
  bindFormulas()
  bindPrint()
  bindSaving()
  // touch screens have no Ctrl+E and no hover: the hints name the editor's formula button and taps instead
  if (touchOnly()) {
    $('#answer-hint').textContent = 'To add a formula, tap Σ Formula in the bar that opens at the top. Write one step per formula so each step can be checked.'
    $('.fs-help').textContent = 'Tap a formula to copy it, then paste it into an answer.'
  }
  $('#prompt-hint').textContent = `Paste or write the task statement. ${formulaKeyHint()}`
  $('#sidebar-toggle').onclick = () => setSidebar(document.body.classList.contains('sidebar-collapsed'))
  $('#new-task').onclick = () => newTask()
  $('#new-task-2').onclick = () => newTask()
  $('#sort-open').onclick = () => openSort()
  $('#sort-go').onclick = () => runSort()
  $('#sort-cancel').onclick = closeSort
  $('#sort-close').onclick = closeSort
  $('#sort-dialog').addEventListener('keydown', (e) => e.key === 'Escape' && closeSort())
  $('#review-lobby').onchange = (e) => {
    state.reviewLobby = e.target.value
    renderReview()
  }
  $('#lobby-grid').onclick = (e) => {
    const a = e.target.closest('[data-lobby]')
    if (!a || e.metaKey || e.ctrlKey) return
    e.preventDefault()
    openLobby(a.dataset.lobby)
  }
  $('#lobby-view').onclick = (e) => {
    const more = e.target.closest('[data-intro-more]')
    if (more) {
      const open = $('#lobby-intro').classList.toggle('open')
      more.setAttribute('aria-expanded', String(open))
      more.textContent = open ? 'Less about this lobby' : 'More about this lobby'
      return
    }
    const el = e.target.closest('[data-home],[data-lopen],[data-ladd],[data-ladd-topic]')
    if (!el) return
    e.preventDefault()
    if (el.dataset.home != null) return openLobbies()
    if (el.dataset.lopen) return openSetView(el.dataset.lopen)
    const opts = {}
    if (el.dataset.laddTopic) opts.topic = el.dataset.laddTopic
    if (el.dataset.laddLevel) Object.assign(opts, { level: el.dataset.laddLevel, setNo: Number(el.dataset.laddSetno) || 1 })
    addFromLobby(state.lobbyView, opts)
  }
  for (const id of ['#set-crumbs', '#set-nav-crumbs']) {
    $(id).onclick = (e) => {
      const a = e.target.closest('[data-lobby-link]')
      if (!a) return
      e.preventDefault()
      const [lid, tid] = a.dataset.lobbyLink.split('/')
      lid ? openLobby(lid, tid || null) : openLobbies()
    }
  }
  $('#new-set').onclick = newSet
  $('#task-list').onclick = (e) => {
    const empty = e.target.closest('[data-empty]')?.dataset.empty
    if (empty === 'courses') {
      state.course = ''
      return renderList()
    }
    if (empty === 'clear') {
      state.query = ''
      state.filter = 'All'
      $('#search').value = ''
      renderList()
      return $('#search').focus()
    }
    const tog = e.target.closest('[data-toggle]')
    if (tog) return toggleCollapse(tog.dataset.toggle)
    const tt = e.target.closest('[data-tree-toggle]')
    if (tt) return toggleTree(tt.dataset.treeToggle, tt.dataset.open === '1')
    const node = e.target.closest('li[data-lobby-node]')
    if (node) {
      const [lid, tid] = node.dataset.lobbyNode.split('/')
      return openLobby(lid, tid || null)
    }
    const head = e.target.closest('li.set-head')
    if (head) return openSetView(head.dataset.set)
    const li = e.target.closest('li[data-id]')
    if (!li) return
    if (e.ctrlKey || e.metaKey || e.shiftKey) return pickTask(li.dataset.id, e.shiftKey)
    if (state.selected.size) state.selected.clear()
    openTask(li.dataset.id)
  }
  $('#task-list').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    const head = e.target.closest('li.set-head')
    const li = e.target.closest('li[data-id]')
    const node = e.target.closest('li[data-lobby-node]')
    if (node && !e.target.closest('[data-tree-toggle]')) {
      e.preventDefault()
      const [lid, tid] = node.dataset.lobbyNode.split('/')
      openLobby(lid, tid || null)
    } else if (head && !e.target.closest('[data-toggle],[data-tree-toggle]')) {
      e.preventDefault()
      openSetView(head.dataset.set)
    } else if (li) {
      e.preventDefault()
      if (e.key === ' ') pickTask(li.dataset.id, e.shiftKey)
      else openTask(li.dataset.id)
    }
  })
  bindDrag()
  $('#select-bar').onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act
    if (act === 'clear') {
      state.selected.clear()
      renderList()
    } else if (act === 'make-set') await makeSetFrom(orderedSelection())
    else if (act === 'ungroup') {
      const ids = orderedSelection()
      state.selected.clear()
      await changeMembership(`Took ${plural(ids.length, 'task', 'tasks')} out of their set.`, () => ungroup(ids))
    }
  }
  $('#course-filter').onchange = (e) => {
    state.course = e.target.value
    renderList()
  }
  for (const id of ['set-title', 'set-course', 'set-description', 'set-time']) $('#' + id).addEventListener('input', scheduleSetSave)
  for (const id of ['set-subject', 'set-mode', 'set-purple']) $('#' + id).addEventListener('change', saveSet)
  $('#delete-set').onclick = deleteSet
  $('#set-add-task').onclick = () => newTask({ setId: state.setView })
  $('#set-rows').onclick = (e) => {
    const tr = e.target.closest('tr[data-id]')
    if (tr) openTask(tr.dataset.id)
  }
  $('#set-rows').addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr[data-id]')
    if (tr && e.key === 'Enter') openTask(tr.dataset.id)
  })
  $('#set-nav-title').onclick = (e) => {
    e.preventDefault()
    const set = setOf(rowOf(state.current?.id) || state.current)
    if (set) openSetView(set.id)
  }
  $('#prev-task').onclick = () => stepTask(-1)
  $('#next-task').onclick = () => stepTask(1)
  $('#task-set').onchange = (e) => moveCurrentToSet(e.target.value)
  $('#grading-mode').onchange = (e) => changeMode(e.target.value)
  $('#add-part').onclick = addPart
  $('#parts').addEventListener('click', (e) => {
    const sec = e.target.closest('.part')
    const p = sec && state.parts?.find((x) => x.id === sec.dataset.part)
    if (!p) return
    if (e.target.closest('.part-remove')) removePart(p.id)
    else if (e.target.closest('.part-check')) checkTask(checkJob([p]))
  })
  $('#parts').addEventListener('input', (e) => {
    if (!e.target.classList.contains('part-max')) return
    const p = state.parts?.find((x) => x.id === e.target.closest('.part')?.dataset.part)
    if (!p) return
    p.maxPoints = Math.max(0, Math.min(60, Math.round(Number(e.target.value)) || 0))
    $('#max-points').value = Sets.partsTotal(state.parts)
    scheduleSave()
  })
  document.addEventListener('keydown', (e) => {
    const editing = typing(document.activeElement)
    // Alt+↑/↓: move the focused (or open) task within its set
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !editing) {
      const id = document.activeElement?.closest?.('[data-id]')?.dataset.id || state.current?.id
      if (!id || !setOf(rowOf(id))) return
      e.preventDefault()
      moveInSet(id, e.key === 'ArrowUp' ? -1 : 1).then(() => {
        const el = document.querySelector(`#task-list li[data-id="${id}"]`) || document.querySelector(`#set-rows tr[data-id="${id}"]`)
        if (document.activeElement === document.body || !document.activeElement) el?.focus()
      })
      return
    }
    // Ctrl+Z right after an action with an Undo button
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && toastUndo && !editing) {
      e.preventDefault()
      runToastUndo()
      return
    }
    // J/K or Ctrl+→/←: next and previous task of the set
    if (!state.current || editing || e.altKey || e.metaKey) return
    const next = (!e.ctrlKey && e.key === 'j') || (e.ctrlKey && e.key === 'ArrowRight')
    const prev = (!e.ctrlKey && e.key === 'k') || (e.ctrlKey && e.key === 'ArrowLeft')
    if (next || prev) {
      e.preventDefault()
      stepTask(next ? 1 : -1)
    }
  })
  // moving a task to Physics (or back) moves it to that space
  $('#subject').addEventListener('change', () => {
    const sp = spaceOf($('#subject').value)
    if (sp !== state.space) setSpace(sp)
  })
  $('#subject-filter').onclick = (e) => {
    const c = e.target.closest('.chip')
    if (!c) return
    state.filter = c.dataset.s
    renderList()
  }
  $('#search').oninput = (e) => {
    state.query = e.target.value
    renderList()
    // content matches join the list as soon as the index is loaded
    if (state.query.trim() && !searchUi.docs) searchIndex().then(() => renderList(), () => {})
  }
  $('#search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      openSearch(state.query)
    }
  })
  $('#search-all').onclick = (e) => {
    e.preventDefault()
    openSearch(state.query)
  }
  $('#content-search').addEventListener('input', () => scheduleSearch())
  $('#content-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      runSearch()
    }
  })
  for (const id of ['sf-course', 'sf-set', 'sf-status', 'sf-min', 'sf-max']) $('#' + id).addEventListener(id.startsWith('sf-m') ? 'input' : 'change', () => scheduleSearch(150))
  $('#sf-clear').onclick = () => {
    for (const id of ['sf-course', 'sf-set', 'sf-status', 'sf-min', 'sf-max']) $('#' + id).value = ''
    runSearch()
  }
  $('#search-results').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-id]')
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return
    e.preventDefault()
    openFromSearch(a.dataset.id)
  })
  $('#editor-view').addEventListener('input', clearHighlights)
  for (const id of ['title', 'subject', 'source', 'max-points', 'guidelines']) {
    $('#' + id).addEventListener('input', scheduleSave)
  }
  $('#lang-toggle').onclick = (e) => {
    const b = e.target.closest('button[data-lang]')
    if (b) setLang(b.dataset.lang)
  }
  $('#check-btn').onclick = () => runCheck()
  $('#grade-btn').onclick = runGrade
  bindLean()
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)))
  // the tabs as a tab list: arrow keys move between them, Home and End go to the ends
  $('.tabs').addEventListener('keydown', (e) => {
    const tabs = [...document.querySelectorAll('.tabs button')].filter((b) => !b.classList.contains('hidden'))
    const i = tabs.indexOf(document.activeElement)
    if (i < 0) return
    const j = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1
    if (j < 0) return
    e.preventDefault()
    setTab(tabs[j].dataset.tab)
    tabs[j].focus()
  })
  $('#tab-history').onclick = (e) => {
    const h = e.target.closest('.hist, .hc-col')
    if (!h) return
    renderGrade(state.current.gradings[Number(h.dataset.i)])
    setTab('grade')
  }
  // a column and its row in the list light up together
  const histLink = (on) => (e) => {
    const h = e.target.closest?.('.hist, .hc-col')
    if (!h) return
    for (const el of $('#tab-history').querySelectorAll(`.hist[data-i="${h.dataset.i}"], .hc-col[data-i="${h.dataset.i}"]`)) el.classList.toggle('linked', on)
  }
  $('#tab-history').addEventListener('pointerover', histLink(true))
  $('#tab-history').addEventListener('pointerout', histLink(false))
  $('#tab-history').addEventListener('focusin', histLink(true))
  $('#tab-history').addEventListener('focusout', histLink(false))
  $('#delete-task').onclick = async () => {
    if (!state.current) return
    await flushSave()
    const { id, title } = state.current
    await store.remove(id)
    // leave the list at once, before the reload answers
    state.tasks = state.tasks.filter((t) => t.id !== id)
    closeTask()
    loadTasks()
    driveChanged()
    toast(`Moved “${title || 'Untitled task'}” to the trash.`, async () => {
      if (await restoreFromTrash('task', id, { quiet: true })) await openTask(id)
    })
  }
  $('#duplicate-task').onclick = () => duplicateTask()
  // "More" on Progress stays open while you come and go
  $('#progress-body').addEventListener('toggle', (e) => {
    if (e.target.classList?.contains('pg-more')) progressUi.more = e.target.open
  }, true)
  $('#progress-body').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-task], a[data-set]')
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    if (a.dataset.task) openTaskAnywhere(a.dataset.task)
    else openSetAnywhere(a.dataset.set)
  })
  $('#review-list').onclick = (e) => {
    const b = e.target.closest('button[data-try], button[data-open], a[data-id]')
    if (!b || e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    if (b.dataset.try) tryAgain(b.dataset.try)
    else openTaskAnywhere(b.dataset.open || b.dataset.id)
  }
  $('#tab-history').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-attempt]')
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    openTaskAnywhere(a.dataset.attempt)
  })
  $('#trash-body').onclick = (e) => {
    const b = e.target.closest('button[data-restore]')
    if (!b) return
    b.disabled = true
    restoreFromTrash(b.dataset.restore, b.dataset.id)
  }
  $('#tab-versions').addEventListener('click', (e) => {
    const b = e.target.closest('button.version')
    if (b) showVersion(b.dataset.key)
  })
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      state.dirty = true
      flushSave()
    }
  })
}

// the labels and buttons that differ between a visitor (pages in this browser) and a notebook on the server
function applyMember() {
  const m = state.member
  document.body.classList.remove('guest-boot', 'member', 'guest')
  document.body.classList.add(m ? 'member' : 'guest')
  $('#new-task-label').textContent = m ? 'New task' : 'New page'
  $('#nav-home-label').textContent = m ? 'Today' : 'Start'
  $('#tb-home-label').textContent = m ? 'Today' : 'Start'
  $('#tb-tasks-label').textContent = m ? 'Tasks' : 'Pages'
  $('#list-title').textContent = m ? 'Notebook' : 'In this browser'
  $('#search').placeholder = m ? 'Filter tasks' : 'Filter pages'
  $('#terms-link').classList.toggle('hidden', !TERMS_URL)
  if (TERMS_URL) $('#terms-link').href = TERMS_URL
  const who = String(state.config?.user || '')
  const name = firstName()
  $('#account-btn').textContent = (name || who || 'D').trim().charAt(0) || 'D'
  $('#account-btn').title = who ? `${who}: account and settings` : 'Settings'
  if (m && !who) $('#account-sub').textContent = 'This computer: the notebook is in the data folder'
  try {
    if (m && state.config?.user) localStorage.setItem('desq-was-signed-in', '1')
  } catch {}
}

async function init() {
  bind()
  setSpace(initialSpace())
  try {
    state.collapsed = new Set(JSON.parse(localStorage.getItem('desq-collapsed') || '[]'))
  } catch {}
  try {
    state.lang = localStorage.getItem('desq-lang') === 'fi' ? 'fi' : 'en'
  } catch {}
  if (!auth.token()) auth.store(null)
  state.config = await api('GET', '/api/config')
  $('#tabbtn-lean').classList.toggle('hidden', !state.config.canLean)
  const cloud = Boolean(state.config.googleClientId)
  state.signedIn = Boolean(state.config.user)
  // cloud version without a sign-in: the notebook lives in this browser
  store = cloud && !state.signedIn ? browserStore : remoteStore
  // who is here: a visitor gets the math-editor software, a notebook on the server (signed in, or this computer's
  // own Desq) gets the same shell plus the restrained game layer (Today, the map, milestones, exams)
  state.member = store !== browserStore
  applyMember()
  if (cloud && !state.signedIn) {
    showSignIn()
    let was = false
    try {
      was = localStorage.getItem('desq-was-signed-in') === '1'
    } catch {}
    // signed in here before: Google can sign in again by itself (auto_select)
    if (was) auth.init().then(() => google.accounts.id.prompt()).catch(() => {})
  }
  auth.session = state.config.signedInWith === 'session'
  const t = auth.token()
  if (t && state.signedIn) auth.store(t) // without a session: schedules the quiet refresh before the hour is up
  // signed in with a Google ID token but no session yet (the first visit after this change): get one now
  if (state.signedIn && state.config.signedInWith === 'google' && t) auth.startSession(t)
  if (cloud && state.signedIn) auth.init().catch(() => {})
  if (state.config.user && state.config.user !== 'public') {
    $('#who').innerHTML =
      `<span title="Your tasks are only visible to you">${esc(state.config.user)}</span>` +
      (['google', 'session'].includes(state.config.signedInWith) || state.config.logoutUrl ? ' <a href="#" id="sign-out" class="btn small">Sign out</a>' : '')
    $('#who').classList.remove('hidden')
    $('#account-sub').textContent = 'Signed in with Google: your notebook is only visible to you'
    $('#sign-out')?.addEventListener('click', (e) => {
      e.preventDefault()
      auth.signOut()
    })
  }
  if (cloud && state.signedIn) {
    driveInit()
    offerMove()
    bindDriveBrowser()
  }
  $('#model-line').textContent = !state.config.hasApiKey
    ? 'Grading off: no API key in .env'
    : store === browserStore
      ? `${state.config.freeGradesPerDay} free gradings a day · step checks are unlimited`
      : `Grading with ${state.config.model}`
  state.view = 'empty'
  renderNav()
  await loadTasks()
  await restoreUnsaved()
  followHash()
  lobbyFromUrl()
  // once the catalog is here, lobby and topic titles replace their ids in the sidebar and the breadcrumbs
  loadCatalog().then(() => {
    renderList()
    if (state.setView) renderSetView()
    if (state.current) renderSetNav()
  }).catch(() => {})
  // Back/Forward and an edited link open what the hash names; the app's own hash changes name what is open already
  window.addEventListener('hashchange', followHash)
  healFormulaImages()
}

const PAGES = { lobbies: ['lobbies', () => openLobbies()], exams: ['exams', () => openExams()], connections: ['connect', () => openConnections()], settings: ['settings', () => openSettings()], about: ['about', () => openAbout()], guide: ['guide', () => openGuide()] }
async function followHash() {
  const id = location.hash.slice(1)
  if (PAGES[id]) {
    if (state.view !== PAGES[id][0]) PAGES[id][1]()
    return
  }
  if (id === 'trash') {
    if (!state.trashView) openTrash()
    return
  }
  if (id === 'search') {
    if (!state.searchView) openSearch(state.query)
    return
  }
  if (id === 'review') {
    if (!state.reviewView) openReview()
    return
  }
  if (id === 'progress') {
    if (!state.progressView) openProgress()
    return
  }
  if (id.startsWith('lobby=')) {
    const [lid, tid] = id.slice(6).split('/')
    if (state.lobbyView !== lid) openLobby(lid, tid || null)
    else if (tid) document.getElementById('lt-' + tid)?.scrollIntoView({ block: 'start' })
    return
  }
  const known = () => (id.startsWith('set=') ? state.sets.some((s) => s.id === id.slice(4)) : state.tasks.some((t) => t.id === id))
  // a task or set made elsewhere (another tab, the Drive sync) since the list was loaded
  if (id && !known()) await loadTasks()
  if (id !== location.hash.slice(1)) return
  if (id.startsWith('set=')) {
    if (state.setView !== id.slice(4) && known()) openSetView(id.slice(4))
  } else if (id) {
    if (state.current?.id !== id && known()) openTask(id)
  } else if (state.view && state.view !== 'empty') closeTask()
}

// ---------------------------------------------------------------- Google Drive sync (cloud version)
// Two-way sync with a "Desq" folder in the user's own Drive (docs/drive-two-way-sync.md): one Markdown file per
// task, edited on either side; new files in Desq/Inbox become tasks. It runs here in the open tab, 20 s after a
// save, every 5 minutes while the Google permission lasts (about an hour) and on "Sync now". The pass itself is in
// drivesync.js. Uses the drive.file scope (Desq sees only what it made) and, for the Inbox, drive.readonly.
const drive = {
  token: null, tokenUntil: 0, canRead: false, client: null,
  // phase 2: the Worker keeps a lasting Drive permission (config.driveOffline: set up on the server;
  // connected: this user gave it) and hands out access tokens, so there is no "sign in again"
  connected: false,
  holder: 'tab-' + Math.random().toString(36).slice(2, 10), // this tab, for the sync lock shared with the server
  sync: null, // meta/drive-sync.json
  oldBackup: null, // meta/drive.json of the old one-way "Desq backup", if there was one
  syncing: false, again: false, timer: null, report: null, error: null, needSignIn: false, notices: [],
}
const DRIVE_API = 'https://www.googleapis.com/drive/v3'

let gsiLoading = null
function loadGsi() {
  if (window.google?.accounts?.oauth2 && window.google?.accounts?.id) return Promise.resolve()
  if (gsiLoading) return gsiLoading
  return (gsiLoading = new Promise((resolve, reject) => {
    const sc = document.createElement('script')
    sc.src = 'https://accounts.google.com/gsi/client?hl=en'
    sc.onload = resolve
    sc.onerror = () => {
      gsiLoading = null
      reject(new Error('Could not load Google sign-in'))
    }
    document.head.appendChild(sc)
  }))
}

// read: also the read-only permission (Open from Drive, "Inbox: allow reading"). Google shows its "unverified app"
// warning for that one, so the sync itself asks only for drive.file; a read permission given before comes along
// by itself (Google includes the scopes granted earlier)
async function driveToken(interactive, read = false) {
  if (drive.token && Date.now() < drive.tokenUntil && (!read || drive.canRead)) return drive.token
  if (state.config.driveOffline) return driveTokenFromServer(interactive, read)
  if (!interactive && read && !drive.canRead) throw new Error('sign in to Google Drive again')
  if (!interactive && (!drive.token || Date.now() >= drive.tokenUntil)) throw new Error('sign in to Google Drive again')
  await loadGsi()
  const scopes = ['https://www.googleapis.com/auth/drive.file', ...(read || drive.canRead ? [DRIVE_READ] : [])]
  return new Promise((resolve, reject) => {
    drive.client = google.accounts.oauth2.initTokenClient({
      client_id: state.config.googleClientId,
      scope: scopes.join(' '),
      hint: state.config.user || undefined,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error))
        drive.token = r.access_token
        drive.tokenUntil = Date.now() + (Number(r.expires_in || 3600) - 60) * 1000
        drive.canRead = google.accounts.oauth2.hasGrantedAllScopes(r, DRIVE_READ)
        drive.needSignIn = false
        if (read && !drive.canRead) return reject(new Error('access_denied'))
        resolve(drive.token)
      },
      error_callback: (e) => reject(new Error(e.type || 'popup closed')),
    })
    drive.client.requestAccessToken({ prompt: interactive && !drive.token ? 'consent' : '' })
  })
}

const driveTokenValid = () => Boolean(drive.token && Date.now() < drive.tokenUntil)
// a pass can start without a click: the token is valid, or the Worker makes a new one
const driveCanPass = () => driveTokenValid() || drive.connected

const DRIVE_FILE = 'https://www.googleapis.com/auth/drive.file'
function useServerToken(t) {
  drive.token = t.access_token
  drive.tokenUntil = Date.now() + (Number(t.expires_in || 3600) - 60) * 1000
  drive.canRead = Boolean(t.canRead)
  drive.connected = true
  drive.needSignIn = false
  state.config.driveConnected = true
  return drive.token
}

// phase 2: access tokens come from the Worker, made from the lasting permission given once. Without it (never given,
// withdrawn in the Google Account, or the read permission is needed) the Google window asks for it, after a click.
async function driveTokenFromServer(interactive, read, fresh = false) {
  if (drive.connected) {
    try {
      const t = useServerToken(await api('GET', '/api/drive/token' + (fresh ? '?fresh=1' : '')))
      if (!read || drive.canRead) return t
    } catch (e) {
      if (!['not_connected', 'reconnect', 'unreadable'].includes(e.code)) throw e
      drive.connected = false
      state.config.driveConnected = false
      drive.token = null
    }
  }
  if (!interactive) throw new Error('sign in to Google Drive again')
  return driveConnect(read || drive.canRead)
}

// the Google window for the lasting permission: a one-time code that the Worker trades for it
async function driveConnect(read) {
  await loadGsi()
  const code = await new Promise((resolve, reject) => {
    google.accounts.oauth2
      .initCodeClient({
        client_id: state.config.googleClientId,
        scope: [DRIVE_FILE, ...(read ? [DRIVE_READ] : [])].join(' '),
        ux_mode: 'popup',
        include_granted_scopes: true,
        login_hint: state.config.user || undefined,
        callback: (r) => (r.error ? reject(new Error(r.error)) : resolve(r.code)),
        error_callback: (e) => reject(new Error(e.type || 'popup closed')),
      })
      .requestCode()
  })
  const t = useServerToken(await api('POST', '/api/drive/connect', { code }))
  if (drive.sync?.disconnected) {
    delete drive.sync.disconnected
    await api('PUT', '/api/drive/sync-state', drive.sync).catch(() => {})
  }
  if (read && !drive.canRead) throw new Error('access_denied')
  return t
}

async function gd(method, url, body, headers = {}) {
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${drive.token}`, ...headers }, body })
  if (!res.ok) throw new Error(`Drive ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return res.status === 204 ? null : res.json()
}

const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

// the sync code is loaded only when it is used
let syncModule = null
const loadSync = () => (syncModule ||= import('./drivesync.js').catch((e) => {
  syncModule = null
  throw e
}))

const driveClientNow = (sync) => sync.driveClient((...a) => fetch(...a), () => drive.token)

// the open task, updated from a Drive edit: the editors show the new text before it is saved,
// so whatever is typed next already includes it
function applyToEditor(fields) {
  const t = state.current
  Object.assign(t, fields)
  if ('title' in fields) $('#title').value = t.title
  if ('subject' in fields) {
    $('#subject').value = t.subject
    if (spaceOf(t.subject) !== state.space) setSpace(spaceOf(t.subject), { keepFilter: true })
  }
  if ('source' in fields) $('#source').value = t.source
  if ('maxPoints' in fields) $('#max-points').value = t.maxPoints
  if ('guidelines' in fields) {
    $('#guidelines').value = t.guidelines
    if (t.guidelines && (t.gradings || []).length) $('#guidelines-block').open = true
  }
  if ('promptHtml' in fields) {
    state.promptHtml = state.saved.en = t.promptHtml
    mountPrompt('en')
  }
  if ('promptHtmlFi' in fields) {
    state.promptHtmlFi = state.saved.fi = t.promptHtmlFi
    mountPrompt('fi')
  }
  if ('answerHtml' in fields) {
    state.answerHtml = t.answerHtml
    state.answerText = t.answerText || ''
    mountAnswer()
  }
  if ('parts' in fields) {
    state.parts = t.parts?.length ? t.parts.map((p) => ({ ...p })) : null
    state.partSaved = Object.fromEntries((state.parts || []).map((p) => [p.id, { en: p.promptHtml || '', fi: p.promptHtmlFi || '' }]))
    renderParts()
    renderSteps(t.lastCheck)
  }
  if ('promptHtml' in fields || 'promptHtmlFi' in fields) scheduleTranslate(1000)
}

// Desq as the sync pass sees it (drivesync.js)
function desqForSync() {
  return {
    exportAll: () => api('GET', '/api/export'),
    async updateTask(id, fields) {
      const open = state.current?.id === id
      if (unsavedTask(id)) return { skipped: true } // being typed in or not saved yet: the next pass treats it as a conflict
      if (open) applyToEditor(fields)
      const r = await api('PUT', `/api/tasks/${id}?via=drive`, fields)
      if (state.current?.id === id) {
        state.current.updatedAt = r.updatedAt
        $('#save-state').textContent = `Updated from Drive ${fmtDate(r.updatedAt)}`
      }
      return r
    },
    async deleteTask(id) {
      if (unsavedTask(id)) return { skipped: true }
      const r = await api('DELETE', `/api/tasks/${id}`)
      if (state.current?.id === id) closeTask()
      return r
    },
    async setConflict(id, conflict) {
      const r = await api('PUT', `/api/tasks/${id}/drive-conflict`, conflict)
      if (state.current?.id === id) {
        state.current.driveConflict = r.driveConflict
        renderConflict()
      }
      return r
    },
    async createTask(body) {
      const { answerHtml, answerText, ...rest } = body
      const t = await api('POST', '/api/tasks', rest)
      if (answerHtml) await api('PUT', `/api/tasks/${t.id}?via=drive`, { answerHtml, answerText })
      return t
    },
    driveImport: (body) => api('POST', '/api/drive-import', body),
    async uploadImage(bytes, type) {
      const headers = { 'Content-Type': type }
      if (auth.token()) headers.Authorization = 'Bearer ' + auth.token()
      const res = await fetch(BASE + '/api/images', { method: 'POST', headers, body: bytes })
      if (!res.ok) throw new Error(`image upload ${res.status}`)
      return res.json()
    },
    async image(name) {
      const res = await fetch(`${BASE}/images/${name}`, { headers: auth.token() ? { Authorization: 'Bearer ' + auth.token() } : {} })
      if (!res.ok) throw new Error(`image ${name}: ${res.status}`)
      return res.blob()
    },
    saveState: (s) => api('PUT', `/api/drive/sync-state?lock=${drive.holder}`, s), // also renews this tab's lock
    setTasks: (id, ops) => api('POST', `/api/sets/${id}/tasks`, ops),
    listSets: () => api('GET', '/api/sets'),
    createSet: (body) => api('POST', '/api/sets', body),
    lobbyCatalog: () => loadCatalog(),
  }
}

// a pass a little later (after a save: 20 s, so a burst of edits is one pass)
function schedulePass(delay = 20_000) {
  if (!drive.sync?.folderId) return
  clearTimeout(drive.timer)
  drive.timer = setTimeout(() => runPass(), delay)
}
// something changed in this notebook: Drive follows
const driveChanged = () => schedulePass()

async function runPass({ interactive = false, retried = false } = {}) {
  if (!drive.sync?.folderId) return
  if (drive.sync.disconnected && !interactive) return
  if (drive.syncing) {
    drive.again = true
    return
  }
  if (!interactive && !driveCanPass()) {
    // the browser opens the Google window only after a click
    drive.needSignIn = true
    renderDrive()
    return
  }
  drive.syncing = true
  renderDrive()
  let retryNow = false
  try {
    await driveToken(interactive) // first, while the click still counts for the Google window
    await flushSave()
    const sync = await loadSync()
    const pass = async () => {
      // one pass at a time across tabs, devices and the scheduled pass on the server
      const lock = await api('POST', '/api/drive/lock', { holder: drive.holder }).catch((e) => (e.status === 409 ? null : Promise.reject(e)))
      if (!lock) return { busy: true }
      try {
        // the latest state: another tab, device or the server may have synced since
        const saved = await api('GET', '/api/drive/sync-state')
        if (!saved.folderId) return { state: saved, report: null }
        if (saved.disconnected) delete saved.disconnected
        // the server leaves the syncing to an open tab while it keeps passing
        saved.lastPassBy = 'browser'
        saved.serverError = null
        return await sync.syncPass({ drive: driveClientNow(sync), desq: desqForSync(), state: saved, canRead: drive.canRead })
      } finally {
        api('POST', '/api/drive/lock', { holder: drive.holder, release: true }).catch(() => {})
      }
    }
    // one pass at a time across this browser's tabs
    const r = navigator.locks ? await navigator.locks.request('desq-drive-sync', pass) : await pass()
    if (r.busy) {
      // another device or the server is syncing: try again in half a minute
      clearTimeout(drive.timer)
      drive.timer = setTimeout(() => runPass(), 30_000)
      return
    }
    drive.sync = r.state
    drive.report = r.report
    drive.error = null
    if (r.report) await afterPass(r.report)
  } catch (e) {
    if (/Drive 401/.test(e.message) && drive.connected && !retried) {
      // the access token died early: one new one from the Worker, then the pass again
      drive.token = null
      try {
        useServerToken(await api('GET', '/api/drive/token?fresh=1'))
        retryNow = true
      } catch {
        drive.connected = false
        drive.needSignIn = true
      }
    } else if (/sign in to Google Drive again|Drive 401|popup|access_denied/.test(e.message)) {
      drive.needSignIn = true
      if (/Drive 401/.test(e.message)) drive.token = null
    } else drive.error = e.message
  } finally {
    drive.syncing = false
    renderDrive()
    if (retryNow) setTimeout(() => runPass({ interactive, retried: true }))
    else if (drive.again) {
      drive.again = false
      schedulePass(2000)
    }
  }
}

async function afterPass(report) {
  if (report.changedTasks.length || report.inbox.created || report.conflicts.length) await loadTasks()
  // tasks made from Inbox files get their own file in Drive
  if (report.inbox.created) schedulePass(3000)
  if (drive.oldBackup?.folderId && !drive.sync.oldBackupNoticeShown && drive.sync.lastSync) {
    drive.notices.push('Synced. The old “Desq backup” folder in your Drive is no longer updated; you can remove it by hand.')
    drive.sync.oldBackupNoticeShown = true
    api('PUT', '/api/drive/sync-state', drive.sync).catch(() => {})
  }
}

// "Sync with Google Drive" asks only for drive.file (no "unverified app" warning). With the read permission already
// given, the user picks where the Desq folder goes; without it Desq cannot list folders, so it goes into My Drive.
async function driveSetup() {
  try {
    await driveToken(true)
  } catch (e) {
    drive.error = /access_denied|popup/.test(e.message) ? 'Google Drive permission not given' : e.message
    renderDrive()
    return
  }
  if (drive.canRead) openDriveBrowser({ pick: true })
  else await createSyncFolder(null, 'My Drive', { picked: false })
}

async function createSyncFolder(parentId, parentName, { picked = true } = {}) {
  drive.syncing = true
  drive.error = null
  renderDrive('Setting up the Desq folder…')
  try {
    const sync = await loadSync()
    const { state: s, fellBack } = await sync.setupFolder({ drive: driveClientNow(sync), parentId })
    s.parentName = fellBack ? 'My Drive' : parentName || 'My Drive'
    await api('PUT', '/api/drive/sync-state', s)
    drive.sync = s
    if (fellBack) {
      drive.notices.push(`Google Drive did not let Desq make a folder in “${parentName}”, so the Desq folder is in My Drive. You can move it anywhere in Drive; syncing keeps working.`)
    } else if (!picked) {
      drive.notices.push('The Desq folder is in My Drive. You can move it anywhere in Drive; syncing keeps working.')
    }
  } catch (e) {
    drive.error = e.message
    return
  } finally {
    drive.syncing = false
    renderDrive()
  }
  await runPass()
}

const timeShort = (iso) => {
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return today
    ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

// the official Google Drive logo, unchanged (only resized), before the sync line: Google's branding guidelines
const GDRIVE_LOGO = '<img class="gdrive-logo" src="google-drive-logo.png" alt="" width="16" height="16" title="Google Drive" />'
// the Drive state in short: the pill on Connections and the row in the sidebar
function renderDriveState(text, kind) {
  $('#drive-pill').className = `pill${kind ? ' ' + kind : ''}`
  $('#drive-pill').textContent = text
  $('#drive-mini').classList.remove('hidden')
  const m = $('#drive-mini-state')
  m.textContent = text.replace(/^Synced /, '')
  m.className = `m${kind === 'ok' ? ' good' : kind === 'warn' ? ' bad' : ''}`
}
function renderDrive(msg) {
  const el = $('#drive')
  el.classList.remove('hidden')
  if (msg || drive.syncing) {
    el.innerHTML = `<div>${GDRIVE_LOGO}${esc(msg || 'Syncing…')}</div>`
    renderDriveState('Syncing…', '')
    return
  }
  {
    const s0 = drive.sync || {}
    const trouble = drive.error || drive.needSignIn || (s0.problems || []).length || state.tasks.some((t) => t.driveConflict) || s0.serverError
    if (!s0.folderId) renderDriveState('Not set up', '')
    else if (s0.disconnected) renderDriveState('Disconnected', 'warn')
    else if (trouble) renderDriveState('Needs a look', 'warn')
    else renderDriveState(s0.lastSync ? `Synced ${timeShort(s0.lastSync)}` : 'Not synced yet', s0.lastSync ? 'ok' : '')
  }
  const s = drive.sync || {}
  const lines = []
  if (!s.folderId) {
    lines.push(`${GDRIVE_LOGO}<a href="#" data-drive="setup">Sync with Google Drive</a>`)
  } else {
    const rootProblem = (s.problems || []).find((p) => p.kind === 'root')
    if (s.disconnected) {
      lines.push(`${GDRIVE_LOGO}Google Drive · disconnected · <a href="#" data-drive="sync">Connect again</a> · <a href="${esc(folderUrl(s.folderId))}" target="_blank" rel="noopener">Open folder</a>`)
    } else if (rootProblem) {
      lines.push(`${GDRIVE_LOGO}Google Drive: <a href="${esc(rootProblem.link || folderUrl(s.folderId))}" target="_blank" rel="noopener">${esc(rootProblem.message)}</a> · <a href="#" data-drive="sync">Sync now</a> · <a href="#" data-drive="restart">Start again</a>`)
    } else {
      const off = drive.connected ? ' · <a href="#" data-drive="disconnect" title="Desq forgets its Drive permission; the Desq folder stays in your Drive">Disconnect</a>' : ''
      lines.push(`${GDRIVE_LOGO}Google Drive · ${s.lastSync ? `synced ${esc(timeShort(s.lastSync))}` : 'not synced yet'} · <a href="#" data-drive="sync">Sync now</a> · <a href="${esc(folderUrl(s.folderId))}" target="_blank" rel="noopener">Open folder</a>${off}`)
    }
    const problems = []
    const offline = state.config.driveOffline
    if (s.disconnected) {
      // nothing more to show until it is connected again
    } else if (drive.needSignIn) {
      // with lasting access set up on the server, one click gives it, and this does not come back
      problems.push(offline
        ? '<a href="#" data-drive="sync" title="Give Desq lasting Drive access once: it then also syncs every 10 minutes with no tab open">Drive: connect again</a>'
        : '<a href="#" data-drive="sync">Drive: sign in again</a>')
    }
    if (s.serverError && !s.disconnected) problems.push(`<span title="${esc(timeShort(s.serverError.at))}">Sync with no tab open failed: ${esc(s.serverError.message)}</span>`)
    const conflicts = state.tasks.filter((t) => t.driveConflict)
    if (conflicts.length) problems.push(`<a href="#" data-drive="conflict" title="${esc(conflicts.map((t) => t.title).join(', '))}">${plural(conflicts.length, 'conflict', 'conflicts')}</a>`)
    const unreadable = s.unreadable || []
    if (unreadable.length) {
      problems.push(`<a href="${esc(unreadable[0].link)}" target="_blank" rel="noopener" title="${esc(unreadable.map((u) => `${u.name}: ${u.error}`).join('\n'))}">${plural(unreadable.length, 'file', 'files')} unreadable</a>`)
    }
    const inboxErrors = s.inboxErrors || []
    if (inboxErrors.length) {
      problems.push(`<a href="${esc(inboxErrors[0].link)}" target="_blank" rel="noopener" title="${esc(inboxErrors.map((u) => `${u.name}: ${u.error}`).join('\n'))}">${plural(inboxErrors.length, 'Inbox file', 'Inbox files')} not read</a>`)
    }
    for (const p of (s.problems || []).filter((p) => p.kind !== 'root')) {
      problems.push(`<a href="${esc(p.link || folderUrl(s.folderId))}" target="_blank" rel="noopener">${esc(p.message)}</a>`)
    }
    if (drive.report?.needsRead && !drive.canRead) problems.push('<a href="#" data-drive="allow-read" title="Desq needs the read-only Drive permission to read files you put in Desq/Inbox">Inbox: allow reading</a>')
    if (problems.length) lines.push(problems.join(' · '))
  }
  if (drive.error) lines.push(`Drive: ${esc(drive.error)}`)
  drive.notices.forEach((n, i) => lines.push(`${esc(n)} <a href="#" data-drive="notice-ok" data-i="${i}">OK</a>`))
  el.innerHTML = lines.map((l) => `<div>${l}</div>`).join('')
}

const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`

// the banner on a task that was edited in Drive and in Desq between two passes
function renderConflict() {
  const el = $('#drive-conflict')
  const c = state.current?.driveConflict
  el.classList.toggle('hidden', !c)
  if (!c) return
  el.innerHTML = `Edited in Drive and in Desq at the same time; the Drive version was saved as a copy <a href="https://drive.google.com/file/d/${esc(c.fileId)}/view" target="_blank" rel="noopener">Open the Drive copy</a> <button class="btn small" id="conflict-dismiss">Dismiss</button>`
  $('#conflict-dismiss').onclick = async () => {
    const t = state.current
    try {
      await api('PUT', `/api/tasks/${t.id}/drive-conflict`, null)
      delete t.driveConflict
      const row = state.tasks.find((x) => x.id === t.id)
      if (row) delete row.driveConflict
      renderConflict()
      renderDrive()
    } catch (e) {
      el.insertAdjacentText('beforeend', ' ' + e.message)
    }
  }
}

async function driveInit() {
  const [s, old] = await Promise.all([api('GET', '/api/drive/sync-state').catch(() => ({})), api('GET', '/api/drive').catch(() => ({}))])
  drive.sync = s
  drive.oldBackup = old
  drive.connected = Boolean(state.config.driveOffline && state.config.driveConnected)
  renderDrive()
  // ready before the first click: the browser lets the Google window open only right after a click
  loadGsi().catch(() => {})
  // set up: a first pass (without a valid Google permission it only shows "Drive: sign in again")
  if (s.folderId) runPass()
  $('#drive').addEventListener('click', async (e) => {
    const a = e.target.closest('a[data-drive]')
    if (!a) return
    e.preventDefault()
    const what = a.dataset.drive
    if (what === 'setup') driveSetup()
    else if (what === 'sync') runPass({ interactive: true })
    else if (what === 'disconnect') {
      if (!confirm('Disconnect Google Drive? Desq stops syncing and forgets its Drive permission. The Desq folder and its files stay in your Drive, and your tasks stay in Desq.')) return
      try {
        await api('POST', '/api/drive/disconnect')
        drive.connected = false
        drive.token = null
        drive.tokenUntil = 0
        state.config.driveConnected = false
        drive.sync = { ...(await api('GET', '/api/drive/sync-state')), disconnected: true }
        await api('PUT', '/api/drive/sync-state', drive.sync)
      } catch (err) {
        drive.error = err.message
      }
      renderDrive()
    }
    else if (what === 'allow-read') {
      try {
        await driveToken(true, true)
        runPass()
      } catch {
        drive.error = 'the read permission was not given; files in Desq/Inbox are not read'
        renderDrive()
      }
    } else if (what === 'conflict') {
      const t = state.tasks.find((x) => x.driveConflict)
      if (t) openTask(t.id)
    } else if (what === 'restart') {
      if (!confirm('Make a new Desq folder in Google Drive and fill it again? The old folder is left as it is.')) return
      const keep = { inboxDone: drive.sync?.inboxDone || {}, oldBackupNoticeShown: drive.sync?.oldBackupNoticeShown }
      await api('PUT', '/api/drive/sync-state', keep)
      drive.sync = keep
      driveSetup()
    } else if (what === 'notice-ok') {
      drive.notices.splice(Number(a.dataset.i), 1)
      renderDrive()
    }
  })
  // keep syncing quietly every 5 minutes: while the Google permission is valid (about an hour), or always when the
  // Worker keeps a lasting one (then it also syncs every 10 minutes with no tab open)
  setInterval(() => {
    if (drive.sync?.folderId && driveCanPass()) runPass()
  }, 5 * 60 * 1000)
  // back to a tab that slept (a closed laptop): the server may have synced meanwhile, so the open task is refreshed
  // before it is typed in, and a pass follows
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return
    const t = state.current
    if (t && !unsavedTask(t.id)) {
      const fresh = await api('GET', `/api/tasks/${t.id}`).catch(() => null)
      if (fresh && fresh.updatedAt !== t.updatedAt && state.current === t && !unsavedTask(t.id)) {
        const fields = {}
        for (const k of ['title', 'subject', 'source', 'maxPoints', 'guidelines', 'promptHtml', 'promptHtmlFi', 'answerHtml', 'answerText', 'parts']) {
          if (JSON.stringify(fresh[k] ?? null) !== JSON.stringify(t[k] ?? null)) fields[k] = fresh[k] ?? (k === 'parts' ? [] : '')
        }
        if (Object.keys(fields).length) applyToEditor(fields)
        t.updatedAt = fresh.updatedAt
      }
    }
    const last = drive.sync?.lastSync ? Date.parse(drive.sync.lastSync) : 0
    if (drive.sync?.folderId && driveCanPass() && Date.now() - last > 2 * 60 * 1000) runPass()
  })
  // the tab closes: the server's next scheduled pass need not wait for this tab's 7 quiet minutes
  window.addEventListener('pagehide', () => {
    if (!drive.connected || !drive.sync?.folderId) return
    const headers = auth.token() ? { Authorization: 'Bearer ' + auth.token() } : {}
    fetch(BASE + '/api/drive/tab-closed', { method: 'POST', keepalive: true, headers }).catch(() => {})
  })
}

// ---------------------------------------------------------------- Open from Drive (signed in, cloud version)
// Browses the user's own Drive (read-only) and turns a study file into separate tasks:
// the browser reads the file, the Worker asks Claude to split it, and the tasks link back to the file.
const DRIVE_READ = 'https://www.googleapis.com/auth/drive.readonly'
const READABLE = {
  'application/pdf': 'pdf',
  'application/vnd.google-apps.document': 'gdoc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/gif': 'image',
  'image/webp': 'image',
}
const FOLDER = 'application/vnd.google-apps.folder'
const isTextFile = (f) => /^text\//.test(f.mimeType) || /\.(txt|md|tex|csv)$/i.test(f.name)
const fileKind = (f) => (f.mimeType === FOLDER ? 'folder' : READABLE[f.mimeType] || (isTextFile(f) ? 'text' : null))
// pick: choosing where the Desq sync folder goes (folders only, its own path, starts at My Drive)
const browser = { path: [], pickPath: [], busy: false, pick: false }
const browserPath = () => (browser.pick ? browser.pickPath : browser.path)
const BROWSER_TEXT = {
  open: ['Open from Google Drive', 'Pick a file (PDF, Google Doc, Word, text, LaTeX or image). Its tasks become separate Desq tasks that link back to the file; answers in the file become the marking guidelines.'],
  pick: ['Where should the Desq folder go?', 'Desq makes a folder “Desq” here, with one Markdown file per task that you can edit in Drive. You can move the folder anywhere later.'],
}

async function openDriveBrowser({ pick = false } = {}) {
  browser.pick = pick
  const [title, help] = BROWSER_TEXT[pick ? 'pick' : 'open']
  $('#drive-browser-title').textContent = title
  $('#drive-browser').setAttribute('aria-label', title)
  $('#drive-browser-help').textContent = help
  $('#drive-pick').classList.toggle('hidden', !pick)
  $('#drive-newset-wrap').classList.toggle('hidden', pick)
  $('#drive-browser').classList.remove('hidden')
  setBrowserStatus('Connecting to Google Drive…')
  try {
    await driveToken(true, true)
  } catch (e) {
    setBrowserStatus(`Google Drive: ${e.message}. ${/access_denied/.test(e.message) ? 'The read permission was not given.' : ''}`)
    return
  }
  if (pick) browser.pickPath = [{ id: 'root', name: 'My Drive' }]
  else if (!browser.path.length) browser.path = await startFolder()
  await renderBrowser()
}

function closeDriveBrowser() {
  $('#drive-browser').classList.add('hidden')
}

function setBrowserStatus(msg) {
  $('#drive-status').innerHTML = msg || ''
}

// last folder used, else study/stem/mathematics if it exists, else My Drive
async function startFolder() {
  try {
    const saved = JSON.parse(localStorage.getItem('desq-drive-path') || 'null')
    if (Array.isArray(saved) && saved.length) return saved
  } catch {}
  const path = [{ id: 'root', name: 'My Drive' }]
  for (const name of ['study', 'stem', 'mathematics']) {
    const r = await gd('GET', `${DRIVE_API}/files?q=${encodeURIComponent(`name='${q(name)}' and '${path.at(-1).id}' in parents and mimeType='${FOLDER}' and trashed=false`)}&fields=files(id,name)&pageSize=5`).catch(() => null)
    if (!r?.files?.length) break
    path.push({ id: r.files[0].id, name: r.files[0].name })
  }
  return path
}

async function renderBrowser() {
  const path = browserPath()
  const here = path.at(-1)
  if (!browser.pick) {
    try {
      localStorage.setItem('desq-drive-path', JSON.stringify(browser.path))
    } catch {}
  }
  $('#drive-crumbs').innerHTML = path
    .map((p, i) => (i === path.length - 1 ? `<span>${esc(p.name)}</span>` : `<a href="#" data-crumb="${i}">${esc(p.name)}</a>`))
    .join(' › ')
  $('#drive-list').innerHTML = '<li class="muted">Loading…</li>'
  setBrowserStatus('')
  let files = []
  try {
    let pageToken = ''
    do {
      const r = await gd('GET', `${DRIVE_API}/files?q=${encodeURIComponent(`'${here.id}' in parents and trashed=false${browser.pick ? ` and mimeType='${FOLDER}'` : ''}`)}&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)&orderBy=folder,name&pageSize=200${pageToken ? '&pageToken=' + pageToken : ''}`)
      files.push(...r.files)
      pageToken = r.nextPageToken || ''
    } while (pageToken && files.length < 1000)
  } catch (e) {
    $('#drive-list').innerHTML = ''
    setBrowserStatus(`Could not list the folder: ${esc(e.message)}`)
    return
  }
  const imported = {}
  for (const t of state.tasks) if (t.driveFileId) imported[t.driveFileId] = (imported[t.driveFileId] || 0) + 1
  $('#drive-list').innerHTML =
    files
      .map((f) => {
        const kind = fileKind(f)
        if (kind === 'folder') return `<li class="d-folder" data-folder="${esc(f.id)}" data-name="${esc(f.name)}"><span class="d-icon">▸</span>${esc(f.name)}</li>`
        const n = imported[f.id]
        return `<li class="d-file ${kind ? '' : 'd-off'}" data-file="${esc(f.id)}">
          <span class="d-icon">${{ pdf: 'PDF', image: 'IMG', gdoc: 'DOC', docx: 'DOC', text: 'TXT' }[kind] || ''}</span>
          <span class="d-name">${esc(f.name)}</span>
          ${n ? `<span class="d-done">${n} ${n === 1 ? 'task' : 'tasks'} in Desq</span>` : ''}
          ${kind ? `<button class="btn small" data-import="${esc(f.id)}">${n ? 'Check for new tasks' : 'Make tasks'}</button>` : '<span class="muted small">not readable</span>'}
        </li>`
      })
      .join('') || `<li class="muted">${browser.pick ? 'No folders in here.' : 'This folder is empty.'}</li>`
  browser.files = Object.fromEntries(files.map((f) => [f.id, f]))
}

const toBase64 = (buf) => {
  const u8 = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000))
  return btoa(s)
}

// the text of word/document.xml inside a .docx (a zip file), without any library
async function docxText(buf) {
  const dv = new DataView(buf)
  const u8 = new Uint8Array(buf)
  let eocd = -1
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('not a .docx file')
  let p = dv.getUint32(eocd + 16, true)
  const n = dv.getUint16(eocd + 10, true)
  for (let k = 0; k < n; k++) {
    const method = dv.getUint16(p + 10, true)
    const csize = dv.getUint32(p + 20, true)
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    const local = dv.getUint32(p + 42, true)
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen))
    if (name === 'word/document.xml') {
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true)
      const data = u8.subarray(start, start + csize)
      const xml = method === 0
        ? new TextDecoder().decode(data)
        : await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text()
      return xml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<w:tab\/>/g, '\t')
        .replace(/<w:br\/>/g, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    }
    p += 46 + nameLen + extraLen + commentLen
  }
  throw new Error('no text found in the .docx')
}

async function importDriveFile(id) {
  const f = browser.files?.[id]
  if (!f || browser.busy) return
  const kind = fileKind(f)
  if (Number(f.size) > 30 * 1024 * 1024) return setBrowserStatus('This file is too large (over 30 MB).')
  browser.busy = true
  document.querySelectorAll('#drive-list button').forEach((b) => (b.disabled = true))
  setBrowserStatus(`Reading “${esc(f.name)}”…`)
  try {
    await driveToken(false, true)
    const body = { file: { id: f.id, name: f.name, mimeType: f.mimeType, link: f.webViewLink }, newSet: $('#drive-newset').checked }
    if (kind === 'gdoc') {
      const res = await fetch(`${DRIVE_API}/files/${f.id}/export?mimeType=text/plain`, { headers: { Authorization: `Bearer ${drive.token}` } })
      if (!res.ok) throw new Error(`Drive ${res.status}`)
      body.text = await res.text()
    } else {
      const res = await fetch(`${DRIVE_API}/files/${f.id}?alt=media`, { headers: { Authorization: `Bearer ${drive.token}` } })
      if (!res.ok) throw new Error(`Drive ${res.status}`)
      const buf = await res.arrayBuffer()
      if (kind === 'pdf') body.pdf = toBase64(buf)
      else if (kind === 'image') body.image = { mediaType: f.mimeType, data: toBase64(buf) }
      else if (kind === 'docx') body.text = await docxText(buf)
      else body.text = new TextDecoder().decode(buf)
    }
    setBrowserStatus(`Finding the tasks in “${esc(f.name)}”… (this can take a minute)`)
    const r = await api('POST', '/api/drive-import', body)
    await loadTasks()
    driveChanged()
    if (!r.found) setBrowserStatus(`No tasks found in “${esc(f.name)}”.`)
    else if (!r.created.length) setBrowserStatus(`All ${r.found} tasks of “${esc(f.name)}” are already in Desq.`)
    const made = () =>
      `Made ${r.created.length} ${r.created.length === 1 ? 'task' : 'tasks'} from “${esc(f.name)}”${r.set ? ` in the new set “${esc(r.set.title)}”` : ''}${r.skipped ? ` (${r.skipped} already in Desq)` : ''}. ` +
      (r.set ? `<a href="#" data-open-set="${esc(r.set.id)}">Open the set</a>` : `<a href="#" data-open="${esc(r.created[0].id)}">Open the first one</a>`)
    if (r.created.length) setBrowserStatus(made())
    await renderBrowser().then(() => {
      // keep the result message visible after the list is redrawn
      if (r.created.length) setBrowserStatus(made())
      else if (r.found) setBrowserStatus(`All ${r.found} tasks of “${esc(f.name)}” are already in Desq.`)
      else setBrowserStatus(`No tasks found in “${esc(f.name)}”.`)
    })
  } catch (e) {
    setBrowserStatus(`Could not make tasks from “${esc(f.name)}”: ${esc(e.message)}`)
    document.querySelectorAll('#drive-list button').forEach((b) => (b.disabled = false))
  } finally {
    browser.busy = false
  }
}

function bindDriveBrowser() {
  $('#drive-open').classList.remove('hidden')
  $('#drive-open').onclick = () => openDriveBrowser()
  $('#drive-close').onclick = closeDriveBrowser
  $('#drive-pick-here').onclick = () => {
    const here = browser.pickPath.at(-1)
    closeDriveBrowser()
    createSyncFolder(here.id === 'root' ? null : here.id, here.name)
  }
  $('#drive-browser').addEventListener('click', async (e) => {
    if (e.target.id === 'drive-browser') return closeDriveBrowser()
    const crumb = e.target.closest('[data-crumb]')
    const folder = e.target.closest('[data-folder]')
    const imp = e.target.closest('[data-import]')
    const open = e.target.closest('[data-open]')
    if (crumb) {
      e.preventDefault()
      const path = browserPath().slice(0, Number(crumb.dataset.crumb) + 1)
      if (browser.pick) browser.pickPath = path
      else browser.path = path
      renderBrowser()
    } else if (imp) {
      importDriveFile(imp.dataset.import)
    } else if (folder) {
      browserPath().push({ id: folder.dataset.folder, name: folder.dataset.name })
      renderBrowser()
    } else if (open) {
      e.preventDefault()
      closeDriveBrowser()
      openTask(open.dataset.open)
    } else if (e.target.closest('[data-open-set]')) {
      e.preventDefault()
      closeDriveBrowser()
      openSetView(e.target.closest('[data-open-set]').dataset.openSet)
    }
  })
}

init()
