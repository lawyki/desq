// Desq front end. Vanilla JS around the official YTL rich-text-editor bundle.
const $ = (sel) => document.querySelector(sel)

const state = {
  tasks: [],
  current: null,
  filter: 'All',
  query: '',
  dirty: false,
  saveTimer: null,
  promptHtml: '',
  answerHtml: '',
  answerText: '',
  config: null,
  space: 'math',
}

// ---------------------------------------------------------------- api
// '' at http://localhost:5180/, '/desq' at https://example.com/desq/
const BASE = new URL('.', location.href).pathname.replace(/\/$/, '')

async function api(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || res.statusText)
  return data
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
  state.tasks = await api('GET', '/api/tasks')
  renderList()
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
    getPasteSource: async (file) => {
      const res = await fetch(BASE + '/api/images', { method: 'POST', headers: { 'Content-Type': file.type }, body: file })
      return BASE + (await res.json()).src
    },
  })
}

// ---------------------------------------------------------------- task view
async function openTask(id) {
  await flushSave()
  const t = await api('GET', `/api/tasks/${id}`)
  state.current = t
  state.promptHtml = t.promptHtml || ''
  state.answerHtml = t.answerHtml || ''
  state.answerText = t.answerText || ''
  $('#empty').classList.add('hidden')
  $('#editor-view').classList.remove('hidden')
  $('#results').classList.remove('hidden')
  $('#title').value = t.title || ''
  $('#subject').value = t.subject || 'Mathematics (long)'
  if (spaceOf(t.subject) !== state.space) setSpace(spaceOf(t.subject))
  $('#source').value = t.source || ''
  $('#max-points').value = t.maxPoints ?? 12
  $('#guidelines').value = t.guidelines || ''
  $('#guidelines-block').open = Boolean(t.guidelines)
  mountEditor('prompt-host', t.promptHtml, (a) => {
    state.promptHtml = a.answerHtml
    scheduleSave()
  })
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
    answerHtml: state.answerHtml,
    answerText: state.answerText,
  }
  Object.assign(state.current, body)
  try {
    const r = await api('PUT', `/api/tasks/${state.current.id}`, body)
    $('#save-state').textContent = `Saved ${fmtDate(r.updatedAt)}`
    const row = state.tasks.find((t) => t.id === state.current.id)
    if (row) Object.assign(row, { title: body.title, subject: body.subject, source: body.source, maxPoints: body.maxPoints, updatedAt: r.updatedAt })
    renderList()
  } catch (e) {
    state.dirty = true
    $('#save-state').textContent = 'Save failed: ' + e.message
  }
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
    const check = await api('POST', `/api/tasks/${state.current.id}/check`, { items })
    state.current.lastCheck = check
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
  host.innerHTML = `
    <div class="score"><span class="num">${g.points}</span><span class="den">/ ${g.max_points}</span></div>
    <p class="verdict">${richText(g.verdict)}</p>
    <div class="fa ${faCls}"><strong>${faLabel}.</strong> ${richText(fa.comment)}</div>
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
    ${g.to_full_points ? `<div class="g-section"><h3>For full points</h3><p>${richText(g.to_full_points)}</p></div>` : ''}
    <div class="usage">${esc(entry.model)} · ${fmtDate(entry.at)}${entry.usage ? ` · ${entry.usage.input_tokens} in / ${entry.usage.output_tokens} out tokens` : ''}</div>`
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
    const entry = await api('POST', `/api/tasks/${state.current.id}/grade`, { items, promptItems })
    state.current.gradings = [...(state.current.gradings || []), entry]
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
  const t = await api('POST', '/api/tasks', { title: 'Untitled task', subject })
  await loadTasks()
  await openTask(t.id)
  $('#title').select()
}

function closeTask() {
  state.current = null
  state.dirty = false
  $('#editor-view').classList.add('hidden')
  $('#results').classList.add('hidden')
  $('#empty').classList.remove('hidden')
  location.hash = ''
}

function bind() {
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
    await api('DELETE', `/api/tasks/${state.current.id}`)
    closeTask()
    loadTasks()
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
  state.config = await api('GET', '/api/config')
  if (state.config.user && state.config.user !== 'public') {
    $('#who').innerHTML =
      `<span title="Your tasks are only visible to you">${esc(state.config.user)}</span>` +
      (state.config.logoutUrl ? ` · <a href="${esc(state.config.logoutUrl)}">Sign out</a>` : '')
    $('#who').classList.remove('hidden')
  }
  if (state.config.googleClientId) driveInit()
  $('#model-line').textContent = state.config.hasApiKey
    ? `Grading with ${state.config.model}`
    : 'Grading off: no API key in .env'
  await loadTasks()
  const id = location.hash.slice(1)
  if (id && state.tasks.some((t) => t.id === id)) openTask(id)
}

// ---------------------------------------------------------------- Google Drive backup (cloud version)
// Copies every task (one .json file each) and pasted image into a "Desq backup" folder in the
// user's own Drive. Uses the drive.file scope: Desq can only see the files it made itself.
// The folder can be moved anywhere in Drive afterwards; the backup keeps finding it.
const drive = { token: null, tokenUntil: 0, settings: {}, syncing: false, client: null }
const DRIVE_API = 'https://www.googleapis.com/drive/v3'
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3'

