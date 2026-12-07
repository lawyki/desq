// Print / PDF (docs/roadmap-sets-polish-lean.md, B7): a task or a whole set as a clean printable document, with
// the answers (and optionally the grading), or as an exam paper with the statements only. Formulas stay the
// editor's SVG images, so they print (and save as PDF) as vector graphics.
//
// Pure: the app passes the full tasks and two helpers, safe(html) (sanitises stored HTML) and rich(text) (plain
// text with $latex$ to HTML), so this module also runs in Node for the tests.

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const pts = (n) => `${Number(n) || 0} p`

// the statement in the chosen language, the other one when it is empty
export const statementOf = (o, lang) => (lang === 'fi' ? o.promptHtmlFi || o.promptHtml : o.promptHtml || o.promptHtmlFi) || ''
const blank = (html) => !String(html || '').replace(/<br\s*\/?>|&nbsp;|\s/g, '').replace(/<(p|div|span)>\s*<\/\1>/g, '')

// the grading to print: the official one of a scored task, otherwise the latest
export function gradingToPrint(task) {
  const list = task.gradings || []
  const og = task.officialGrade
  if (og?.gradingId) {
    const official = list.find((g) => g.id === og.gradingId)
    if (official) return { entry: official, official: true }
  }
  const last = list.at(-1)
  return last ? { entry: last, official: false } : null
}

const TIP_LABEL = { points: 'Costs points', clarity: 'Clearer for the grader', polish: 'Polish' }

function gradingHtml(task, { safe, rich }) {
  const pick = gradingToPrint(task)
  if (!pick) return '<div class="pr-grading"><h3>Grading</h3><p class="pr-muted">Not graded yet.</p></div>'
  const g = pick.entry.result || {}
  const fa = g.final_answer || {}
  const tips = Array.isArray(g.improvements) ? g.improvements : []
  return `<div class="pr-grading">
    <h3>Grading: ${esc(g.points)} / ${esc(g.max_points)}${pick.official ? ' · official' : ''}</h3>
    ${g.verdict ? `<p>${rich(g.verdict)}</p>` : ''}
    ${Array.isArray(g.parts) && g.parts.length ? `<table class="pr-table">${g.parts.map((p) => `<tr><td>Part ${esc(p.label)})</td><td class="pr-num">${esc(p.points)}/${esc(p.max_points)}</td><td>${rich(p.comments)}</td></tr>`).join('')}</table>` : ''}
    ${fa.comment || fa.stated != null ? `<p><strong>${!fa.stated ? 'No clear final answer.' : fa.correct === true ? 'Final answer correct.' : fa.correct === false ? 'Final answer wrong.' : 'Final answer.'}</strong> ${rich(fa.comment)}</p>` : ''}
    ${tips.length ? `<h4>How to improve</h4><ul>${tips.map((t) => `<li>${TIP_LABEL[t.priority] ? `<em>${TIP_LABEL[t.priority]}:</em> ` : ''}${rich(t.tip)}${t.example ? `<div class="pr-example">${rich(t.example)}</div>` : ''}</li>`).join('')}</ul>` : ''}
    ${(g.criteria || []).length ? `<h4>Points</h4><table class="pr-table">${g.criteria.map((c) => `<tr><td>${rich(c.criterion)}</td><td class="pr-num">${esc(c.awarded)}/${esc(c.possible)}</td><td>${rich(c.comment)}</td></tr>`).join('')}</table>` : ''}
    ${(g.issues || []).length ? `<h4>Issues</h4><ul>${g.issues.map((i) => `<li><em>${esc(i.severity)}, ${esc(String(i.type || '').replace('_', ' '))}:</em> ${rich(i.explanation)}${i.fix ? ` <strong>Fix:</strong> ${rich(i.fix)}` : ''}</li>`).join('')}</ul>` : ''}
    <p class="pr-muted pr-small">${esc(pick.entry.model || '')}${pick.entry.at ? ` · ${esc(String(pick.entry.at).slice(0, 10))}` : ''}</p>
  </div>`
}

function answerHtml(html, safe) {
  return `<div class="pr-answer"><h3>Answer</h3>${blank(html) ? '<p class="pr-muted">No answer yet.</p>' : safe(html)}</div>`
}

function taskHtml(task, { number, paper, withGrading, gradingHidden, lang, safe, rich }) {
  const parts = Array.isArray(task.parts) && task.parts.length ? task.parts : null
  const max = parts ? parts.reduce((a, p) => a + (Number(p.maxPoints) || 0), 0) : task.maxPoints
  const head = `<h2>${number ? `<span class="pr-n">${number}.</span> ` : ''}${esc(task.title || 'Untitled task')}<span class="pr-pts">${pts(max || 12)}</span></h2>${task.source && !paper ? `<p class="pr-muted pr-small">${esc(task.source)}</p>` : ''}`
  const statement = (o) => (blank(statementOf(o, lang)) ? '' : `<div class="pr-statement">${safe(statementOf(o, lang))}</div>`)
  let body = statement(task)
  if (parts) {
    body += parts
      .map((p) => `<div class="pr-part"><h3>${esc(p.label)})<span class="pr-pts">${pts(p.maxPoints)}</span></h3>${statement(p)}${paper ? '' : answerHtml(p.answerHtml, safe)}</div>`)
      .join('')
  } else if (!paper) body += answerHtml(task.answerHtml, safe)
  if (!paper && withGrading) body += gradingHidden ? '<div class="pr-grading"><h3>Grading</h3><p class="pr-muted">Hidden until the exam is submitted.</p></div>' : gradingHtml(task, { safe, rich })
  return `<section class="pr-task">${head}${body}</section>`
}

// what: { set?, tasks }, a set with its tasks in order, or one task. opts: { paper, withGrading, lang, safe, rich,
// gradingHidden }. Returns the HTML of the document.
export function printDocument({ set = null, tasks }, { paper = false, withGrading = false, lang = 'en', gradingHidden = false, safe = (h) => h, rich = esc } = {}) {
  const total = tasks.reduce((a, t) => a + (Array.isArray(t.parts) && t.parts.length ? t.parts.reduce((b, p) => b + (Number(p.maxPoints) || 0), 0) : Number(t.maxPoints) || 12), 0)
  const one = !set && tasks.length === 1
  const title = set ? set.title || 'Untitled set' : one ? '' : 'Tasks'
  const meta = set
    ? [set.course, set.subject, `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`, `${total} points`, set.mode === 'exam' && set.timeLimitMin ? `time ${set.timeLimitMin} min` : ''].filter(Boolean)
    : one ? [tasks[0].subject].filter(Boolean) : []
  const header = (title || paper)
    ? `<header class="pr-head">${title ? `<h1>${esc(title)}</h1>` : ''}${meta.length && title ? `<p class="pr-muted">${meta.map(esc).join(' · ')}</p>` : ''}${set?.description && !paper ? `<p>${esc(set.description)}</p>` : ''}${paper ? '<div class="pr-name"><span>Name</span><span>Date</span></div>' : ''}</header>`
    : ''
  const body = tasks.map((t, i) => taskHtml(t, { number: one ? 0 : i + 1, paper, withGrading, gradingHidden, lang, safe, rich })).join('')
  return `<article class="pr-doc${paper ? ' paper' : ''}" lang="${lang === 'fi' ? 'fi' : 'en'}">${header}${body}</article>`
}
