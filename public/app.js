// Desq front end. Vanilla JS around the official YTL rich-text-editor bundle.
import * as Sets from './sets.js'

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
  if (!res.ok) throw new Error(data.error || res.statusText)
  return data
}

// ---------------------------------------------------------------- Google sign-in (cloud version)
// "Sign in with Google" (Google Identity Services). The ID token goes to the Worker as
// "Authorization: Bearer"; a copy in the desq_gid cookie lets <img> requests (pasted images,
// formulas) carry it too. Google ID tokens last an hour, so a fresh one is fetched quietly
// (auto_select / One Tap) a few minutes before that.
const TOKEN_KEY = 'desq-gid'
const auth = {
  refreshTimer: null,
  waiting: [],
  initialized: false,
  token() {
    try {
      const t = localStorage.getItem(TOKEN_KEY)
      return t && auth.expiry(t) > Date.now() + 30_000 ? t : null
    } catch {
      return null
    }
  },
  expiry(t) {
    try {
      return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000
    } catch {
      return 0
    }
  },
  email(t) {
    try {
      return String(JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email || '').toLowerCase()
    } catch {
      return ''
    }
  },
  store(t) {
    try {
      if (t) {
        localStorage.setItem(TOKEN_KEY, t)
        localStorage.setItem('desq-was-signed-in', '1')
      } else localStorage.removeItem(TOKEN_KEY)
    } catch {}
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = t
      ? `desq_gid=${t}; Path=/; Max-Age=${Math.max(60, Math.floor((auth.expiry(t) - Date.now()) / 1000))}; SameSite=Lax${secure}`
      : `desq_gid=; Path=/; Max-Age=0; SameSite=Lax${secure}`
    clearTimeout(auth.refreshTimer)
    if (t) auth.refreshTimer = setTimeout(() => auth.refresh(), Math.max(60_000, auth.expiry(t) - Date.now() - 5 * 60_000))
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
  onCredential(t) {
    const before = state.config?.user
    auth.store(t)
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
  signOut() {
    auth.store(null)
    try {
      localStorage.removeItem('desq-was-signed-in')
    } catch {}
    try {
      google.accounts.id.disableAutoSelect()
    } catch {}
    if (state.config?.logoutUrl) location.href = BASE + state.config.logoutUrl
    else location.reload()
  },
}

// signed out on the cloud version: the notebook works in this browser; the box offers the Google sign-in
async function showSignIn(message) {
  const box = $('#signin-box')
  box.classList.remove('hidden')
  if (message) $('#signin-text').textContent = message
  if (!state.config?.googleClientId) return
  try {
    await auth.init()
    google.accounts.id.renderButton($('#signin-button'), { theme: 'outline', size: 'medium', text: 'signin_with', shape: 'pill', locale: 'en' })
  } catch (e) {
    $('#signin-button').textContent = 'Could not load Google sign-in: ' + e.message
  }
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
  listSets: () => api('GET', '/api/sets'),
  createSet: (body) => api('POST', '/api/sets', body),
  updateSet: (id, body) => api('PUT', `/api/sets/${id}`, body),
  removeSet: (id) => api('DELETE', `/api/sets/${id}`),
  setTasks: (id, ops) => api('POST', `/api/sets/${id}/tasks`, ops),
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
      const r = indexedDB.open('desq', 2)
      r.onupgradeneeded = () => {
        for (const n of ['tasks', 'trash', 'moved', 'sets', 'setTrash', 'movedSets']) {
          if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath: 'id' })
        }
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
    ...Sets.taskStatus(t),
  }
}