function loadGsi() {
  if (window.google?.accounts?.oauth2) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const sc = document.createElement('script')
    sc.src = 'https://accounts.google.com/gsi/client'
    sc.onload = resolve
    sc.onerror = () => reject(new Error('Could not load Google sign-in'))
    document.head.appendChild(sc)
  })
}

async function driveToken(interactive) {
  if (drive.token && Date.now() < drive.tokenUntil) return drive.token
  await loadGsi()
  return new Promise((resolve, reject) => {
    drive.client = google.accounts.oauth2.initTokenClient({
      client_id: state.config.googleClientId,
      scope: 'https://www.googleapis.com/auth/drive.file',
      hint: state.config.user || undefined,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error))
        drive.token = r.access_token
        drive.tokenUntil = Date.now() + (Number(r.expires_in || 3600) - 60) * 1000
        resolve(drive.token)
      },
      error_callback: (e) => reject(new Error(e.type || 'popup closed')),
    })
    drive.client.requestAccessToken({ prompt: interactive ? 'consent' : '' })
  })
}

async function gd(method, url, body, headers = {}) {
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${drive.token}`, ...headers }, body })
  if (!res.ok) throw new Error(`Drive ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return res.status === 204 ? null : res.json()
}

const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

async function gdFind(name, parent, folder = false) {
  const query = [`name='${q(name)}'`, 'trashed=false', parent ? `'${parent}' in parents` : null,
    folder ? "mimeType='application/vnd.google-apps.folder'" : null].filter(Boolean).join(' and ')
  const r = await gd('GET', `${DRIVE_API}/files?q=${encodeURIComponent(query)}&fields=files(id,name,size,modifiedTime)&pageSize=10`)
  return r.files[0] || null
}

async function gdFolder(name, parent) {
  const found = await gdFind(name, parent, true)
  if (found) return found.id
  const meta = { name, mimeType: 'application/vnd.google-apps.folder', ...(parent ? { parents: [parent] } : {}) }
  return (await gd('POST', `${DRIVE_API}/files?fields=id`, JSON.stringify(meta), { 'Content-Type': 'application/json' })).id
}

async function gdPut(name, parent, blob, type, existing) {
  if (existing) {
    return gd('PATCH', `${DRIVE_UPLOAD}/files/${existing.id}?uploadType=media&fields=id`, blob, { 'Content-Type': type })
  }
  const form = new FormData()
  form.append('metadata', new Blob([JSON.stringify({ name, parents: [parent] })], { type: 'application/json' }))
  form.append('file', new Blob([blob], { type }))
  return gd('POST', `${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id`, form)
}

async function driveSync(interactive = false) {
  if (drive.syncing) return
  drive.syncing = true
  renderDrive('Syncing…')
  try {
    await driveToken(interactive)
    let folderId = drive.settings.folderId
    if (folderId) {
      // still there (not deleted or trashed)?
      const ok = await gd('GET', `${DRIVE_API}/files/${folderId}?fields=id,trashed`).catch(() => null)
      if (!ok || ok.trashed) folderId = null
    }
    if (!folderId) folderId = await gdFolder('Desq backup', null)
    const imagesId = await gdFolder('images', folderId)
    const dump = await api('GET', '/api/export')
    let changed = 0
    for (const t of dump.tasks) {
      const name = `${t.id}.json`
      const text = JSON.stringify(t, null, 2)
      const existing = await gdFind(name, folderId)
      if (existing && Number(existing.size) === new Blob([text]).size) continue
      await gdPut(name, folderId, text, 'application/json', existing)
      changed++
    }
    for (const img of dump.images) {
      if (await gdFind(img.name, imagesId)) continue
      const blob = await (await fetch(`${BASE}/images/${img.name}`)).blob()
      await gdPut(img.name, imagesId, blob, blob.type || 'image/png', null)
      changed++
    }
    drive.settings = { folderId, folderName: 'Desq backup', lastSync: new Date().toISOString() }
    await api('PUT', '/api/drive', drive.settings)
    renderDrive()
  } catch (e) {
    renderDrive(interactive ? `Drive: ${e.message}` : 'Drive: sign in again to sync')
  } finally {
    drive.syncing = false
  }
}

function renderDrive(msg) {
  const el = $('#drive')
  el.classList.remove('hidden')
  if (msg) {
    el.innerHTML = `${esc(msg)}${msg.startsWith('Drive:') ? ' · <a href="#" data-drive="sync">Retry</a>' : ''}`
    return
  }
  const s = drive.settings
  if (!s.folderId) {
    el.innerHTML = '<a href="#" data-drive="connect">Back up to Google Drive</a>'
    return
  }
  const when = s.lastSync ? new Date(s.lastSync).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never'
  el.innerHTML = `<a href="https://drive.google.com/drive/folders/${esc(s.folderId)}" target="_blank" rel="noopener">Drive backup</a> · ${esc(when)} · <a href="#" data-drive="sync">Sync now</a>`
}

async function driveInit() {
  drive.settings = await api('GET', '/api/drive').catch(() => ({}))
  renderDrive()
  $('#drive').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-drive]')
    if (!a) return
    e.preventDefault()
    driveSync(true)
  })
  // after a sync, keep syncing quietly every 5 minutes while the Google sign-in is still valid (about an hour);
  // the browser only allows the Google window after a click, so a fresh sign-in needs "Sync now"
  setInterval(() => {
    if (drive.settings.folderId && drive.token && Date.now() < drive.tokenUntil) driveSync(false)
  }, 5 * 60 * 1000)
}

init()
