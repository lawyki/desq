// Desq: local solution notebook around the official YTL math editor.
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const express = require('express')

const ROOT = path.join(__dirname, '..')
require('dotenv').config({ path: path.join(ROOT, '.env') })

const { latexToSvg } = require('rich-text-editor/server/mathSvg.js')
const { StepChecker } = require('./stepchecker')
const { gradeAnswer } = require('./grader')

const PORT = Number(process.env.PORT || 5180)
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data')
const TASK_DIR = path.join(DATA_DIR, 'tasks')
const IMG_DIR = path.join(DATA_DIR, 'images')
const SET_DIR = path.join(DATA_DIR, 'sets')
fs.mkdirSync(TASK_DIR, { recursive: true })
fs.mkdirSync(IMG_DIR, { recursive: true })
fs.mkdirSync(SET_DIR, { recursive: true })
// task sets and multi-part tasks: the same rules as the cloud version and the browser (public/sets.js, an ES module)
const setsLib = import('../public/sets.js')
const versionsLib = import('../public/versions.js')
const searchLib = import('../public/search.js')
const progressLib = import('../public/progress.js')
const topicsLib = import('./topics.mjs')
const leanLib = import('./leanflow.mjs')

const app = express()

// ---------- web access through a Cloudflare Tunnel (optional)
// Requests that come through Cloudflare carry a cf-connecting-ip header. Only let them in
// if Cloudflare Access has signed them in (it adds cf-access-jwt-assertion), so a tunnel
// without an Access policy never exposes the notebook or your API key's spending.
app.use((req, res, next) => {
  if (req.headers['cf-connecting-ip'] && !req.headers['cf-access-jwt-assertion'] && process.env.ALLOW_PUBLIC !== '1') {
    return res.status(403).send('Desq: protect this hostname with Cloudflare Access first (see README).')
  }
  next()
})

