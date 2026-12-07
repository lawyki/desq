// Task sets and multi-part tasks: the rules shared by the Worker (cloud/worker.js), the local server
// (server/index.js) and the browser notebook of signed-out visitors (app.js). Pure functions, no storage.
// See docs/roadmap-sets-polish-lean.md, part A.

export const SUBJECT_LIST = ['Mathematics (long)', 'Mathematics (short)', 'Physics', 'Chemistry', 'Biology', 'Other']
export const COURSES = ['MAA02', 'MAA03', 'MAA04', 'MAA05', 'MAA06', 'MAA07', 'MAA08', 'MAA09', 'MAA10', 'MAA11', 'MAA12', 'MAA18', 'FY1', 'FY2', 'FY3', 'FY4', 'FY5', 'FY6', 'FY7', 'FY8']
export const EXAM_MINUTES = 360 // the YO exam
export const ID_RE = /^[a-z0-9-]+$/i

const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '')
const isoOrNull = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? v : null)
const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('')
export const newId = (now = new Date().toISOString()) => now.slice(0, 10) + '-' + randomHex(3)

// ---------------------------------------------------------------- sets
// The fields a client may set. taskIds only changes through setTaskOps (so task.setId stays in step), and
// createdAt/updatedAt belong to the server.
function cleanFields(body = {}, base = {}) {
  const out = { ...base }
  if ('title' in body) out.title = str(body.title, 200).trim() || 'Untitled set'
  if ('course' in body) out.course = str(body.course, 40).trim()
  if ('subject' in body) out.subject = SUBJECT_LIST.includes(body.subject) ? body.subject : out.subject || SUBJECT_LIST[0]
  if ('description' in body) out.description = str(body.description, 5000)
  if ('mode' in body) out.mode = body.mode === 'exam' ? 'exam' : 'practice'
  if ('timeLimitMin' in body) {
    const n = Math.round(Number(body.timeLimitMin))
    out.timeLimitMin = body.timeLimitMin == null || body.timeLimitMin === '' || !(n > 0) ? null : Math.min(n, 24 * 60)
  }
  if ('exam' in body) out.exam = cleanExam(body.exam)
  return out
}

// exam mode state: when it started and was submitted, whether step checks are allowed meanwhile, and the result
function cleanExam(e) {
  if (!e || typeof e !== 'object') return null
  let result = null
  if (e.result && typeof e.result === 'object') {
    const json = JSON.stringify(e.result)
    if (json.length < 100000) result = JSON.parse(json)
  }
  return { startedAt: isoOrNull(e.startedAt), submittedAt: isoOrNull(e.submittedAt), allowChecks: e.allowChecks === true, result }
}

export function newSet(body = {}, now = new Date().toISOString()) {
  const set = cleanFields(
    { title: 'Untitled set', course: '', subject: SUBJECT_LIST[0], description: '', mode: 'practice', timeLimitMin: null, ...body },
    { id: ID_RE.test(body.id || '') ? body.id : newId(now) },
  )
  set.taskIds = []
  set.exam = set.exam || null
  set.createdAt = isoOrNull(body.createdAt) || now
  set.updatedAt = now
  return set
}

export function updateSet(set, body, now = new Date().toISOString()) {
  return { ...cleanFields(body, set), updatedAt: now }
}

// set from an import (/api/import, a course chat, a local Desq): everything, with taskIds kept as given
export function importedSet(body, now = new Date().toISOString()) {
  const set = newSet(body, now)
  set.taskIds = Array.isArray(body.taskIds) ? [...new Set(body.taskIds.filter((id) => ID_RE.test(String(id))))] : []
  set.updatedAt = isoOrNull(body.updatedAt) || now
  return set
}