const EDITABLE = ['title', 'subject', 'source', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'guidelines', 'answerHtml', 'answerText', 'parts']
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
  async update(id, body) {
    const t = await browserStore.get(id)
    Sets.applyTaskEdit(t, body, EDITABLE)
    t.updatedAt = new Date().toISOString()
    await idb.put('tasks', t)
    const refused = 'gradingMode' in body ? Sets.modeChange(t, body.gradingMode) : null
    return { ok: true, updatedAt: t.updatedAt, gradingMode: t.gradingMode || 'drill', ...(refused && !refused.ok ? { refused: refused.error } : {}) }
  },
  async remove(id) {
    const t = await browserStore.get(id)
    await idb.put('trash', t)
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
    await idb.put('setTrash', set)
    await idb.del('sets', id)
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
    const out = await api('POST', '/api/public/check', { items })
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
    const { title, subject, source, maxPoints, guidelines } = t0
    const parts = Sets.gradeParts(t0, extra.parts)
    // a scored task's step checks wait for the official grading: the grader still gets one, made here
    const checkHere = Sets.checksLocked(t0, set)
    if (checkHere) {
      const run = async (list) => (list.some((i) => i.kind === 'math') ? { at: new Date().toISOString(), items: list, results: (await api('POST', '/api/public/check', { items: list })).results || [] } : null)
      if (parts) for (const p of parts) p.lastCheck = (await run(p.items)) || p.lastCheck
      else t0.lastCheck = (await run(items)) || t0.lastCheck
    }
    const r = await api('POST', '/api/public/grade', {
      task: { title, subject, source, maxPoints, guidelines, lastCheck: t0.lastCheck, parts: parts?.map((p) => ({ label: p.label, maxPoints: p.maxPoints, lastCheck: p.lastCheck })) },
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
      $('#model-line').textContent = `Grading with ${state.config.model} · ${r.freeLeft} free ${r.freeLeft === 1 ? 'grading' : 'gradings'} left today`
    }
    return entry
  },
  translate: () => Promise.reject(new Error('Translation is only available to the notebook owner.')),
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
      await api('POST', '/api/import', { tasks: local, sets: localSets })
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

function setSpace(space, { keepFilter = false } = {}) {
  if (!SPACES[space]) space = 'math'
  state.space = space
  if (!keepFilter) state.filter = 'All'
  document.body.dataset.space = space
  $('#logo').textContent = SPACES[space].logo
  document.querySelectorAll('#spaces button').forEach((b) => {
    b.classList.toggle('active', b.dataset.space === space)
    b.setAttribute('aria-selected', b.dataset.space === space)
  })
  try {
    localStorage.setItem('desq-space', space)
  } catch {}
}

function initialSpace() {
  try {
    return localStorage.getItem('desq-space') || 'math'
  } catch {
    return 'math'
  }
}

async function loadTasks() {
  state.tasks = await store.list()
  renderList()
  if (drive.sync) renderDrive() // the conflict count comes from the task list
}

function renderList() {
  const inSpace = state.tasks.filter((t) => spaceOf(t.subject) === state.space)
  const present = new Set(inSpace.map((t) => t.subject))
  // subject chips only when the space actually holds more than one subject
  $('#subject-filter').innerHTML =
    present.size > 1
      ? SUBJECTS.filter((s) => s === 'All' || present.has(s))
          .map((s) => `<span class="chip ${s === state.filter ? 'active' : ''}" data-s="${esc(s)}">${esc(s)}</span>`)
          .join('')
      : ''
  const q = state.query.toLowerCase()
  const list = inSpace.filter(
    (t) =>
      (state.filter === 'All' || t.subject === state.filter) &&
      (!q || `${t.title} ${t.source}`.toLowerCase().includes(q)),
  )
  $('#task-list').innerHTML = list
    .map((t) => {
      const sc = t.lastScore != null ? `${t.lastScore}/${t.maxPoints}` : t.stepErrors ? `${t.stepErrors} ✗` : '–'
      const cls = t.lastScore != null ? scoreClass(t.lastScore, t.maxPoints) : ''
      return `<li data-id="${t.id}" class="${state.current?.id === t.id ? 'active' : ''}">
        <span class="t-title">${esc(t.title)}</span>
        <span class="t-score ${cls}">${sc}</span>
        <span class="t-meta">${esc(t.source || t.subject)} · ${fmtDate(t.updatedAt)}</span>
      </li>`
    })
    .join('') || '<li class="muted" style="cursor:default">No tasks yet</li>'

  const graded = inSpace.filter((t) => t.lastScore != null)
  const n = inSpace.length
  if (graded.length) {
    const pct = Math.round((100 * graded.reduce((a, t) => a + t.lastScore / (t.maxPoints || 12), 0)) / graded.length)
    $('#stats').textContent = `${n} ${n === 1 ? 'task' : 'tasks'} · ${graded.length} graded · average ${pct}%`
  } else {
    $('#stats').textContent = `${n} ${n === 1 ? 'task' : 'tasks'}`
  }
}

// ---------------------------------------------------------------- editors
function mountEditor(hostId, initialValue, onChange) {
  const host = document.getElementById(hostId)
  host.innerHTML = ''
  const container = document.createElement('div')
  host.appendChild(container)
  return window.makeRichText({
    container,
    initialValue: initialValue || '',
    baseUrl: BASE,
    language: 'FI',
    allowedFileTypes: ['image/png', 'image/jpeg', 'image/gif'],
    // keep formulas and our own pasted images, also under a path prefix such as /desq
    invalidImageSelector: 'img:not(img[src^="data"], img[src*="/math.svg?latex="], img[src*="/images/"])',
    onValueChange: onChange,
    getPasteSource: (file) => store.pasteImage(file),
  })
}

// ---------------------------------------------------------------- task view
async function openTask(id) {
  await flushSave()
  const t = await store.get(id)
  state.current = t
  renderConflict()
  state.promptHtml = t.promptHtml || ''
  state.promptHtmlFi = t.promptHtmlFi || ''
  state.answerHtml = t.answerHtml || ''
  state.answerText = t.answerText || ''
  $('#empty').classList.add('hidden')
  $('#editor-view').classList.remove('hidden')
  $('#results').classList.remove('hidden')
  $('#title').value = t.title || ''
  $('#subject').value = t.subject || 'Mathematics (long)'
  if (spaceOf(t.subject) !== state.space) setSpace(spaceOf(t.subject))
  $('#source').value = t.source || ''
  const link = /^https:\/\/(docs|drive)\.google\.com\//.test(t.origin?.link || '') ? t.origin.link : null
  $('#origin-link').classList.toggle('hidden', !link)
  if (link) $('#origin-link').href = link
  $('#max-points').value = t.maxPoints ?? 12
  $('#guidelines').value = t.guidelines || ''
  // the guidelines show the answer: collapsed until a click or a grading, so the task can be solved first
  $('#guidelines-block').open = false
  $('#guidelines-block summary .hint').textContent = (t.guidelines || '').trim()
    ? 'Hidden so you can solve the task first. Opens after a grading, or click to show.'
    : 'Optional: paste the marking guidelines (hyvän vastauksen piirteet) for this task'
  state.saved = { en: state.promptHtml, fi: state.promptHtmlFi }
  state.pendingFrom = null
  mountPrompt('en')
  mountPrompt('fi')
  renderLang()
  scheduleTranslate(0)
  mountEditor('answer-host', t.answerHtml, (a) => {
    state.answerHtml = a.answerHtml
    state.answerText = a.answerText
    scheduleSave()
  })
  renderSteps(t.lastCheck)
  const last = (t.gradings || []).at(-1)
  renderGrade(last)
  renderHistory()
  setTab(last ? 'grade' : 'steps')
  $('#save-state').textContent = `Saved ${fmtDate(t.updatedAt)}`
  location.hash = id
  renderList()
  // on a phone the task gets the screen; "Tasks" brings the list back
  if (isPhone()) setSidebar(false)
}

// ---------------------------------------------------------------- phone: the sidebar folds up to its top row
const isPhone = () => window.matchMedia('(max-width: 760px)').matches
function setSidebar(open) {
  document.body.classList.toggle('sidebar-collapsed', !open)
  const b = $('#sidebar-toggle')
  b.setAttribute('aria-expanded', String(open))
  b.textContent = open ? 'Hide tasks' : `Tasks (${state.tasks.filter((t) => spaceOf(t.subject) === state.space).length})`
}

function scheduleSave() {
  state.dirty = true
  $('#save-state').textContent = 'Editing…'
  clearTimeout(state.saveTimer)
  state.saveTimer = setTimeout(flushSave, 700)
}

async function flushSave() {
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
  Object.assign(state.current, body)
  try {
    const r = await store.update(state.current.id, body)
    $('#save-state').textContent = `Saved ${fmtDate(r.updatedAt)}`
    const enChanged = body.promptHtml !== state.saved.en
    const fiChanged = body.promptHtmlFi !== state.saved.fi
    state.saved = { en: body.promptHtml, fi: body.promptHtmlFi }
    if (enChanged || fiChanged) {
      state.pendingFrom = enChanged && fiChanged ? state.editedSide : enChanged ? 'en' : 'fi'
      scheduleTranslate()
    }
    const row = state.tasks.find((t) => t.id === state.current.id)
    if (row) Object.assign(row, { title: body.title, subject: body.subject, source: body.source, maxPoints: body.maxPoints, updatedAt: r.updatedAt })
    renderList()
    driveChanged()
  } catch (e) {
    state.dirty = true
    $('#save-state').textContent = 'Save failed: ' + e.message
  }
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
    mountEditor('prompt-fi-host', safeHtml(state.promptHtmlFi), (a) => {
      if (a.answerHtml === state.promptHtmlFi) return
      state.promptHtmlFi = a.answerHtml
      state.editedSide = 'fi'
      scheduleSave()
    })
  } else {
    mountEditor('prompt-host', safeHtml(state.promptHtml), (a) => {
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
  if (state.dirty) return scheduleTranslate(1500) // wait until the latest edit is saved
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
function safeHtml(html) {
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html')
  doc.querySelectorAll('script, style, iframe, object, embed, link, meta, form, input, button, textarea, select').forEach((n) => n.remove())
  for (const el of doc.body.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const v = a.value.trim().toLowerCase()
      if (a.name.startsWith('on') || ((a.name === 'src' || a.name === 'href') && /^(javascript|vbscript|data:text)/.test(v))) {
        el.removeAttribute(a.name)
      }
    }
  }
  return doc.body.firstChild.innerHTML
}

function renderLang() {
  const fi = state.lang === 'fi'
  document.querySelectorAll('#lang-toggle button').forEach((b) => {
    b.classList.toggle('active', b.dataset.lang === state.lang)
    b.setAttribute('aria-pressed', b.dataset.lang === state.lang)
  })
  $('#prompt-host').classList.toggle('hidden', fi)
  $('#prompt-fi-host').classList.toggle('hidden', !fi)
  const t = state.current
  const auto = state.config?.canTranslate
  $('#prompt-hint').textContent =
    state.translating === t?.id ? (state.translatingTo === 'fi' ? 'Making the Finnish version…' : 'Making the English version…')
    : t?.translateError ? 'Translation failed: ' + t.translateError
    : auto ? (fi ? 'Finnish statement. Edit it and the English one follows. Formulas: Ctrl+E' : 'English statement. Edit it and the Finnish one follows. Formulas: Ctrl+E')
    : fi ? 'Finnish statement (optional). Formulas: Ctrl+E'
    : 'Paste or write the task statement. Formulas: Ctrl+E'
}

function setLang(lang) {
  state.lang = lang === 'fi' ? 'fi' : 'en'
  try {
    localStorage.setItem('desq-lang', state.lang)
  } catch {}
  renderLang()
}

// ---------------------------------------------------------------- steps
function renderSteps(check) {
  const host = $('#tab-steps')
  if (!check || !check.results?.length) {
    host.innerHTML = '<p class="muted">Run “Check steps” to verify each formula against the previous one. Write one step per formula; text between formulas such as ⇔ or ⇒ is taken into account.</p>'
    return
  }
  const counts = { ok: 0, warn: 0, error: 0 }
  for (const r of check.results) if (r.status in counts) counts[r.status]++
  const label = { ok: 'OK', warn: 'Check', error: 'Error', info: 'Start', unknown: 'Unverified' }
  host.innerHTML =
    `<div class="step-summary">
      <span class="pill ok">${counts.ok} OK</span>
      <span class="pill warn">${counts.warn} to check</span>
      <span class="pill error">${counts.error} errors</span>
      <span class="muted">${fmtDate(check.at)}</span>
    </div>` +
    check.results
      .map(
        (r) => `<div class="step ${r.status}">
          <div class="formula">${mathImg(r.latex)}</div>
          <div class="msg"><span class="badge">${label[r.status] || r.status}</span>${richText(r.message)}</div>
          ${r.parsed ? `<details class="parsed"><summary>Read as</summary>${mathImg(r.parsed)}</details>` : ''}
        </div>`,
      )
      .join('')
}

async function runCheck({ quiet } = {}) {
  if (!state.current) return
  await flushSave()
  const items = extractItems(state.answerHtml)
  if (!items.some((i) => i.kind === 'math')) {
    if (!quiet) $('#tab-steps').innerHTML = '<p class="muted">No formulas in the answer yet.</p>'
    return null
  }
  const btn = $('#check-btn')
  btn.disabled = true
  btn.textContent = 'Checking…'
  try {
    const check = await store.check(state.current.id, items)
    state.current.lastCheck = check
    driveChanged()
    renderSteps(check)
    if (!quiet) setTab('steps')
    const row = state.tasks.find((t) => t.id === state.current.id)
    if (row) {
      row.stepErrors = check.results.filter((r) => r.status === 'error').length
      renderList()
    }
    return check
  } catch (e) {
    $('#tab-steps').innerHTML = `<div class="error-box">${esc(e.message)}</div>`
  } finally {
    btn.disabled = false
    btn.textContent = 'Check steps'
  }
}

// ---------------------------------------------------------------- grading
function renderGrade(entry) {
  const host = $('#tab-grade')
  if (!entry) {
    host.innerHTML = state.config?.hasApiKey
      ? '<p class="muted">No grading yet. “Grade answer” sends the task, guidelines, your answer and the step check to Claude.</p>'
      : '<p class="muted">Add your API key to the <code>.env</code> file in the app folder (ANTHROPIC_API_KEY=…) and restart the app to enable grading.</p>'
    return
  }
  const g = entry.result
  const fa = g.final_answer || {}
  const faCls = fa.correct === true ? 'yes' : fa.correct === false ? 'no' : ''
  const faLabel = !fa.stated ? 'No clear final answer' : fa.correct === true ? 'Final answer correct' : fa.correct === false ? 'Final answer wrong' : 'Final answer'
  const full = g.points >= g.max_points
  const quality = Number.isFinite(g.quality) ? Math.max(0, Math.min(100, g.quality)) : null
  host.innerHTML = `
    <div class="score"><span class="num">${g.points}</span><span class="den">/ ${g.max_points}</span>
      ${quality != null ? `<span class="quality" title="How close the answer is to a model answer, mathematics and written reasoning together">quality ${quality}%</span>` : ''}</div>
    ${quality != null ? `<div class="qbar"><div style="width:${quality}%"></div></div>` : ''}
    <p class="verdict">${richText(g.verdict)}</p>
    <div class="fa ${faCls}"><strong>${faLabel}.</strong> ${richText(fa.comment)}</div>
    ${improvementsHtml(g, full)}
    <div class="g-section"><h3>Points</h3>
      ${(g.criteria || [])
        .map(
          (c) => `<div class="crit"><span>${richText(c.criterion)}</span><span class="pts">${c.awarded}/${c.possible}</span>
          <span class="c-comment">${richText(c.comment)}</span></div>`,
        )
        .join('')}
    </div>
    ${(g.issues || []).length ? `<div class="g-section"><h3>Issues</h3>
      ${g.issues
        .map(
          (i) => `<div class="issue ${i.severity}"><div class="i-head">${esc(i.severity)} · ${esc(String(i.type).replace('_', ' '))}</div>
          <div>${richText(i.step)}</div><div>${richText(i.explanation)}</div>
          <div class="i-fix"><strong>Fix:</strong> ${richText(i.fix)}</div></div>`,
        )
        .join('')}</div>` : ''}
    ${(g.strengths || []).length ? `<div class="g-section"><h3>Strengths</h3><ul class="plain">${g.strengths.map((s) => `<li>${richText(s)}</li>`).join('')}</ul></div>` : ''}
    ${g.to_full_points && !full ? `<div class="g-section"><h3>For full points</h3><p>${richText(g.to_full_points)}</p></div>` : ''}
    <div class="usage">${esc(entry.model)} · ${fmtDate(entry.at)}${entry.usage ? ` · ${entry.usage.input_tokens} in / ${entry.usage.output_tokens} out tokens` : ''}</div>`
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

function renderHistory() {
  const host = $('#tab-history')
  const gs = state.current?.gradings || []
  if (!gs.length) {
    host.innerHTML = '<p class="muted">No gradings yet. Every grading is kept here with a snapshot of the answer it graded.</p>'
    return
  }
  const max = Number(state.current.maxPoints) || 12
  host.innerHTML =
    `<div class="spark">${gs.map((g) => `<div title="${g.result.points}/${g.result.max_points}" style="height:${(100 * g.result.points) / (g.result.max_points || max)}%"></div>`).join('')}</div>` +
    gs
      .map((g, i) => ({ g, i }))
      .reverse()
      .map(({ g, i }) => `<div class="hist" data-i="${i}"><span>${fmtDate(g.at)}</span><span class="h-pts">${g.result.points}/${g.result.max_points}</span></div>`)
      .join('')
}

async function runGrade() {
  if (!state.current) return
  if (!state.config?.hasApiKey) {
    renderGrade(null)
    setTab('grade')
    return
  }
  const btn = $('#grade-btn')
  btn.disabled = true
  btn.textContent = 'Grading…'
  setTab('grade')
  $('#tab-grade').innerHTML = '<p class="muted">Checking steps and grading the whole answer…</p>'
  try {
    await runCheck({ quiet: true })
    const items = extractItems(state.answerHtml)
    const promptItems = extractItems(state.promptHtml)
    const { after, ...entry } = await store.grade(state.current.id, items, promptItems, { lang: state.lang === 'fi' ? 'fi' : 'en' })
    state.current.gradings = [...(state.current.gradings || []), entry]
    if ((state.current.guidelines || '').trim()) $('#guidelines-block').open = true
    if (after) {
      state.current.officialGrade = after.officialGrade || undefined
      if (after.lastCheck) state.current.lastCheck = after.lastCheck
    }
    driveChanged()
    renderGrade(entry)
    renderHistory()
    const row = state.tasks.find((t) => t.id === state.current.id)
    if (row) {
      row.lastScore = entry.result.points
      renderList()
    }
  } catch (e) {
    $('#tab-grade').innerHTML = `<div class="error-box">${esc(e.message)}</div>`
  } finally {
    btn.disabled = false
    btn.textContent = 'Grade answer'
  }
}

// ---------------------------------------------------------------- tabs, events
function setTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name))
  for (const t of ['steps', 'grade', 'history']) $('#tab-' + t).classList.toggle('hidden', t !== name)
}

async function newTask() {
  await flushSave()
  const subject = state.filter !== 'All' ? state.filter : SPACES[state.space].defaultSubject
  const t = await store.create({ title: 'Untitled task', subject })
  driveChanged()
  await loadTasks()
  await openTask(t.id)
  $('#title').select()
}

function closeTask() {
  state.current = null
  state.dirty = false
  renderConflict()
  if (isPhone()) setSidebar(true)
  $('#editor-view').classList.add('hidden')
  $('#results').classList.add('hidden')
  $('#empty').classList.remove('hidden')
  location.hash = ''
}

function bind() {
  $('#sidebar-toggle').onclick = () => setSidebar(document.body.classList.contains('sidebar-collapsed'))
  $('#new-task').onclick = newTask
  $('#new-task-2').onclick = newTask
  $('#task-list').onclick = (e) => {
    const li = e.target.closest('li[data-id]')
    if (li) openTask(li.dataset.id)
  }
  $('#spaces').onclick = async (e) => {
    const b = e.target.closest('button[data-space]')
    if (!b || b.dataset.space === state.space) return
    await flushSave()
    setSpace(b.dataset.space)
    // leave a task from the other space so each space only shows its own work
    if (state.current && spaceOf(state.current.subject) !== state.space) closeTask()
    renderList()
  }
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
  }
  for (const id of ['title', 'subject', 'source', 'max-points', 'guidelines']) {
    $('#' + id).addEventListener('input', scheduleSave)
  }
  $('#lang-toggle').onclick = (e) => {
    const b = e.target.closest('button[data-lang]')
    if (b) setLang(b.dataset.lang)
  }
  $('#check-btn').onclick = () => runCheck()
  $('#grade-btn').onclick = runGrade
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)))
  $('#tab-history').onclick = (e) => {
    const h = e.target.closest('.hist')
    if (!h) return
    renderGrade(state.current.gradings[Number(h.dataset.i)])
    setTab('grade')
  }
  $('#delete-task').onclick = async () => {
    if (!state.current || !confirm(`Move “${state.current.title}” to the trash folder?`)) return
    await store.remove(state.current.id)
    closeTask()
    loadTasks()
    driveChanged()
  }
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      state.dirty = true
      flushSave()
    }
  })
  window.addEventListener('beforeunload', () => {
    if (state.dirty) navigator.sendBeacon && flushSave()
  })
}