// ---------- only this computer's own pages talk to this server
// Desq has no login of its own, so a web page elsewhere must not reach it by pointing its own domain name at
// 127.0.0.1 (DNS rebinding). A browser that connects straight to this port under such a name says so in the Host
// header (name and port): that is refused. localhost, IP addresses, names of the local network and anything in
// ALLOWED_HOSTS (comma-separated) are fine; a tunnel or proxy in front (which sends its own Host, without this port)
// is not affected, and neither is the cloud container (ALLOW_PUBLIC=1).
const LOCAL_NAME = /^(localhost|[^.]+|.*\.(local|lan|home|internal|localhost)|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/i
const ALLOWED_HOSTS = String(process.env.ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
app.use((req, res, next) => {
  if (process.env.ALLOW_PUBLIC === '1') return next()
  const m = /^(.*?)(?::(\d+))?$/.exec(String(req.headers.host || '').toLowerCase())
  const [name, port] = [m[1], m[2]]
  if (port && port === String(process.env.PORT || 5180) && !LOCAL_NAME.test(name) && !ALLOWED_HOSTS.includes(name)) {
    return res.status(403).send('Desq: this address is not this computer. Open http://localhost:' + port + ' (or add the name to ALLOWED_HOSTS in .env).')
  }
  next()
})

// Serve the app under a path prefix too (e.g. https://example.com/desq/) as well as at /.
const BASE_PATH = (process.env.BASE_PATH ?? '/desq').replace(/\/+$/, '')
if (BASE_PATH) {
  app.use((req, res, next) => {
    if (req.url === BASE_PATH || req.url.startsWith(BASE_PATH + '?')) {
      return res.redirect(301, BASE_PATH + '/' + req.url.slice(BASE_PATH.length))
    }
    if (req.url.startsWith(BASE_PATH + '/')) req.url = req.url.slice(BASE_PATH.length)
    next()
  })
}

app.use(express.json({ limit: '25mb' }))

// ---------- lobbies: the public catalog and lobby pages, and their JSON built live from lobbies/ (the cloud builds it
// at deploy time); the old pack pages now lead to their lobby
app.get(['/lobbies', '/lobbies/'], (req, res) => res.sendFile(path.join(ROOT, 'public', 'lobbies.html')))
app.get(/^\/lobby\/[a-z0-9-]+\/$/, (req, res) => res.redirect(301, BASE_PATH + req.path.replace(/\/$/, '')))
app.get(/^\/lobby\/[a-z0-9-]+$/, (req, res) => res.sendFile(path.join(ROOT, 'public', 'lobby.html')))
app.get(/^\/packs\/([a-z0-9-]+)(\.html)?$/, (req, res) => res.redirect(301, `${BASE_PATH}/lobby/${req.params[0]}`))
app.get(/^\/lobby-data\/([a-z0-9-]+)\.json$/, async (req, res) => {
  const { lobbyDataFor } = await import('../extras/lobbies.mjs')
  const r = lobbyDataFor(req.params[0])
  res.status(r.status).json(r.body)
})

// ---------- static
app.use('/', express.static(path.join(ROOT, 'public')))
app.get('/vendor/rich-text-editor-bundle.js', (req, res) =>
  res.sendFile(require.resolve('rich-text-editor/dist/rich-text-editor-bundle.js')),
)
// MathQuill styles and fonts for the formula editor (installed with rich-text-editor)
app.use('/mathquill', express.static(path.dirname(require.resolve('@digabi/mathquill/build/mathquill.css'))))
app.use('/images', express.static(IMG_DIR, { maxAge: '365d', immutable: true }))

// the formula sheet (B6): every formula rendered once, on the first request (the cloud renders it at build time)
let formulaSheet = null
app.get('/formula-sheet.json', async (req, res) => {
  formulaSheet ||= (async () => {
    const { allTex } = await import('../public/formulas.js')
    const svgs = {}
    for (const tex of allTex()) svgs[tex] = await new Promise((resolve) => latexToSvg(tex, resolve))
    return JSON.stringify(svgs)
  })()
  try {
    res.type('json').set('Cache-Control', 'public, max-age=3600').send(await formulaSheet)
  } catch (e) {
    formulaSheet = null
    res.status(500).json({ error: String(e.message || e) })
  }
})

// ---------- math rendering (same MathJax setup as the exam), cached in memory
const svgCache = new Map()
const SVG_CACHE_MAX = 5000
app.get('/math.svg', (req, res) => {
  const latex = req.query.latex
  if (typeof latex !== 'string') return res.sendStatus(400)
  const key = latex.replaceAll(' ', '\\ ')
  res.type('svg')
  res.set('Cache-Control', 'public, max-age=31536000, immutable')
  if (svgCache.has(key)) return res.send(svgCache.get(key))
  latexToSvg(key, (svg) => {
    if (svgCache.size >= SVG_CACHE_MAX) svgCache.delete(svgCache.keys().next().value)
    svgCache.set(key, svg)
    res.send(svg)
  })
})

// ---------- pasted images (screenshots of graphs etc.)
app.post('/api/images', express.raw({ type: 'image/*', limit: '20mb' }), (req, res) => {
  // pasted pictures only (as in the cloud version)
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[String(req.headers['content-type'] || 'image/png').split(';')[0].trim().toLowerCase()]
  if (!ext || !Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Only PNG, JPEG, GIF and WebP pictures can be pasted.' })
  const name = crypto.createHash('sha1').update(req.body).digest('hex').slice(0, 16) + '.' + ext
  fs.writeFileSync(path.join(IMG_DIR, name), req.body)
  res.json({ src: '/images/' + name })
})

// ---------- tasks
const taskPath = (id) => {
  if (!/^[a-z0-9-]+$/i.test(id)) throw new Error('bad id')
  return path.join(TASK_DIR, id + '.json')
}
const readTask = (id) => JSON.parse(fs.readFileSync(taskPath(id), 'utf8'))
const writeTask = (task) => {
  const tmp = taskPath(task.id) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(task, null, 2))
  fs.renameSync(tmp, taskPath(task.id))
}
const tryRead = (id) => {
  try {
    return readTask(id)
  } catch {
    return null
  }
}

// ---------- version history (B2, public/versions.js): data/history/<taskId>/<key>.json, the last 50 per task
const ID_OK = (id) => /^[a-z0-9-]+$/i.test(String(id || ''))
const historyDir = (id) => {
  if (!ID_OK(id)) throw new Error('bad id')
  return path.join(DATA_DIR, 'history', id)
}
async function listVersions(id) {
  const { KEY_RE } = await versionsLib
  let files = []
  try {
    files = fs.readdirSync(historyDir(id))
  } catch {}
  return files
    .map((f) => f.replace(/\.json$/, ''))
    .filter((k) => KEY_RE.test(k))
    .sort()
    .map((key) => {
      try {
        const { fields, taskId, ...meta } = JSON.parse(fs.readFileSync(path.join(historyDir(id), key + '.json'), 'utf8'))
        return { ...meta, key }
      } catch {
        return null
      }
    })
    .filter(Boolean)
}
async function recordVersion(task, { prev = null, via = 'edit' } = {}) {
  try {
    const { planSave, pruneKeys } = await versionsLib
    const stored = await listVersions(task.id)
    const { writes } = await planSave({ latest: stored.at(-1) || null, prev, task, via })
    if (!writes.length) return
    fs.mkdirSync(historyDir(task.id), { recursive: true })
    for (const w of writes) fs.writeFileSync(path.join(historyDir(task.id), w.key + '.json'), JSON.stringify({ taskId: task.id, ...w }, null, 2))
    const keys = new Set([...stored.map((v) => v.key), ...writes.map((w) => w.key)])
    for (const k of pruneKeys(keys)) fs.rmSync(path.join(historyDir(task.id), k + '.json'), { force: true })
  } catch (e) {
    console.error('version history', task.id, e)
  }
}

// ---------- task sets (data/sets/<id>.json; deleted ones go to data/trash/sets/)
const setPath = (id) => {
  if (!/^[a-z0-9-]+$/i.test(id)) throw new Error('bad id')
  return path.join(SET_DIR, id + '.json')
}
const readSet = (id) => {
  try {
    return JSON.parse(fs.readFileSync(setPath(id), 'utf8'))
  } catch {
    return null
  }
}
const writeSet = (set) => {
  const tmp = setPath(set.id) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(set, null, 2))
  fs.renameSync(tmp, setPath(set.id))
}
const listSets = () =>
  fs
    .readdirSync(SET_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readSet(f.slice(0, -5)))
    .filter(Boolean)
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))

