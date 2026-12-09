// Desq task <-> Markdown file (two-way Google Drive sync, docs/drive-two-way-sync.md).
// Plain JavaScript with no DOM, so the same code runs in the browser, in Node (npm test) and in a Worker.
//
// The editor stores flat HTML: text, <br> and <img> (formulas as /math.svg?latex=... with the LaTeX in alt,
// pasted images as /images/<name>). One editor line becomes one Markdown paragraph:
//   <br>                        <->  a blank line between paragraphs (k <br> in a row <-> 2k newlines)
//   formula inside a line       <->  $latex$
//   formula alone on its line   <->  $$latex$$
//   <img src="/images/x.png">   <->  ![](../images/x.png)
//   anything else               <->  passed through as inline HTML, so nothing is lost
// Text is escaped so it reads back exactly: \ $ and a "#" starting a line get a backslash, as do "<" before a
// tag-like character and "![".

export const SUBJECTS = ['Mathematics (long)', 'Mathematics (short)', 'Physics', 'Chemistry', 'Biology', 'Other']
export const MARKER = '<!-- Everything below is written by Desq and ignored when reading the file back. -->'
const MARKER_START = '<!-- Everything below is written by Desq'
const SECTIONS = [
  ['promptMd', 'Task (EN)'],
  ['promptFiMd', 'Task (FI)'],
  ['guidelines', 'Marking guidelines'],
  ['answerMd', 'Answer'],
]

// ---------------------------------------------------------------- HTML reading (no DOM)
const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', shy: '\u00ad', ensp: '\u2002', emsp: '\u2003',
  thinsp: '\u2009', ndash: '\u2013', mdash: '\u2014', minus: '\u2212', hellip: '\u2026', middot: '\u00b7', bull: '\u2022',
  times: '\u00d7', divide: '\u00f7', plusmn: '\u00b1', deg: '\u00b0', le: '\u2264', ge: '\u2265', ne: '\u2260',
  asymp: '\u2248', equiv: '\u2261', infin: '\u221e', radic: '\u221a', sum: '\u2211', prod: '\u220f', part: '\u2202',
  isin: '\u2208', notin: '\u2209', cap: '\u2229', cup: '\u222a', sub: '\u2282', sup: '\u2283', and: '\u2227', or: '\u2228',
  not: '\u00ac', forall: '\u2200', exist: '\u2203', empty: '\u2205', rarr: '\u2192', larr: '\u2190', harr: '\u2194',
  rArr: '\u21d2', lArr: '\u21d0', hArr: '\u21d4', uarr: '\u2191', darr: '\u2193', laquo: '\u00ab', raquo: '\u00bb',
  lsquo: '\u2018', rsquo: '\u2019', sbquo: '\u201a', ldquo: '\u201c', rdquo: '\u201d', bdquo: '\u201e', prime: '\u2032',
  Prime: '\u2033', sup1: '\u00b9', sup2: '\u00b2', sup3: '\u00b3', frac12: '\u00bd', frac14: '\u00bc', frac34: '\u00be',
  euro: '\u20ac', pound: '\u00a3', cent: '\u00a2', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', sect: '\u00a7',
  para: '\u00b6', micro: '\u00b5', alpha: '\u03b1', beta: '\u03b2', gamma: '\u03b3', delta: '\u03b4', epsilon: '\u03b5',
  theta: '\u03b8', lambda: '\u03bb', mu: '\u03bc', pi: '\u03c0', sigma: '\u03c3', tau: '\u03c4', phi: '\u03c6',
  omega: '\u03c9', Delta: '\u0394', Sigma: '\u03a3', Omega: '\u03a9', auml: '\u00e4', ouml: '\u00f6', aring: '\u00e5',
  Auml: '\u00c4', Ouml: '\u00d6', Aring: '\u00c5', eacute: '\u00e9', uuml: '\u00fc', Uuml: '\u00dc',
}

export function decodeEntities(s) {
  return String(s).replace(/&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
    }
    return Object.hasOwn(NAMED, e) ? NAMED[e] : m
  })
}