async function init() {
  bind()
  setSpace(initialSpace())
  try {
    state.lang = localStorage.getItem('desq-lang') === 'fi' ? 'fi' : 'en'
  } catch {}
  if (!auth.token()) auth.store(null)
  state.config = await api('GET', '/api/config')
  const cloud = Boolean(state.config.googleClientId)
  state.signedIn = Boolean(state.config.user)
  // cloud version without a sign-in: the notebook lives in this browser
  store = cloud && !state.signedIn ? browserStore : remoteStore
  if (cloud && !state.signedIn) {
    showSignIn()
    let was = false
    try {
      was = localStorage.getItem('desq-was-signed-in') === '1'
    } catch {}
    // signed in here before: Google can sign in again by itself (auto_select)
    if (was) auth.init().then(() => google.accounts.id.prompt()).catch(() => {})
  }
  const t = auth.token()
  if (t && state.signedIn) auth.store(t) // schedules the quiet refresh before the hour is up
  if (cloud && state.signedIn) auth.init().catch(() => {})
  if (state.config.user && state.config.user !== 'public') {
    $('#who').innerHTML =
      `<span title="Your tasks are only visible to you">${esc(state.config.user)}</span>` +
      (state.config.signedInWith === 'google' || state.config.logoutUrl ? ' · <a href="#" id="sign-out">Sign out</a>' : '')
    $('#who').classList.remove('hidden')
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
      ? `Grading with ${state.config.model} · ${state.config.freeGradesPerDay} free gradings a day`
      : `Grading with ${state.config.model}`
  await loadTasks()
  const id = location.hash.slice(1)
  if (id && state.tasks.some((t) => t.id === id)) openTask(id)
}

// ---------------------------------------------------------------- Google Drive sync (cloud version)
// Two-way sync with a "Desq" folder in the user's own Drive (docs/drive-two-way-sync.md): one Markdown file per
// task, edited on either side; new files in Desq/Inbox become tasks. It runs here in the open tab, 20 s after a
// save, every 5 minutes while the Google permission lasts (about an hour) and on "Sync now". The pass itself is in
// drivesync.js. Uses the drive.file scope (Desq sees only what it made) and, for the Inbox, drive.readonly.
const drive = {
  token: null, tokenUntil: 0, canRead: false, client: null,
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
    if (t.guidelines) $('#guidelines-block').open = true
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
    mountEditor('answer-host', t.answerHtml, (a) => {
      state.answerHtml = a.answerHtml
      state.answerText = a.answerText
      scheduleSave()
    })
  }
  if ('promptHtml' in fields || 'promptHtmlFi' in fields) scheduleTranslate(1000)
}