// add, remove or reorder the tasks of a set; tasks that join leave their old set, and task.setId follows
async function changeSetTasks(set, ops) {
  const { setTaskOps } = await setsLib
  const now = new Date().toISOString()
  const { set: next, added, removed } = setTaskOps(set, ops)
  const others = new Map()
  for (const id of added) {
    const t = tryRead(id)
    if (!t) {
      next.taskIds = next.taskIds.filter((x) => x !== id)
      continue
    }
    if (t.setId && t.setId !== next.id) {
      const old = others.get(t.setId) || readSet(t.setId)
      if (old) others.set(old.id, { ...old, taskIds: (old.taskIds || []).filter((x) => x !== id) })
    }
    t.setId = next.id
    writeTask(t)
  }
  for (const id of removed) {
    const t = tryRead(id)
    if (t && t.setId === next.id) {
      delete t.setId
      writeTask(t)
    }
  }
  for (const o of others.values()) writeSet({ ...o, updatedAt: now })
  next.updatedAt = now
  writeSet(next)
  return next
}

const route = (fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (e) {
    res.status(400).json({ error: String(e.message || e) })
  }
}

app.get('/api/sets', (req, res) => res.json(listSets()))
app.post(
  '/api/sets',
  route(async (req, res) => {
    const { newSet } = await setsLib
    let set = newSet({ ...req.body, id: undefined })
    writeSet(set)
    if (Array.isArray(req.body.taskIds) && req.body.taskIds.length) set = await changeSetTasks(set, { add: req.body.taskIds })
    res.json(set)
  }),
)
app.get('/api/sets/:id', (req, res) => {
  const set = readSet(req.params.id)
  return set ? res.json(set) : res.status(404).json({ error: 'not found' })
})
app.put(
  '/api/sets/:id',
  route(async (req, res) => {
    const { updateSet } = await setsLib
    const set = readSet(req.params.id)
    if (!set) return res.status(404).json({ error: 'not found' })
    const next = updateSet(set, req.body || {})
    writeSet(next)
    res.json(next)
  }),
)
app.delete(
  '/api/sets/:id',
  route(async (req, res) => {
    const set = readSet(req.params.id)
    if (!set) return res.status(404).json({ error: 'not found' })
    const trash = path.join(DATA_DIR, 'trash', 'sets')
    fs.mkdirSync(trash, { recursive: true })
    for (const id of set.taskIds || []) {
      const t = tryRead(id)
      if (t && t.setId === set.id) {
        delete t.setId
        writeTask(t)
      }
    }
    fs.renameSync(setPath(set.id), path.join(trash, set.id + '.json'))
    fs.utimesSync(path.join(trash, set.id + '.json'), new Date(), new Date())
    res.json({ ok: true })
  }),
)
app.post(
  '/api/sets/:id/tasks',
  route(async (req, res) => {
    const set = readSet(req.params.id)
    if (!set) return res.status(404).json({ error: 'not found' })
    res.json(await changeSetTasks(set, req.body || {}))
  }),
)

let statusOf = () => ({})
setsLib.then((m) => (statusOf = m.taskStatus))

app.get('/api/tasks', (req, res) => {
  const tasks = fs
    .readdirSync(TASK_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        const t = JSON.parse(fs.readFileSync(path.join(TASK_DIR, f), 'utf8'))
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
          setId: t.setId || undefined,
          copyOf: t.copyOf || undefined,
          ...statusOf(t),
        }
      } catch {
        return null
      }
    })
    .filter(Boolean)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  res.json(tasks)
})

