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
fs.mkdirSync(TASK_DIR, { recursive: true })
fs.mkdirSync(IMG_DIR, { recursive: true })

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

// ---------- static
app.use('/', express.static(path.join(ROOT, 'public')))
app.get('/vendor/rich-text-editor-bundle.js', (req, res) =>
  res.sendFile(require.resolve('rich-text-editor/dist/rich-text-editor-bundle.js')),
)
// MathQuill styles and fonts for the formula editor (installed with rich-text-editor)
app.use('/mathquill', express.static(path.dirname(require.resolve('@digabi/mathquill/build/mathquill.css'))))
app.use('/images', express.static(IMG_DIR, { maxAge: '365d', immutable: true }))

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
  const type = req.headers['content-type'] || 'image/png'
  const ext = type.includes('jpeg') ? 'jpg' : type.includes('gif') ? 'gif' : 'png'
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
          lastScore: last ? last.result.points : null,
          gradedAt: last ? last.at : null,
          stepErrors: steps.filter((r) => r.status === 'error').length,
          stepWarnings: steps.filter((r) => r.status === 'warn').length,
        }
      } catch {
        return null
      }
    })
    .filter(Boolean)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  res.json(tasks)
})

app.post('/api/tasks', (req, res) => {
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
  writeTask(task)
  res.json(task)
})

app.get('/api/tasks/:id', (req, res) => {
  try {
    res.json(readTask(req.params.id))
  } catch {
    res.sendStatus(404)
  }
})

const EDITABLE = ['title', 'subject', 'source', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'guidelines', 'answerHtml', 'answerText']
const sha256 = (s) => crypto.createHash('sha256').update(String(s || ''), 'utf8').digest('hex')
app.put('/api/tasks/:id', (req, res) => {
  try {
    const task = readTask(req.params.id)
    const before = { en: task.promptHtml || '', fi: task.promptHtmlFi || '' }
    for (const k of EDITABLE) if (k in req.body) task[k] = req.body[k]
    // both statements changed in one request (e.g. a task-writing chat): they belong together
    if ((task.promptHtml || '') !== before.en && (task.promptHtmlFi || '') !== before.fi && (task.promptHtmlFi || '').trim()) {
      task.promptFiSourceHash = sha256(task.promptHtml)
      task.promptFiHash = sha256(task.promptHtmlFi)
    }
    task.updatedAt = new Date().toISOString()
    writeTask(task)
    res.json({ ok: true, updatedAt: task.updatedAt })
  } catch (e) {
    res.status(400).json({ error: String(e.message || e) })
  }
})

app.delete('/api/tasks/:id', (req, res) => {
  try {
    const trash = path.join(DATA_DIR, 'trash')
    fs.mkdirSync(trash, { recursive: true })
    fs.renameSync(taskPath(req.params.id), path.join(trash, req.params.id + '.json'))
    res.json({ ok: true })
  } catch (e) {
    res.status(400).json({ error: String(e.message || e) })
  }
})

// ---------- step checking (SymPy worker)
const checker = new StepChecker(ROOT)
app.post('/api/tasks/:id/check', async (req, res) => {
  try {
    const items = req.body.items || []
    const out = await checker.check(items)
    const task = readTask(req.params.id)
    task.lastCheck = { at: new Date().toISOString(), items, results: out.results || [] }
    writeTask(task)
    res.json(task.lastCheck)
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) })
  }
})

// ---------- the task statement in the other language (Claude API), made after one of them is saved.
// from: 'en' (English edited -> make the Finnish) or 'fi' (Finnish edited -> make the English)
app.post('/api/tasks/:id/translate', async (req, res) => {
  try {
    const task = readTask(req.params.id)
    const from = req.body?.from === 'fi' ? 'fi' : 'en'
    const pair = (t, extra = {}) => ({ promptHtml: t.promptHtml || '', promptHtmlFi: t.promptHtmlFi || '', promptFiSourceHash: t.promptFiSourceHash, promptFiHash: t.promptFiHash, ...extra })
    const source = (from === 'en' ? task.promptHtml : task.promptHtmlFi) || ''
    const hash = sha256(source)
    if ((from === 'en' ? task.promptFiSourceHash : task.promptFiHash) === hash) return res.json(pair(task, { cached: true }))
    const { translateHtml } = await import('./translate.mjs')
    const out = source.trim()
      ? await translateHtml(source, { from, apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.TRANSLATE_MODEL || process.env.CLAUDE_MODEL, baseUrl: process.env.ANTHROPIC_BASE_URL })
      : ''
    const fresh = readTask(req.params.id)
    if (sha256((from === 'en' ? fresh.promptHtml : fresh.promptHtmlFi) || '') !== hash) return res.json(pair(fresh, { stale: true }))
    if (from === 'en') fresh.promptHtmlFi = out
    else fresh.promptHtml = out
    fresh.promptFiSourceHash = sha256(fresh.promptHtml)
    fresh.promptFiHash = sha256(fresh.promptHtmlFi)
    writeTask(fresh)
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
    model: process.env.CLAUDE_MODEL || 'claude-sonnet-5-5',
  })
})

app.post('/api/tasks/:id/grade', async (req, res) => {
  try {
    const task = readTask(req.params.id)
    const items = req.body.items || []
    const promptItems = req.body.promptItems || []
    const result = await gradeAnswer({ task, items, promptItems, imgDir: IMG_DIR })
    task.gradings = task.gradings || []
    const entry = {
      at: new Date().toISOString(),
      model: result.model,
      answerSnapshot: task.answerHtml,
      usage: result.usage,
      result: result.grade,
    }
    task.gradings.push(entry)
    writeTask(task)
    res.json(entry)
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: String(e.message || e) })
  }
})

// ---------- stateless endpoints for the cloud version (cloud/worker.js keeps the data in R2
// and sends the task here only for the SymPy check and the Claude grading)
app.post('/internal/check', async (req, res) => {
  try {
    res.json(await checker.check(req.body.items || []))
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) })
  }
})
app.post('/internal/grade', async (req, res) => {
  try {
    const { task, items = [], promptItems = [] } = req.body
    res.json(await gradeAnswer({ task, items, promptItems, imgDir: IMG_DIR }))
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: String(e.message || e) })
  }
})

const HOST = process.env.HOST || '127.0.0.1'
app.listen(PORT, HOST, () => {
  console.log(`Desq running at http://localhost:${PORT}`)
})
