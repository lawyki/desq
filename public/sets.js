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
  // tier 'purple': a university-level set (purple accent); always drill, so never an exam
  if ('tier' in body) {
    if (body.tier === 'purple') out.tier = 'purple'
    else delete out.tier
  }
  if (out.tier === 'purple') out.mode = 'practice'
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

// applies an edit (body with editable fields) to a stored task; parts are merged, maxPoints follows them, and a
// mode change follows modeChange (a refused one keeps the mode: the caller compares)
export function applyTaskEdit(task, body, editable) {
  for (const k of editable) {
    if (!(k in body)) continue
    if (k === 'parts') {
      const parts = cleanParts(body.parts, task.parts)
      if (parts) task.parts = parts
      else delete task.parts
    } else if (k === 'gradingMode') task.gradingMode = modeChange(task, body.gradingMode).mode
    else task[k] = body[k]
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
    gradingMode: t.gradingMode === 'scored' ? 'scored' : undefined,
    officialPoints: t.officialGrade ? t.officialGrade.points : undefined,
  }
}


// task fields only set when a task is made or imported (a task-writing chat): scored mode, step checks allowed before
// the official grading, and the task it is a practice copy of
export function creationFields(task, body) {
  if (body.gradingMode === 'scored') task.gradingMode = 'scored'
  else delete task.gradingMode
  if (body.allowStepCheck === true) task.allowStepCheck = true
  else delete task.allowStepCheck
  if (typeof body.copyOf === 'string' && ID_RE.test(body.copyOf)) task.copyOf = body.copyOf
  else delete task.copyOf
}

// ---------------------------------------------------------------- grading: parts, drill and scored tasks
// gradingMode: 'drill' (default; grade as often as you like) or 'scored' (the first grading is the official
// score and it locks). Tasks in an exam-mode set count as scored.
// Tasks in a purple (university-level) set are always drill.
export const effectiveMode = (task, set) =>
  set?.tier === 'purple' ? 'drill' : set?.mode === 'exam' ? 'scored' : task.gradingMode === 'scored' ? 'scored' : 'drill'
export const PURPLE = '#7c3aed'

// drill -> scored only while the task has no gradings; scored -> drill always (officialGrade stays)
export function modeChange(task, wanted) {
  const want = wanted === 'scored' ? 'scored' : 'drill'
  const now = task.gradingMode === 'scored' ? 'scored' : 'drill'
  if (want === now) return { mode: now, ok: true }
  if (want === 'scored' && (task.gradings || []).length) return { mode: now, ok: false, error: 'This task already has gradings, so it can no longer become a scored task.' }
  return { mode: want, ok: true }
}

// In the cloud, step checks of a scored task wait for its official grading (as in the real exam), unless the
// task allows them (allowStepCheck) or its exam set does (exam.allowChecks). The local server never locks them.
export function checksLocked(task, set) {
  if (effectiveMode(task, set) !== 'scored' || task.officialGrade) return false
  return !(task.allowStepCheck === true || set?.exam?.allowChecks === true)
}

// the parts as the grader gets them: label and points from the stored task, items from the request
export function gradeParts(task, bodyParts) {
  if (!task.parts?.length) return undefined
  const byId = new Map((Array.isArray(bodyParts) ? bodyParts : []).map((p) => [p?.id, p]))
  return task.parts.map((p) => {
    const b = byId.get(p.id) || {}
    return {
      id: p.id,
      label: p.label,
      maxPoints: Number(p.maxPoints) || 0,
      promptItems: Array.isArray(b.promptItems) ? b.promptItems.slice(0, 2000) : [],
      items: Array.isArray(b.items) ? b.items.slice(0, 4000) : [],
      lastCheck: p.lastCheck || null,
    }
  })
}

// a new grading: gets an id, its language and a snapshot of what was graded (graded: the task as it was sent to
// the grader, when it may have been saved again meanwhile); the first grading of a scored task becomes its
// officialGrade (and is never replaced). Returns the stored entry.
export function recordGrading(task, { model, usage, result, lang }, set, now = new Date().toISOString(), graded = task) {
  const entry = { id: randomHex(4), at: now, model, answerSnapshot: graded.answerHtml || '', usage: usage || null, result, lang: lang === 'fi' ? 'fi' : 'en' }
  const gparts = graded.parts || []
  if (gparts.length) entry.partSnapshots = gparts.map((p) => ({ id: p.id, label: p.label, answerHtml: p.answerHtml || '' }))
  if (effectiveMode(task, set) === 'scored' && !task.officialGrade) {
    entry.official = true
    task.officialGrade = {
      points: result.points, max_points: result.max_points, at: now,
      answerHtml: graded.answerHtml || '', answerText: graded.answerText || '', gradingId: entry.id,
      ...(gparts.length ? { parts: gparts.map((p, i) => ({ id: p.id, label: p.label, answerHtml: p.answerHtml || '', points: result.parts?.[i]?.points ?? null, max_points: Number(p.maxPoints) || 0 })) } : {}),
    }
  }
  task.gradings = [...(task.gradings || []), entry]
  return entry
}

// a task coming in through /api/import (or a Drive edit) over a stored one: an officialGrade can't be changed
// or cleared, and a drilled task can't turn into a scored one
export function protectScored(stored, incoming) {
  if (!stored) {
    if (incoming.officialGrade && !(typeof incoming.officialGrade === 'object' && Number.isFinite(Number(incoming.officialGrade.points)))) delete incoming.officialGrade
    return incoming
  }
  if (stored.officialGrade) {
    incoming.officialGrade = stored.officialGrade
    const gid = stored.officialGrade.gradingId
    const official = (stored.gradings || []).find((g) => gid && g.id === gid)
    const list = Array.isArray(incoming.gradings) ? incoming.gradings : []
    if (official && !list.some((g) => g.id === gid)) incoming.gradings = [official, ...list].sort((a, b) => String(a.at).localeCompare(String(b.at)))
  } else delete incoming.officialGrade
  if (incoming.gradingMode === 'scored' && stored.gradingMode !== 'scored' && (stored.gradings || []).length) incoming.gradingMode = stored.gradingMode || 'drill'
  return incoming
}

// the score that counts: the official one for a scored task, the latest grading otherwise
export function countingScore(task) {
  if (task.officialGrade) return { points: task.officialGrade.points, max: task.officialGrade.max_points, official: true }
  const last = (task.gradings || []).at(-1)
  return last ? { points: last.result.points, max: last.result.max_points, official: false } : null
}

// the best practice grading (every grading but the official one)
export function bestPractice(task) {
  const gid = task.officialGrade?.gradingId
  let best = null
  for (const g of task.gradings || []) {
    if ((gid && g.id === gid) || g.official) continue
    if (!best || g.result.points / (g.result.max_points || 1) > best.points / (best.max || 1)) best = { points: g.result.points, max: g.result.max_points }
  }
  return best
}