app.post('/api/tasks', route(async (req, res) => {
  const { applyTaskEdit, creationFields } = await setsLib
  const now = new Date().toISOString()
  const id = now.slice(0, 10) + '-' + crypto.randomBytes(3).toString('hex')
  const task = {
    id,
    title: req.body.title || 'Untitled task',
    subject: req.body.subject || 'Mathematics (long)',
    source: req.body.source || '',
    maxPoints: req.body.maxPoints ?? 12,
    promptHtml: req.body.promptHtml || '',
    promptHtmlFi: req.body.promptHtmlFi || '',
    promptFiSourceHash: req.body.promptHtmlFi ? sha256(req.body.promptHtml || '') : null,
    promptFiHash: req.body.promptHtmlFi ? sha256(req.body.promptHtmlFi) : null,
    guidelines: req.body.guidelines || '',
    answerHtml: '',
    answerText: '',
    createdAt: now,
    updatedAt: now,
    lastCheck: null,
    gradings: [],
  }
  if (req.body.parts) applyTaskEdit(task, { parts: req.body.parts }, ['parts'])
  creationFields(task, req.body)
  writeTask(task)
  // a new task made inside a set
  const set = typeof req.body.setId === 'string' ? readSet(req.body.setId) : null
  if (set) {
    await changeSetTasks(set, { add: [task.id], index: Number.isInteger(req.body.index) ? req.body.index : undefined })
    task.setId = set.id
  }
  res.json(task)
}))

app.get('/api/tasks/:id', (req, res) => {
  try {
    res.json(readTask(req.params.id))
  } catch {
    res.sendStatus(404)
  }
})

const EDITABLE = ['title', 'subject', 'source', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'guidelines', 'answerHtml', 'answerText', 'parts', 'gradingMode', 'packRef']
const sha256 = (s) => crypto.createHash('sha256').update(String(s || ''), 'utf8').digest('hex')
app.put('/api/tasks/:id', async (req, res) => {
  try {
    const { applyTaskEdit, modeChange, leanState } = await setsLib
    const task = tryRead(req.params.id)
    // deleted (in the trash) or never there: the app keeps the edit and offers to save it as a new task
    if (!task) return res.status(404).json({ error: 'not found' })
    const prev = structuredClone(task)
    const before = { en: task.promptHtml || '', fi: task.promptHtmlFi || '' }
    applyTaskEdit(task, req.body, EDITABLE)
    // both statements changed in one request (e.g. a task-writing chat): they belong together
    if ((task.promptHtml || '') !== before.en && (task.promptHtmlFi || '') !== before.fi && (task.promptHtmlFi || '').trim()) {
      task.promptFiSourceHash = sha256(task.promptHtml)
      task.promptFiHash = sha256(task.promptHtmlFi)
    }
    task.updatedAt = new Date().toISOString()
    writeTask(task)
    await recordVersion(task, { prev, via: req.query.via === 'drive' ? 'drive' : 'edit' })
    const refused = 'gradingMode' in req.body ? modeChange(task, req.body.gradingMode) : null
    res.json({ ok: true, updatedAt: task.updatedAt, gradingMode: task.gradingMode || 'drill', leanState: leanState(task), ...(refused && !refused.ok ? { refused: refused.error } : {}) })
  } catch (e) {
    res.status(400).json({ error: String(e.message || e) })
  }
})

app.delete('/api/tasks/:id', (req, res) => {
  try {
    const trash = path.join(DATA_DIR, 'trash')
    fs.mkdirSync(trash, { recursive: true })
    const t = tryRead(req.params.id)
    fs.renameSync(taskPath(req.params.id), path.join(trash, req.params.id + '.json'))
    fs.utimesSync(path.join(trash, req.params.id + '.json'), new Date(), new Date()) // the trash view shows when
    // it leaves its set (the trashed copy keeps setId, so a restore can put it back)
    const set = t?.setId ? readSet(t.setId) : null
    if (set) writeSet({ ...set, taskIds: (set.taskIds || []).filter((x) => x !== t.id), updatedAt: new Date().toISOString() })
    res.json({ ok: true })
  } catch (e) {
    res.status(400).json({ error: String(e.message || e) })
  }
})