// ops: { add: [taskId], remove: [taskId], order: [taskId], index }
//   add    puts tasks into this set (at index, default the end); they leave any other set
//   remove takes tasks out (they become ungrouped)
//   order  is the new order; ids not in the set are ignored and ids it leaves out keep their place at the end
// Returns { set, added, removed }: the caller updates task.setId (and the other sets) for those ids.
export function setTaskOps(set, ops = {}) {
  let ids = [...(set.taskIds || [])]
  const valid = (list) => (Array.isArray(list) ? list.map(String).filter((id) => ID_RE.test(id)) : [])
  const removed = valid(ops.remove).filter((id) => ids.includes(id))
  ids = ids.filter((id) => !removed.includes(id))
  const added = valid(ops.add).filter((id) => !ids.includes(id))
  if (added.length) {
    const at = Number.isInteger(ops.index) ? Math.max(0, Math.min(ids.length, ops.index)) : ids.length
    ids.splice(at, 0, ...added)
  }
  const order = valid(ops.order)
  if (order.length) {
    const inSet = order.filter((id, i) => ids.includes(id) && order.indexOf(id) === i)
    ids = [...inSet, ...ids.filter((id) => !inSet.includes(id))]
  }
  return { set: { ...set, taskIds: ids }, added, removed }
}

// ---------------------------------------------------------------- multi-part tasks
// parts: [{ id, label, maxPoints, promptHtml, promptHtmlFi, answerHtml, answerText, lastCheck,
//           promptFiSourceHash, promptFiHash }]. A client sends the editable fields; the step check and the
// translation hashes are the server's own and are kept from the stored part with the same id.
const PART_EDITABLE = ['label', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'answerHtml', 'answerText']
export const PART_LABELS = 'abcdefghijklmnopqrstuvwxyz'.split('')

export function cleanParts(parts, stored = []) {
  if (!Array.isArray(parts) || !parts.length) return undefined
  const byId = new Map((stored || []).map((p) => [p.id, p]))
  return parts.slice(0, 26).map((p, i) => {
    const old = byId.get(p?.id) || {}
    const out = {
      id: ID_RE.test(String(p?.id || '')) ? String(p.id) : randomHex(4),
      label: str(p?.label, 8).trim() || PART_LABELS[i],
      maxPoints: Math.max(0, Math.min(60, Math.round(Number(p?.maxPoints)) || 0)),
      promptHtml: str(p?.promptHtml, 200000),
      promptHtmlFi: str(p?.promptHtmlFi, 200000),
      answerHtml: str(p?.answerHtml, 2000000),
      answerText: str(p?.answerText, 200000),
      lastCheck: old.lastCheck ?? null,
      promptFiSourceHash: old.promptFiSourceHash ?? null,
      promptFiHash: old.promptFiHash ?? null,
    }
    for (const k of PART_EDITABLE) if (!(p && k in p) && k in old) out[k] = old[k]
    return out
  })
}

// imported parts keep everything they bring (a local Desq, a task-writing chat)
export function importedParts(parts) {
  const clean = cleanParts(parts)
  if (!clean) return undefined
  return clean.map((p, i) => ({
    ...p,
    lastCheck: parts[i]?.lastCheck && typeof parts[i].lastCheck === 'object' ? parts[i].lastCheck : null,
    promptFiSourceHash: typeof parts[i]?.promptFiSourceHash === 'string' ? parts[i].promptFiSourceHash : null,
    promptFiHash: typeof parts[i]?.promptFiHash === 'string' ? parts[i].promptFiHash : null,
  }))
}

export const partsTotal = (parts) => (parts || []).reduce((a, p) => a + (Number(p.maxPoints) || 0), 0)

// applies an edit (body with editable fields) to a stored task; parts are merged, maxPoints follows them
export function applyTaskEdit(task, body, editable) {
  for (const k of editable) {
    if (!(k in body)) continue
    if (k === 'parts') {
      const parts = cleanParts(body.parts, task.parts)
      if (parts) task.parts = parts
      else delete task.parts
    } else task[k] = body[k]
  }
  if (task.parts?.length) task.maxPoints = partsTotal(task.parts)
  return task
}

// ---------------------------------------------------------------- status, for the set view and the sidebar
const hasText = (html) => Boolean(String(html || '').replace(/<br\s*\/?>|&nbsp;|\s/gi, '').length)
export function taskStatus(t) {
  const parts = t.parts || []
  return {
    answered: hasText(t.answerHtml) || parts.some((p) => hasText(p.answerHtml)),
    checked: Boolean(t.lastCheck || parts.some((p) => p.lastCheck)),
    partCount: parts.length || undefined,
  }
}