// Desq as the sync pass sees it (drivesync.js)
function desqForSync() {
  return {
    exportAll: () => api('GET', '/api/export'),
    async updateTask(id, fields) {
      const open = state.current?.id === id
      if (open && state.dirty) return { skipped: true } // being typed in: the next pass treats it as a conflict
      if (open) applyToEditor(fields)
      const r = await api('PUT', `/api/tasks/${id}`, fields)
      if (state.current?.id === id) {
        state.current.updatedAt = r.updatedAt
        $('#save-state').textContent = `Updated from Drive ${fmtDate(r.updatedAt)}`
      }
      return r
    },
    async deleteTask(id) {
      if (state.current?.id === id && state.dirty) return { skipped: true }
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
      if (answerHtml) await api('PUT', `/api/tasks/${t.id}`, { answerHtml, answerText })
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
    saveState: (s) => api('PUT', '/api/drive/sync-state', s),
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

async function runPass({ interactive = false } = {}) {
  if (!drive.sync?.folderId) return
  if (drive.syncing) {
    drive.again = true
    return
  }
  if (!interactive && !driveTokenValid()) {
    // the browser opens the Google window only after a click
    drive.needSignIn = true
    renderDrive()
    return
  }
  drive.syncing = true
  renderDrive()
  try {
    await driveToken(interactive) // first, while the click still counts for the Google window
    await flushSave()
    const sync = await loadSync()
    const pass = async () => {
      // the latest state: another tab or device may have synced since
      const saved = await api('GET', '/api/drive/sync-state')
      if (!saved.folderId) return { state: saved, report: null }
      return sync.syncPass({ drive: driveClientNow(sync), desq: desqForSync(), state: saved, canRead: drive.canRead })
    }
    // one pass at a time across this browser's tabs
    const r = navigator.locks ? await navigator.locks.request('desq-drive-sync', pass) : await pass()
    drive.sync = r.state
    drive.report = r.report
    drive.error = null
    if (r.report) await afterPass(r.report)
  } catch (e) {
    if (/sign in to Google Drive again|Drive 401|popup|access_denied/.test(e.message)) {
      drive.needSignIn = true
      if (/Drive 401/.test(e.message)) drive.token = null
    } else drive.error = e.message
  } finally {
    drive.syncing = false
    renderDrive()
    if (drive.again) {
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

function renderDrive(msg) {
  const el = $('#drive')
  el.classList.remove('hidden')
  if (msg || drive.syncing) {
    el.innerHTML = esc(msg || 'Syncing…')
    return
  }
  const s = drive.sync || {}
  const lines = []
  if (!s.folderId) {
    lines.push('<a href="#" data-drive="setup">Sync with Google Drive</a>')
  } else {
    const rootProblem = (s.problems || []).find((p) => p.kind === 'root')
    if (rootProblem) {
      lines.push(`Drive: <a href="${esc(rootProblem.link || folderUrl(s.folderId))}" target="_blank" rel="noopener">${esc(rootProblem.message)}</a> · <a href="#" data-drive="sync">Sync now</a> · <a href="#" data-drive="restart">Start again</a>`)
    } else {
      lines.push(`Drive · ${s.lastSync ? `synced ${esc(timeShort(s.lastSync))}` : 'not synced yet'} · <a href="#" data-drive="sync">Sync now</a> · <a href="${esc(folderUrl(s.folderId))}" target="_blank" rel="noopener">Open folder</a>`)
    }
    const problems = []
    if (drive.needSignIn) problems.push('<a href="#" data-drive="sync">Drive: sign in again</a>')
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
  // keep syncing quietly every 5 minutes while the Google permission is still valid (about an hour)
  setInterval(() => {
    if (drive.sync?.folderId && driveTokenValid()) runPass()
  }, 5 * 60 * 1000)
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
    const body = { file: { id: f.id, name: f.name, mimeType: f.mimeType, link: f.webViewLink } }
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
    else {
      setBrowserStatus(`Made ${r.created.length} ${r.created.length === 1 ? 'task' : 'tasks'} from “${esc(f.name)}”${r.skipped ? ` (${r.skipped} already in Desq)` : ''}. <a href="#" data-open="${esc(r.created[0].id)}">Open the first one</a>`)
    }
    await renderBrowser().then(() => {
      // keep the result message visible after the list is redrawn
      if (r.created.length) setBrowserStatus(`Made ${r.created.length} ${r.created.length === 1 ? 'task' : 'tasks'} from “${esc(f.name)}”${r.skipped ? ` (${r.skipped} already in Desq)` : ''}. <a href="#" data-open="${esc(r.created[0].id)}">Open the first one</a>`)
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
    }
  })
}

init()