// ---------- version history and the trash (B2)
app.get(
  '/api/tasks/:id/versions',
  route(async (req, res) => {
    res.json((await listVersions(req.params.id)).reverse().map(({ hash, ...v }) => v))
  }),
)
const readVersion = async (id, key) => {
  const { KEY_RE } = await versionsLib
  if (!KEY_RE.test(key)) return null
  try {
    return JSON.parse(fs.readFileSync(path.join(historyDir(id), key + '.json'), 'utf8'))
  } catch {
    return null
  }
}
app.get(
  '/api/tasks/:id/versions/:key',
  route(async (req, res) => {
    const v = await readVersion(req.params.id, req.params.key)
    return v ? res.json(v) : res.status(404).json({ error: 'not found' })
  }),
)
app.post(
  '/api/tasks/:id/versions/:key/restore',
  route(async (req, res) => {
    const { applyTaskEdit } = await setsLib
    const { FIELDS } = await versionsLib
    const t = tryRead(req.params.id)
    const v = t && (await readVersion(req.params.id, req.params.key))
    if (!v) return res.status(404).json({ error: 'not found' })
    const prev = structuredClone(t)
    applyTaskEdit(t, { ...v.fields, parts: v.fields.parts || [] }, FIELDS)
    if ((t.promptHtml || '') !== (prev.promptHtml || '') && (t.promptHtmlFi || '') !== (prev.promptHtmlFi || '') && (t.promptHtmlFi || '').trim()) {
      t.promptFiSourceHash = sha256(t.promptHtml)
      t.promptFiHash = sha256(t.promptHtmlFi)
    }
    t.updatedAt = new Date().toISOString()
    writeTask(t)
    await recordVersion(t, { prev, via: 'restore' })
    res.json(t)
  }),
)
const TRASH_DIR = path.join(DATA_DIR, 'trash')
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
app.get('/api/trash', (req, res) => {
  const list = (dir) => {
    try {
      return fs.readdirSync(dir).filter((f) => /^[a-z0-9-]+\.json$/i.test(f))
    } catch {
      return []
    }
  }
  const at = (file) => fs.statSync(file).mtime.toISOString() // set when it was moved here
  const tasks = list(TRASH_DIR).map((f) => {
    const x = readJson(path.join(TRASH_DIR, f)) || {}
    return { id: f.slice(0, -5), title: x.title || 'Untitled', subject: x.subject || '', setId: x.setId || undefined, deletedAt: at(path.join(TRASH_DIR, f)) }
  })
  const sets = list(path.join(TRASH_DIR, 'sets')).map((f) => {
    const x = readJson(path.join(TRASH_DIR, 'sets', f)) || {}
    return { id: f.slice(0, -5), title: x.title || 'Untitled', course: x.course || '', subject: x.subject || '', taskCount: (x.taskIds || []).length, deletedAt: at(path.join(TRASH_DIR, 'sets', f)) }
  })
  const newest = (a, b) => b.deletedAt.localeCompare(a.deletedAt)
  res.json({ tasks: tasks.sort(newest), sets: sets.sort(newest) })
})
app.post(
  '/api/trash/tasks/:id/restore',
  route(async (req, res) => {
    const id = req.params.id
    if (!ID_OK(id)) return res.status(404).json({ error: 'not found' })
    const file = path.join(TRASH_DIR, id + '.json')
    const t = readJson(file)
    if (!t) return res.status(404).json({ error: 'not found' })
    if (fs.existsSync(taskPath(id))) return res.status(409).json({ error: 'A task with this id is already in the notebook.' })
    const setId = t.setId
    delete t.setId
    t.updatedAt = new Date().toISOString()
    writeTask(t)
    fs.rmSync(file)
    let set = setId && ID_OK(setId) ? readSet(setId) : null
    if (set) set = await changeSetTasks(set, { add: [id] })
    else if (setId && ID_OK(setId)) {
      const sfile = path.join(TRASH_DIR, 'sets', setId + '.json')
      const ts = readJson(sfile)
      if (ts && !(ts.taskIds || []).includes(id)) {
        const mtime = fs.statSync(sfile).mtime
        fs.writeFileSync(sfile, JSON.stringify({ ...ts, taskIds: [...(ts.taskIds || []), id] }, null, 2))
        fs.utimesSync(sfile, mtime, mtime)
      }
    }
    res.json({ ok: true, task: { id, title: t.title, setId: set ? set.id : undefined }, set: set ? { id: set.id, title: set.title } : null })
  }),
)
app.post(
  '/api/trash/sets/:id/restore',
  route(async (req, res) => {
    const id = req.params.id
    if (!ID_OK(id)) return res.status(404).json({ error: 'not found' })
    const file = path.join(TRASH_DIR, 'sets', id + '.json')
    const set = readJson(file)
    if (!set) return res.status(404).json({ error: 'not found' })
    if (readSet(id)) return res.status(409).json({ error: 'A set with this id is already in the notebook.' })
    const ids = (set.taskIds || []).filter(ID_OK)
    let next = { ...set, taskIds: [], updatedAt: new Date().toISOString() }
    writeSet(next)
    fs.rmSync(file)
    const back = ids.filter((tid) => {
      const t = tryRead(tid)
      return t && !t.setId
    })
    if (back.length) next = await changeSetTasks(next, { add: back })
    res.json({ ok: true, set: next, tasks: back.length, left: ids.length - back.length })
  }),
)