const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
const TAG_SRC = '<!--[\\s\\S]*?-->|<\\/?([A-Za-z][A-Za-z0-9-]*)((?:\\s+[^\\s"\'>/=]+(?:\\s*=\\s*(?:"[^"]*"|\'[^\']*\'|[^\\s"\'=<>`]+))?)*)\\s*\\/?>'

function parseAttrs(s) {
  const attrs = []
  let m
  ATTR_RE.lastIndex = 0
  while ((m = ATTR_RE.exec(s))) attrs.push([m[1].toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')])
  return attrs
}

export function tokenize(html) {
  const out = []
  const re = new RegExp(TAG_SRC, 'g')
  const src = String(html || '')
  let last = 0
  let m
  while ((m = re.exec(src))) {
    if (m.index > last) out.push({ t: 'text', v: decodeEntities(src.slice(last, m.index)) })
    if (m[0].startsWith('<!--')) out.push({ t: 'comment', raw: m[0] })
    else {
      const close = m[0][1] === '/'
      out.push({ t: close ? 'close' : 'open', name: m[1].toLowerCase(), attrs: close ? [] : parseAttrs(m[2] || '') })
    }
    last = re.lastIndex
  }
  if (last < src.length) out.push({ t: 'text', v: decodeEntities(src.slice(last)) })
  return out
}

// tags that never make it into a task (same list as safeHtml() in app.js), and attributes that are dropped
const DENY = new Set(['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'form', 'input', 'button', 'textarea', 'select', 'base', 'frame', 'frameset'])
const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;')
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;')

function cleanTag(tok) {
  if (DENY.has(tok.name)) return ''
  if (tok.t === 'close') return `</${tok.name}>`
  const attrs = tok.attrs
    .filter(([k, v]) => !k.startsWith('on') && !((k === 'src' || k === 'href') && /^\s*(javascript|vbscript|data:text)/i.test(v)))
    .map(([k, v]) => ` ${k}="${escAttr(v)}"`)
    .join('')
  return `<${tok.name}${attrs}>`
}

const attr = (tok, name) => tok.attrs.find(([k]) => k === name)?.[1]
const IMAGE_SRC_RE = /(?:^|\/)images\/([A-Za-z0-9._-]+)$/

function latexOf(tok) {
  const alt = attr(tok, 'alt')
  if (alt != null && alt !== '') return alt
  const m = String(attr(tok, 'src') || '').match(/[?&]latex=([^&#]*)/)
  if (!m) return ''
  try {
    return decodeURIComponent(m[1].replace(/\+/g, ' '))
  } catch {
    return ''
  }
}

// ---------------------------------------------------------------- HTML -> Markdown
const escText = (s) =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/\$/g, '\\$')
    .replace(/!\[/g, '\\![')
    .replace(/<(?=[A-Za-z/!?])/g, '\\<')
    .replace(/[\r\n]+/g, ' ')
const oneLine = (s) => String(s).replace(/[\r\n]+/g, ' ')
const escAlt = (s) => oneLine(s).replace(/\\/g, '\\\\').replace(/\]/g, '\\]')

function lineToMd(segs) {
  const content = segs.filter((s) => !(s.k === 'text' && !s.v.trim()))
  if (!content.length) return '' // a line of only spaces reads back as an empty line anyway
  if (content.length === 1 && content[0].k === 'math') return '$$' + content[0].v + '$$'
  let out = ''
  let prevMath = false
  for (const s of segs) {
    if (s.k === 'math') {
      if (prevMath) out += ' '
      out += '$' + s.v + '$'
      prevMath = true
    } else {
      out += s.k === 'text' ? escText(s.v) : s.v
      prevMath = false
    }
  }
  // a "#" starting a line would read as a heading
  return out.replace(/^([ \t]*)#/, '$1\\#').replace(/[ \t]+$/, '')
}

export function htmlToMd(html) {
  const lines = [[]]
  const cur = () => lines[lines.length - 1]
  // like extractItems(): tags and spaces are not content, text, formulas and images are
  const hasContent = (line) => line.some((s) => (s.k === 'text' ? s.v.trim() : s.k !== 'raw'))
  for (const tok of tokenize(html)) {
    if (tok.t === 'text') cur().push({ k: 'text', v: tok.v })
    else if (tok.t === 'comment') cur().push({ k: 'raw', v: oneLine(tok.raw) })
    else if (tok.name === 'br') {
      if (tok.t === 'open') lines.push([])
    } else if (tok.name === 'div' || tok.name === 'p' || tok.name === 'li') {
      // block elements end up as line breaks, the way extractItems() and the editor read them
      if (tok.t === 'open') {
        if (hasContent(cur())) lines.push([])
      } else lines.push([])
    } else if (tok.name === 'img' && tok.t === 'open') {
      const src = String(attr(tok, 'src') || '')
      const im = src.match(IMAGE_SRC_RE)
      const latex = src.includes('math.svg') ? latexOf(tok) : ''
      if (latex) cur().push({ k: 'math', v: oneLine(latex) })
      else if (im && !src.startsWith('data:')) cur().push({ k: 'img', v: `![${escAlt(attr(tok, 'alt') || '')}](../images/${im[1]})` })
      else {
        const t = cleanTag(tok)
        if (t) cur().push({ k: 'raw', v: t })
      }
    } else {
      const t = cleanTag(tok)
      if (t) cur().push({ k: 'raw', v: t })
    }
  }
  return lines
    .map(lineToMd)
    .join('\n\n')
    .replace(/^\n+|\n+$/g, '')
}

// ---------------------------------------------------------------- Markdown -> HTML
const PUNCT = /[!-/:-@[-`{-~]/
const IMG_MD_RE = /!\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)/y
const TAG_RE_Y = new RegExp(TAG_SRC, 'y')

export const mathImgHtml = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${escAttr(latex)}">`

// end of a $...$ or $$...$$ starting at i (just after the opening dollars), or -1
function closeMath(line, i, dbl) {
  for (let j = i; j < line.length; j++) {
    if (line[j] === '\\') j++
    else if (line[j] === '$') {
      if (!dbl) return j
      if (line[j + 1] === '$') return j
    }
  }
  return -1
}

function imageHtml(alt, url, images) {
  const m = url.match(/^(?:\.\.\/)*(?:\.\/)?images\/([A-Za-z0-9._-]+)$/)
  const altAttr = alt ? ` alt="${escAttr(alt)}"` : ''
  if (m) return `<img src="/images/${images?.[m[1]] || m[1]}"${altAttr}>`
  if (/^(https?:|data:image\/)/i.test(url)) return `<img src="${escAttr(url)}"${altAttr}>`
  return null
}

function inlineToHtml(line, opts) {
  let out = ''
  let buf = ''
  const flush = () => {
    out += escHtml(buf)
    buf = ''
  }
  let i = 0
  while (i < line.length) {
    const c = line[i]
    if (c === '\\' && i + 1 < line.length && PUNCT.test(line[i + 1])) {
      buf += line[i + 1]
      i += 2
      continue
    }
    if (c === '$') {
      const dbl = line[i + 1] === '$'
      const open = dbl ? 2 : 1
      const end = closeMath(line, i + open, dbl)
      if (end > i + open) {
        flush()
        out += mathImgHtml(line.slice(i + open, end))
        i = end + open
        continue
      }
    }
    if (c === '!' && line[i + 1] === '[') {
      IMG_MD_RE.lastIndex = i
      const m = IMG_MD_RE.exec(line)
      const html = m && imageHtml(m[1].replace(/\\(.)/g, '$1'), m[2], opts.images)
      if (html) {
        flush()
        out += html
        i += m[0].length
        continue
      }
    }
    if (c === '<') {
      TAG_RE_Y.lastIndex = i
      const m = TAG_RE_Y.exec(line)
      if (m) {
        flush()
        if (m[0].startsWith('<!--')) out += m[0]
        else {
          const tok = tokenize(m[0])[0]
          out += cleanTag(tok)
        }
        i += m[0].length
        continue
      }
    }
    buf += c
    i++
  }
  flush()
  return out
}

// opts.images: { nameInFile: nameInDesq } for images that had to be uploaded under another name
export function mdToHtml(md, opts = {}) {
  const lines = String(md || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
  let out = ''
  let newlines = 0
  let started = false
  for (const line of lines) {
    if (!line.trim()) {
      newlines++
      continue
    }
    if (started) out += '<br>'.repeat(Math.max(1, Math.ceil((newlines + 1) / 2)))
    out += inlineToHtml(line, opts)
    started = true
    newlines = 0
  }
  return out
}

// image names (in Desq/images) that a Markdown text links to
export function imageNames(md) {
  const names = new Set()
  for (const m of String(md || '').matchAll(/!\[(?:\\.|[^\]\\])*\]\((?:\.\.\/)*(?:\.\/)?images\/([A-Za-z0-9._-]+)\)/g)) names.add(m[1])
  return [...names]
}

// the editor's answerText for an answerHtml (text and line breaks, formulas left out)
export function htmlToText(html) {
  let s = ''
  for (const tok of tokenize(html)) {
    if (tok.t === 'text') s += tok.v
    else if (tok.t === 'open' && tok.name === 'br') s += '\n'
  }
  return s.replace(/^[\r\n]+/, '').replace(/\s+$/, '')
}

// the same Markdown as a file would hold after a round trip (to compare a Drive edit with Desq's version)
export const canonicalMd = (md) => htmlToMd(mdToHtml(md))

// ---------------------------------------------------------------- the task file
export function shortId(id) {
  const s = String(id || '')
  // Desq ids are <date>-<random hex>: the date part is the same for a whole month, the random part is unique
  const m = s.match(/^\d{4}-\d{2}-\d{2}-([0-9a-z]+)$/i)
  return m ? m[1] : s.slice(0, 8)
}

export function subjectFolder(subject) {
  if (subject === 'Physics') return 'Physics'
  if (/^Mathematics/.test(subject || '')) return 'Mathematics'
  return 'Other'
}

const fileSafe = (s) =>
  String(s || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .trim() || 'Untitled task'

export const taskFileName = (task) => `${fileSafe(task.title)} · ${shortId(task.id)}.md`
export const setFolderName = (set) => fileSafe(set.title || 'Untitled set')
export const SET_FILE = '_set.md'

// _set.md in a set's folder: the set as Desq has it, written one way (edits in Drive are not read back). Scores
// follow the official grading of scored tasks and the latest one of drill tasks; an exam's stay out until it is
// submitted.
export function setToMd(set, tasks) {
  const hidden = set.mode === 'exam' && !set.exam?.submittedAt
  let points = 0
  let max = 0
  let graded = 0
  const lines = tasks.map((t, i) => {
    const og = t.officialGrade
    const last = (t.gradings || []).at(-1)?.result
    const s = og ? { points: og.points, max: og.max_points } : last ? { points: last.points, max: last.max_points } : null
    max += Number(s?.max ?? t.maxPoints) || 0
    if (s && !hidden) {
      points += Number(s.points) || 0
      graded++
    }
    const parts = t.parts?.length ? ` · parts ${t.parts.map((p) => p.label + ')').join(' ')}` : ''
    const score = hidden ? '' : s ? ` · ${s.points}/${s.max}${og ? ' official' : ''}` : ' · not graded'
    return `${i + 1}. ${oneLine(t.title || 'Untitled task').trim()} · ${Number(t.maxPoints) || 0} p${parts}${score}`
  })
  const total = hidden
    ? `${max} points. Scores are hidden until the exam is submitted.`
    : `Total ${points}/${max}${max ? ` (${Math.round((100 * points) / max)} %)` : ''} · ${graded} of ${tasks.length} graded`
  return [
    '---',
    'desq-set: 1',
    `id: ${set.id}`,
    `title: ${yamlValue(set.title || 'Untitled set')}`,
    `course: ${yamlValue(set.course || '')}`,
    `subject: ${yamlValue(set.subject || 'Mathematics (long)')}`,
    `mode: ${set.mode === 'exam' ? 'exam' : 'practice'}`,
    ...(set.mode === 'exam' ? [`timeLimitMin: ${set.timeLimitMin ?? ''}`] : []),
    ...(set.tier ? [`tier: ${set.tier}`] : []),
    `updatedAt: ${set.updatedAt || ''}`,
    '---',
    '',
    `# ${oneLine(set.title || 'Untitled set').trim() || 'Untitled set'}`,
    '',
    '<!-- Written by Desq: edits to this file are not read back. To move a task to another set, move its file into that set\'s folder. -->',
    '',
    ...(String(set.description || '').trim() ? [String(set.description).trim(), ''] : []),
    '## Tasks',
    '',
    ...(lines.length ? lines : ['No tasks yet.']),
    '',
    total,
    '',
  ].join('\n')
}

export function conflictFileName(task, date = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  const stamp = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}.${p(date.getMinutes())}`
  return `${fileSafe(task.title)} · ${shortId(task.id)} (Drive copy ${stamp}).md`
}

function yamlValue(v) {
  const s = String(v ?? '')
  const plain =
    s &&
    s === s.trim() &&
    !/^[-?:,[\]{}#&*!|>'"%@`]/.test(s) &&
    !/: |:$| #|[\n\r\t"]/.test(s) &&
    !/^(true|false|null|yes|no|on|off|~|[-+]?(\d[\d_]*)?\.?\d+([eE][-+]?\d+)?)$/i.test(s)
  return plain ? s : JSON.stringify(s)
}

function yamlParse(v) {
  const s = v.trim()
  if (s.startsWith('"')) {
    try {
      return JSON.parse(s)
    } catch {
      return s.replace(/^"|"$/g, '')
    }
  }
  if (s.startsWith("'")) return s.replace(/^'|'$/g, '').replace(/''/g, "'")
  return s.replace(/\s+#.*$/, '')
}

// guidelines are plain text: only a "#" or "<!--" starting a line needs a backslash
const escGuideLine = (l) => (/^\\*(#|<!--)/.test(l) ? '\\' + l : l)
const unescGuideLine = (l) => (/^\\+(#|<!--)/.test(l) ? l.slice(1) : l)

function fmtUtc(iso) {
  const d = new Date(iso)
  return isNaN(d) ? '' : d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

// A task in parts (a), b), c) ...) adds "parts: a:4, b:8" to the front matter and, after the marking guidelines,
// "## a) Task (EN)", "## a) Task (FI)" and "## a) Answer" for each part. "## Task (EN)" is then the shared
// introduction, and "## Answer" is left out unless it has something in it.
const PART_KINDS = [
  ['promptMd', 'Task (EN)'],
  ['promptFiMd', 'Task (FI)'],
  ['answerMd', 'Answer'],
]
const LABEL_RE = /^[A-Za-z0-9]{1,8}$/
export const partsLine = (parts) => parts.map((p) => `${p.label}:${Number(p.maxPoints) || 0}`).join(', ')
export function parsePartsLine(v) {
  const out = []
  for (const bit of String(v || '').split(',')) {
    const m = bit.trim().match(/^([A-Za-z0-9]{1,8})\s*:\s*(\d{1,2})$/)
    if (!m) return null
    if (out.some((p) => p.label === m[1])) return null
    out.push({ label: m[1], maxPoints: Math.min(60, Number(m[2])) })
  }
  return out.length ? out : null
}

export function taskToMd(task) {
  const gradings = (task.gradings || []).map((g) => {
    const r = g.result || {}
    const official = g.official || (g.id && task.officialGrade?.gradingId === g.id) ? ' · official' : ''
    const perPart = Array.isArray(r.parts) && r.parts.length ? ` (${r.parts.map((p) => `${p.label}) ${p.points}/${p.max_points}`).join(', ')})` : ''
    return `- ${fmtUtc(g.at)} · ${r.points ?? '?'}/${r.max_points ?? task.maxPoints ?? '?'}${perPart}${official} · ${oneLine(r.verdict || '').trim()}`
  })
  const parts = Array.isArray(task.parts) && task.parts.length ? task.parts.filter((p) => LABEL_RE.test(String(p.label))) : []
  const answerMd = htmlToMd(task.answerHtml)
  const guidelines = String(task.guidelines || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(escGuideLine)
    .join('\n')
    .trim()
  return [
    '---',
    'desq: 1',
    `id: ${task.id}`,
    `subject: ${yamlValue(task.subject || 'Mathematics (long)')}`,
    `source: ${yamlValue(task.source || '')}`,
    `maxPoints: ${Number(task.maxPoints) || 12}`,
    ...(parts.length ? [`parts: ${partsLine(parts)}`] : []),
    `updatedAt: ${task.updatedAt || ''}`,
    '---',
    '',
    `# ${oneLine(task.title || 'Untitled task').trim() || 'Untitled task'}`,
    '',
    '## Task (EN)',
    '',
    htmlToMd(task.promptHtml),
    '',
    '## Task (FI)',
    '',
    htmlToMd(task.promptHtmlFi),
    '',
    '## Marking guidelines',
    '',
    guidelines,
    '',
    ...(parts.length && !answerMd ? [] : ['## Answer', '', answerMd, '']),
    ...parts.flatMap((p) => [
      `## ${p.label}) Task (EN)`, '', htmlToMd(p.promptHtml), '',
      `## ${p.label}) Task (FI)`, '', htmlToMd(p.promptHtmlFi), '',
      `## ${p.label}) Answer`, '', htmlToMd(p.answerHtml), '',
    ]),
    MARKER,
    '',
    '## Gradings',
    '',
    gradings.length ? gradings.join('\n') : 'No gradings yet.',
    '',
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
}

const tidy = (lines) => {
  const out = lines.map((l) => l.replace(/[ \t]+$/, ''))
  while (out.length && !out[0].trim()) out.shift()
  while (out.length && !out.at(-1).trim()) out.pop()
  return out
}

// Reads a task file. { ok: true, meta, fields } or { ok: false, error } (then the file is left alone).
// fields: title, subject, source, maxPoints, promptMd, promptFiMd, guidelines, answerMd
export function parseTaskMd(text, { expectId } = {}) {
  const fail = (error) => ({ ok: false, error })
  const lines = String(text ?? '')
    .replace(/^\ufeff/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  if (lines[0].trim() !== '---') return fail('the front matter (--- at the top) is missing')
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
  if (end < 0) return fail('the front matter is not closed with ---')
  const meta = {}
  for (const l of lines.slice(1, end)) {
    if (!l.trim() || l.trim().startsWith('#')) continue
    const m = l.match(/^([A-Za-z][A-Za-z0-9_]*)\s*:(.*)$/)
    if (!m) return fail(`the front matter line "${l.trim().slice(0, 40)}" is not "name: value"`)
    meta[m[1]] = yamlParse(m[2])
  }
  if (String(meta.desq) !== '1') return fail('the front matter has no "desq: 1"')
  if (expectId && meta.id !== expectId) return fail(`the id in the file (${meta.id || 'none'}) is not this task's id`)

  const body = []
  for (const l of lines.slice(end + 1)) {
    if (l.startsWith(MARKER_START) || /^##\s+Gradings\s*$/i.test(l)) break
    body.push(l)
  }
  let i = body.findIndex((l) => l.trim())
  if (i < 0 || !/^# \S/.test(body[i])) return fail('the "# title" line is missing')
  const title = body[i].slice(2).trim()
  // a task in parts: the labels and points come from "parts:" in the front matter
  let partList = null
  if (meta.parts != null && String(meta.parts).trim()) {
    partList = parsePartsLine(meta.parts)
    if (!partList) return fail('the front matter line "parts" is not like "a:4, b:8"')
  }
  const partFound = Object.fromEntries((partList || []).map((p) => [p.label, {}]))
  const found = {}
  let current = null
  for (i = i + 1; i < body.length; i++) {
    const l = body[i]
    const h = l.match(/^##\s+(.+?)\s*$/)
    if (h) {
      const name = h[1].replace(/\s+/g, ' ')
      const pm = name.match(/^([A-Za-z0-9]{1,8})\)\s+(.+)$/)
      if (pm) {
        const kind = PART_KINDS.find(([, label]) => label.toLowerCase() === pm[2].toLowerCase())
        if (!kind) return fail(`unknown section "## ${h[1]}"`)
        if (!partFound[pm[1]]) return fail(`part ${pm[1]}) is not in the front matter line "parts"`)
        if (partFound[pm[1]][kind[0]]) return fail(`the section "## ${pm[1]}) ${kind[1]}" is there twice`)
        current = partFound[pm[1]][kind[0]] = []
        continue
      }
      const sec = SECTIONS.find(([, label]) => label.toLowerCase() === name.toLowerCase())
      if (!sec) return fail(`unknown section "## ${h[1]}"`)
      if (found[sec[0]]) return fail(`the section "## ${sec[1]}" is there twice`)
      current = found[sec[0]] = []
    } else if (/^#\s/.test(l)) {
      return fail('a second "# title" line')
    } else if (current) current.push(l)
    else if (l.trim()) return fail('text between the title and "## Task (EN)"')
  }
  // in a task with parts, "## Answer" may be left out
  if (partList && !found.answerMd) found.answerMd = []
  for (const [key, label] of SECTIONS) if (!found[key]) return fail(`the section "## ${label}" is missing`)

  const subject = SUBJECTS.find((s) => s.toLowerCase() === String(meta.subject || '').trim().toLowerCase())
  const maxPoints = Number(meta.maxPoints)
  const fields = {
    title: title || 'Untitled task',
    subject: subject || null, // null: not a known subject, keep Desq's
    source: String(meta.source ?? '').trim(),
    maxPoints: Number.isInteger(maxPoints) && maxPoints >= 1 && maxPoints <= 60 ? maxPoints : null,
    promptMd: tidy(found.promptMd).join('\n'),
    promptFiMd: tidy(found.promptFiMd).join('\n'),
    guidelines: tidy(found.guidelines).map(unescGuideLine).join('\n'),
    answerMd: tidy(found.answerMd).join('\n'),
  }
  // Inbox-only extras (a task-writing chat drops a file in Desq/Inbox): which set it joins and how it is graded.
  // Desq never writes these into a synced task file, and an edit of a synced file ignores them.
  const inbox = {}
  if (String(meta.set ?? '').trim()) inbox.set = String(meta.set).trim().slice(0, 200)
  if (String(meta.course ?? '').trim()) inbox.course = String(meta.course).trim().slice(0, 40)
  if (String(meta.tier ?? '').trim().toLowerCase() === 'purple') inbox.tier = 'purple'
  if (['scored', 'drill'].includes(String(meta.gradingMode ?? '').trim().toLowerCase())) inbox.gradingMode = String(meta.gradingMode).trim().toLowerCase()
  // a lobby level set (lobbies/README.md): lobby, topic and level together, setNo for a second set of that level
  const slug = (v) => String(v ?? '').trim().toLowerCase()
  if (/^[a-z0-9][a-z0-9-]*$/.test(slug(meta.lobby)) && /^[a-z0-9][a-z0-9-]*$/.test(slug(meta.topic)) && ['m', '1', '2', 'pink'].includes(slug(meta.level))) {
    inbox.lobby = slug(meta.lobby)
    inbox.topic = slug(meta.topic)
    inbox.level = slug(meta.level)
    const n = Math.round(Number(meta.setNo))
    if (n > 1 && n < 100) inbox.setNo = n
  }
  if (Object.keys(inbox).length) fields.inbox = inbox
  if (partList) {
    fields.parts = partList.map((p) => ({
      label: p.label,
      maxPoints: p.maxPoints,
      promptMd: tidy(partFound[p.label].promptMd || []).join('\n'),
      promptFiMd: tidy(partFound[p.label].promptFiMd || []).join('\n'),
      answerMd: tidy(partFound[p.label].answerMd || []).join('\n'),
    }))
    fields.maxPoints = partList.reduce((a, p) => a + p.maxPoints, 0) || fields.maxPoints
  }
  return { ok: true, meta, fields }
}

// a Drive edit to the parts, as the task's parts array: matched by label, so a part keeps its id (and its step
// check); only the statements and answers that read differently get new HTML
function changedParts(task, fieldParts, mineParts, opts) {
  const stored = task.parts || []
  const mine = new Map((mineParts || []).map((p) => [p.label, p]))
  let changed = (fieldParts || []).length !== (mineParts || []).length
  const out = (fieldParts || []).map((fp, i) => {
    const old = stored.find((p) => String(p.label) === fp.label)
    const m = mine.get(fp.label)
    if (!old || !m || (mineParts[i] && mineParts[i].label !== fp.label)) changed = true
    const part = old ? { ...old } : { label: fp.label, promptHtml: '', promptHtmlFi: '', answerHtml: '', answerText: '' }
    if (!old || part.maxPoints !== fp.maxPoints) {
      part.maxPoints = fp.maxPoints
      changed = changed || Boolean(old)
    }
    for (const [md, html] of PART_HTML) {
      if (!m || canonicalMd(fp[md]) !== canonicalMd(m[md])) {
        part[html] = mdToHtml(fp[md], opts)
        if (html === 'answerHtml') part.answerText = htmlToText(part.answerHtml)
        changed = true
      }
    }
    delete part.lastCheck // the server keeps its own
    return part
  })
  return changed ? out : null
}
const PART_HTML = [
  ['promptMd', 'promptHtml'],
  ['promptFiMd', 'promptHtmlFi'],
  ['answerMd', 'answerHtml'],
]

// What a Drive edit changes in a task: only the fields that differ from Desq's version, as task JSON values.
// Fields that read the same (also after the HTML -> Markdown round trip) are left out, so their HTML stays as it was.
export function changedFields(task, fields, opts = {}) {
  const mine = parseTaskMd(taskToMd(task)).fields
  const out = {}
  if (fields.title !== mine.title) out.title = fields.title
  if (fields.subject && fields.subject !== task.subject) out.subject = fields.subject
  if (fields.source !== mine.source) out.source = fields.source
  if (fields.maxPoints != null && fields.maxPoints !== Number(task.maxPoints)) out.maxPoints = fields.maxPoints
  if (fields.guidelines !== mine.guidelines) out.guidelines = fields.guidelines
  const rich = [
    ['promptMd', 'promptHtml'],
    ['promptFiMd', 'promptHtmlFi'],
    ['answerMd', 'answerHtml'],
  ]
  for (const [md, html] of rich) {
    if (canonicalMd(fields[md]) !== canonicalMd(mine[md])) out[html] = mdToHtml(fields[md], opts)
  }
  if ('answerHtml' in out) out.answerText = htmlToText(out.answerHtml)
  if (fields.parts) {
    const parts = changedParts(task, fields.parts, mine.parts, opts)
    if (parts) out.parts = parts
  } else if (task.parts?.length) out.parts = [] // the file was made into a task without parts
  return out
}

// A new task from an Inbox file in the task format (front matter "desq: 1"): the body for POST /api/tasks
export function newTaskFromMd(fields, opts = {}) {
  const answerHtml = mdToHtml(fields.answerMd, opts)
  return {
    title: fields.title,
    subject: fields.subject || 'Mathematics (long)',
    source: fields.source,
    maxPoints: fields.maxPoints ?? 12,
    promptHtml: mdToHtml(fields.promptMd, opts),
    promptHtmlFi: mdToHtml(fields.promptFiMd, opts),
    guidelines: fields.guidelines,
    answerHtml,
    answerText: htmlToText(answerHtml),
    ...(fields.parts ? { parts: changedParts({}, fields.parts, [], opts) } : {}),
    ...(fields.inbox?.gradingMode === 'scored' ? { gradingMode: 'scored' } : {}),
  }
}