// ---------- the text of every task for searching (B3, public/search.js)
app.get(
  '/api/search-index',
  route(async (req, res) => {
    const { searchDoc } = await searchLib
    res.json(fs.readdirSync(TASK_DIR).filter((f) => f.endsWith('.json')).map((f) => tryRead(f.slice(0, -5))).filter(Boolean).map(searchDoc))
  }),
)

// ---------- the progress page (B5, public/progress.js) and the graders' comments grouped by topic
const allTasks = () => fs.readdirSync(TASK_DIR).filter((f) => f.endsWith('.json')).map((f) => tryRead(f.slice(0, -5))).filter(Boolean)
app.get(
  '/api/progress-data',
  route(async (req, res) => {
    const { progressDoc } = await progressLib
    res.json(allTasks().map(progressDoc))
  }),
)
app.post(
  '/api/progress/topics',
  route(async (req, res) => {
    const { progressDoc, progressModel, topicItems } = await progressLib
    const { groupIssues, mockTopics, topicsKey } = await topicsLib
    const lang = req.body?.lang === 'fi' ? 'fi' : 'en'
    const items = topicItems(progressModel(allTasks().map(progressDoc), listSets()).issues)
    if (!items.length) return res.json({ topics: [], at: null })
    const key = await topicsKey(items, lang)
    const file = path.join(DATA_DIR, 'meta', `progress-topics-${lang}.json`)
    const cached = readJson(file)
    if (cached?.key === key) return res.json({ topics: cached.topics, at: cached.at, cached: true })
    let topics
    if (process.env.GRADER_MOCK === '1') topics = mockTopics(items, lang)
    else if (!process.env.ANTHROPIC_API_KEY) return res.status(501).json({ error: 'Grouping by topic needs the Claude API.', code: 'off' })
    else topics = await groupIssues(items, { lang, apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.CLAUDE_MODEL, baseUrl: process.env.ANTHROPIC_BASE_URL })
    const at = new Date().toISOString()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ key, topics, at }, null, 2))
    res.json({ topics, at })
  }),
)

// ---------- everything at once: the same /api/export and /api/import as the cloud version
app.get('/api/export', (req, res) => {
  const tasks = fs.readdirSync(TASK_DIR).filter((f) => f.endsWith('.json')).map((f) => tryRead(f.slice(0, -5))).filter(Boolean)
  const images = fs.readdirSync(IMG_DIR).map((name) => ({ name, size: fs.statSync(path.join(IMG_DIR, name)).size }))
  let trash = []
  try {
    trash = fs.readdirSync(path.join(DATA_DIR, 'trash')).filter((f) => /^[a-z0-9-]+\.json$/i.test(f)).map((f) => f.slice(0, -5))
  } catch {}
  res.json({ exportedAt: new Date().toISOString(), tasks, sets: listSets(), images, trash })
})
// sets: whole sets; set: one set (new, or an existing id) that gets all the imported tasks; setId: an existing set
app.post(
  '/api/import',
  route(async (req, res) => {
    const { importedSet, newSet, updateSet, importedParts, partsTotal, protectScored } = await setsLib
    const body = req.body || {}
    const sets = new Map()
    for (const s of Array.isArray(body.sets) ? body.sets : []) {
      if (!s || typeof s !== 'object') continue
      const set = importedSet(s)
      writeSet(set)
      sets.set(set.id, set)
    }
    let target = null
    if (body.set && typeof body.set === 'object') {
      const existing = /^[a-z0-9-]+$/i.test(body.set.id || '') ? readSet(body.set.id) : null
      target = existing ? updateSet(existing, body.set) : newSet(body.set)
      writeSet(target)
    } else if (typeof body.setId === 'string') target = readSet(body.setId)
    const ids = []
    const now = new Date().toISOString()
    for (const t of body.tasks || []) {
      if (!t || !/^[a-z0-9-]+$/i.test(t.id || '')) continue
      if (body.source !== 'browser') t.importedAt = now // Today's activity: the last import of this task
      if (t.promptHtmlFi && !t.promptFiSourceHash) {
        t.promptFiSourceHash = sha256(t.promptHtml || '')
        t.promptFiHash = sha256(t.promptHtmlFi)
      }
      if (t.parts) {
        t.parts = importedParts(t.parts)
        if (!t.parts) delete t.parts
        else t.maxPoints = partsTotal(t.parts)
      }
      const old = tryRead(t.id)
      if (t.gradingMode !== 'scored') delete t.gradingMode
      if (t.allowStepCheck !== true) delete t.allowStepCheck
      protectScored(old, t) // an official grading can't be changed or cleared
      if (!t.setId && old?.setId) t.setId = old.setId
      if (t.setId && !sets.has(t.setId) && !readSet(t.setId)) delete t.setId
      writeTask(t)
      if (old) await recordVersion(t, { prev: old, via: 'import' })
      ids.push(t.id)
    }
    if (target) target = await changeSetTasks(target, { add: ids, order: [...(target.taskIds || []).filter((id) => !ids.includes(id)), ...ids] })
    res.json({ imported: ids.length, sets: sets.size, set: target ? { id: target.id, title: target.title } : null })
  }),
)

// ---------- step checking (SymPy worker)
const checker = new StepChecker(ROOT)
// physics tasks are checked as physics: quantities with units, values put into formulas, rounded results
const checkMode = (subject) => (subject === 'Physics' ? 'physics' : undefined)
// partId: the check of one part of a task in parts. Scored tasks keep their step checks here (only the cloud
// version holds them back until the official grading).
app.post('/api/tasks/:id/check', async (req, res) => {
  try {
    const items = req.body.items || []
    const task = readTask(req.params.id)
    const part = req.body.partId ? (task.parts || []).find((p) => p.id === req.body.partId) : null
    if (req.body.partId && !part) return res.status(404).json({ error: 'not found' })
    const out = await checker.check(items, checkMode(task.subject))
    const fresh = readTask(req.params.id)
    const check = { at: new Date().toISOString(), items, results: out.results || [] }
    const target = part ? (fresh.parts || []).find((p) => p.id === part.id) : fresh
    if (target) target.lastCheck = check
    writeTask(fresh)
    res.json(check)
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) })
  }
})

// ---------- Lean proof checking (part C): LEAN_URL is a running checker/lean/server.mjs; GRADER_MOCK=1 gives made-up
// results without Lean or the API (for tests)
const LEAN_URL = (process.env.LEAN_URL || '').replace(/\/+$/, '')
const leanMock = () => process.env.GRADER_MOCK === '1' && !LEAN_URL
const leanAvailable = () => leanMock() || Boolean(LEAN_URL && process.env.ANTHROPIC_API_KEY)
async function leanHealth() {
  if (leanMock()) return { ready: true, lean: 'mock', mathlib: 'mock' }
  try {
    const r = await fetch(LEAN_URL + '/health')
    return await r.json()
  } catch (e) {
    return { ready: false, starting: true, error: String(e.message || e) }
  }
}
async function leanCheck(source, theorem) {
  const r = await fetch(LEAN_URL + '/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, theorem }) })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error || `Lean ${r.status}`)
  return data
}
app.get('/api/lean/status', async (req, res) => {
  if (!leanAvailable()) return res.json({ available: false })
  res.json({ available: true, ...(await leanHealth()) })
})
app.post('/api/tasks/:id/lean', async (req, res) => {
  try {
    if (!leanAvailable()) return res.status(503).json({ error: 'Lean checking is not set up here (set LEAN_URL and ANTHROPIC_API_KEY).' })
    const { leanAction } = await leanLib
    const body = req.body || {}
    const action = String(body.action || '')
    const partId = typeof body.partId === 'string' ? body.partId : null
    const target = (t) => (partId ? (t.parts || []).find((p) => p.id === partId) : t)
    const task = tryRead(req.params.id)
    const x = task && target(task)
    if (!x) return res.status(404).json({ error: 'not found' })
    if ((action === 'statement' || action === 'run') && !(await leanHealth()).ready) {
      return res.status(503).json({ error: 'Lean is starting (loading Mathlib takes a few minutes). Desq tries again by itself.', starting: true })
    }
    const lean = await leanAction({
      action, lean: x.lean, body, lang: body.lang === 'fi' ? 'fi' : 'en', check: leanCheck, mock: leanMock(),
      apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.LEAN_MODEL, baseUrl: process.env.ANTHROPIC_BASE_URL,
    })
    const fresh = tryRead(req.params.id)
    const y = fresh && target(fresh)
    if (!y) return res.status(404).json({ error: 'not found' })
    if (action === 'statement' && ((y.promptHtml || '') !== (x.promptHtml || '') || (fresh.promptHtml || '') !== (task.promptHtml || ''))) return res.status(409).json({ error: 'The task statement was edited meanwhile. Formalise it again.' })
    if (action !== 'statement' && (y.lean?.statement !== x.lean?.statement || (action === 'run' && !y.lean?.approvedAt))) return res.status(409).json({ error: 'The Lean statement changed meanwhile. Approve it again.' })
    y.lean = lean
    writeTask(fresh)
    res.json({ lean })
  } catch (e) {
    res.status(e.status || 500).json({ error: String(e.message || e) })
  }
})

// ---------- the task statement in the other language (Claude API), made after one of them is saved.
// from: 'en' (English edited -> make the Finnish) or 'fi' (Finnish edited -> make the English)
app.post('/api/tasks/:id/translate', async (req, res) => {
  try {
    const from = req.body?.from === 'fi' ? 'fi' : 'en'
    // partId: one part's statement; otherwise the task's own (the introduction of a task in parts)
    const partId = typeof req.body?.partId === 'string' ? req.body.partId : null
    const target = (t) => (partId ? (t.parts || []).find((p) => p.id === partId) : t)
    const task = target(readTask(req.params.id))
    if (!task) return res.status(404).json({ error: 'not found' })
    const pair = (t, extra = {}) => ({ partId, promptHtml: t.promptHtml || '', promptHtmlFi: t.promptHtmlFi || '', promptFiSourceHash: t.promptFiSourceHash, promptFiHash: t.promptFiHash, ...extra })
    const source = (from === 'en' ? task.promptHtml : task.promptHtmlFi) || ''
    const hash = sha256(source)
    if ((from === 'en' ? task.promptFiSourceHash : task.promptFiHash) === hash) return res.json(pair(task, { cached: true }))
    const { translateHtml } = await import('./translate.mjs')
    const out = source.trim()
      ? await translateHtml(source, { from, apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.TRANSLATE_MODEL || process.env.CLAUDE_MODEL, baseUrl: process.env.ANTHROPIC_BASE_URL })
      : ''
    const whole = readTask(req.params.id)
    const fresh = target(whole)
    if (!fresh) return res.status(404).json({ error: 'not found' })
    if (sha256((from === 'en' ? fresh.promptHtml : fresh.promptHtmlFi) || '') !== hash) return res.json(pair(fresh, { stale: true }))
    if (from === 'en') fresh.promptHtmlFi = out
    else fresh.promptHtml = out
    fresh.promptFiSourceHash = sha256(fresh.promptHtml)
    fresh.promptFiHash = sha256(fresh.promptHtmlFi)
    writeTask(whole)
    await recordVersion(whole, { via: 'edit' }) // the translation joins the edit it follows
    res.json(pair(fresh))
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) })
  }
})

// ---------- grading (Claude API)
app.get('/api/config', (req, res) => {
  res.json({
    hasApiKey: Boolean(process.env.ANTHROPIC_API_KEY) || process.env.GRADER_MOCK === '1',
    canTranslate: Boolean(process.env.ANTHROPIC_API_KEY),
    canGroupTopics: Boolean(process.env.ANTHROPIC_API_KEY) || process.env.GRADER_MOCK === '1',
    canLean: leanAvailable(),
    model: process.env.CLAUDE_MODEL || 'claude-sonnet-5-5',
  })
})

app.post('/api/tasks/:id/grade', async (req, res) => {
  try {
    const { gradeParts, recordGrading, effectiveMode, gradingWaits, GRADING_WAITS, taskLeanSummary } = await setsLib
    const task = readTask(req.params.id)
    const set = task.setId ? readSet(task.setId) : null
    if (gradingWaits(set)) return res.status(403).json({ error: GRADING_WAITS })
    const lang = req.body.lang === 'fi' ? 'fi' : 'en'
    const items = req.body.items || []
    const promptItems = req.body.promptItems || []
    const parts = gradeParts(task, req.body.parts)
    const result = await gradeAnswer({ task: { ...task, leanSummary: taskLeanSummary(task, items) }, items, promptItems, parts, lang, imgDir: IMG_DIR })
    // read again: the task may have been saved while Claude was grading
    const fresh = readTask(req.params.id)
    const entry = recordGrading(fresh, { model: result.model, usage: result.usage, result: result.grade, lang }, set, undefined, task)
    writeTask(fresh)
    res.json({
      ...entry,
      after: {
        officialGrade: fresh.officialGrade || null,
        mode: effectiveMode(fresh, set),
        lastCheck: fresh.lastCheck || null,
        partChecks: (fresh.parts || []).map((p) => ({ id: p.id, lastCheck: p.lastCheck || null })),
      },
    })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: String(e.message || e) })
  }
})

// ---------- stateless endpoints for the cloud version (cloud/worker.js keeps the data in R2
// and sends the task here only for the SymPy check and the Claude grading)
app.post('/internal/check', async (req, res) => {
  try {
    res.json(await checker.check(req.body.items || [], req.body.mode === 'physics' ? 'physics' : undefined))
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) })
  }
})
app.post('/internal/grade', async (req, res) => {
  try {
    const { task, items = [], promptItems = [], parts, lang } = req.body
    res.json(await gradeAnswer({ task, items, promptItems, parts, lang, imgDir: IMG_DIR }))
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: String(e.message || e) })
  }
})

const HOST = process.env.HOST || '127.0.0.1'
const server = app.listen(PORT, HOST, () => {
  console.log(`Desq running at http://localhost:${PORT}`)
})
// In the DesqCompute container this is process 1, which ignores SIGTERM unless it says otherwise, so the platform's
// sleepAfter could never stop it. Finish the requests in progress (at most 10 s), then exit.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 10000).unref()
  })
}
