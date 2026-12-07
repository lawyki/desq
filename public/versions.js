// Version history of a task (docs/roadmap-sets-polish-lean.md, B2): the editable fields as they were saved, the last
// 50 per task. The same rules for the Worker (R2 history/<taskId>/<key>.json), the local server
// (data/history/<taskId>/<key>.json) and a signed-out visitor's browser (IndexedDB "history").
//
// A version: { taskId, key, at, savedAt, via, title, fields }
//   key      the time of its first save, as a safe file name that sorts by time (2026-12-07T10-15-30-123Z)
//   at       that time (ISO); savedAt: its last save. Saves while typing go into one version for 5 minutes.
//   via      'edit' (typed in Desq), 'drive' (an edit made in Google Drive), 'restore', 'import',
//            'earlier' (the task as it was before its history began)
// The newest version always holds the task as it is now; restoring one applies its fields and makes a new version.

export const KEEP = 50
export const MERGE_MS = 5 * 60 * 1000
export const FIELDS = ['title', 'subject', 'source', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'guidelines', 'answerHtml', 'answerText', 'parts']
const PART_FIELDS = ['id', 'label', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'answerHtml', 'answerText']
export const VIA = ['edit', 'drive', 'restore', 'import', 'earlier']
export const VIA_LABEL = { edit: 'Edited in Desq', drive: 'Edited in Google Drive', restore: 'Restored', import: 'Imported', earlier: 'Before the history began' }

// the editable fields of a task, always in the same order (so equal tasks give equal JSON)
export function fieldsOf(task) {
  const out = {}
  for (const k of FIELDS) {
    if (k === 'parts') {
      out.parts = task.parts?.length ? task.parts.map((p) => Object.fromEntries(PART_FIELDS.map((f) => [f, p[f] ?? (f === 'maxPoints' ? 0 : '')]))) : null
    } else if (k === 'maxPoints') out.maxPoints = task.maxPoints ?? null
    else out[k] = task[k] ?? ''
  }
  return out
}

export async function fieldsHash(fields) {
  const bytes = new TextEncoder().encode(JSON.stringify(fields))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
}

export const versionKey = (iso) => iso.replace(/[:.]/g, '-')
export const KEY_RE = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/
export const keyToIso = (key) => key.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, 'T$1:$2:$3.$4Z')

// What a save does to the history. latest: the newest stored version ({ key, at, via, hash }) or null.
// prev: the task before this save (its fields go in first as 'earlier' when the task has no history yet).
// Returns the versions to write ({ key, at, savedAt, via, hash, fields, title }) and whether the last one replaces
// the newest stored version (merge).
export async function planSave({ latest, prev, task, via = 'edit', now = Date.now() }) {
  if (!VIA.includes(via)) via = 'edit'
  const fields = fieldsOf(task)
  const hash = await fieldsHash(fields)
  if (latest && latest.hash === hash) return { writes: [], merge: false }
  const nowIso = new Date(now).toISOString()
  if (latest && via === 'edit' && latest.via === 'edit' && now - Date.parse(latest.at) < MERGE_MS && now >= Date.parse(latest.at)) {
    return { writes: [{ key: latest.key, at: latest.at, savedAt: nowIso, via, hash, fields, title: task.title || '' }], merge: true }
  }
  const writes = []
  let at = nowIso
  if (!latest && prev) {
    const pf = fieldsOf(prev)
    const ph = await fieldsHash(pf)
    if (ph !== hash) {
      let pat = prev.updatedAt && Date.parse(prev.updatedAt) < now ? new Date(Date.parse(prev.updatedAt)).toISOString() : new Date(now - 1).toISOString()
      writes.push({ key: versionKey(pat), at: pat, savedAt: pat, via: 'earlier', hash: ph, fields: pf, title: prev.title || '' })
    }
  }
  // two saves in the same millisecond: the new one comes after
  const last = writes.at(-1)?.at || latest?.at
  if (last && Date.parse(at) <= Date.parse(last)) at = new Date(Date.parse(last) + 1).toISOString()
  writes.push({ key: versionKey(at), at, savedAt: nowIso, via, hash, fields, title: task.title || '' })
  return { writes, merge: false }
}

// keys of the versions to drop so that KEEP remain (oldest first); keys: every stored key, any order
export function pruneKeys(keys, keep = KEEP) {
  const sorted = [...keys].sort()
  return sorted.slice(0, Math.max(0, sorted.length - keep))
}

// ---------------------------------------------------------------- word diff for the preview
// [[op, text]] with op '=' (same), '-' (only in a), '+' (only in b). Whole words and the spaces between them.
export function diffWords(a, b, limit = 4_000_000) {
  const A = String(a || '').match(/\s+|[^\s]+/g) || []
  const B = String(b || '').match(/\s+|[^\s]+/g) || []
  let pre = 0
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++
  let suf = 0
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++
  const a2 = A.slice(pre, A.length - suf)
  const b2 = B.slice(pre, B.length - suf)
  const out = []
  const push = (op, s) => {
    if (!s) return
    if (out.length && out.at(-1)[0] === op) out.at(-1)[1] += s
    else out.push([op, s])
  }
  push('=', A.slice(0, pre).join(''))
  const n = a2.length
  const m = b2.length
  if (n * m > limit) {
    push('-', a2.join(''))
    push('+', b2.join(''))
  } else if (n && m) {
    // longest common subsequence, from the end so the walk goes forward
    const w = m + 1
    const L = new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        L[i * w + j] = a2[i] === b2[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (a2[i] === b2[j]) {
        push('=', a2[i])
        i++
        j++
      } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) push('-', a2[i++])
      else push('+', b2[j++])
    }
    while (i < n) push('-', a2[i++])
    while (j < m) push('+', b2[j++])
  } else {
    push('-', a2.join(''))
    push('+', b2.join(''))
  }
  push('=', A.slice(A.length - suf).join(''))
  return out
}

// Which fields differ between two versions' fields, as readable text (toText turns the HTML of a statement or an
// answer into text with the formulas in LaTeX). Returns [{ label, a, b }] in the order of the task.
export function changedText(fa, fb, toText) {
  const out = []
  const plain = (v) => String(v ?? '')
  const add = (label, a, b) => {
    if (a !== b) out.push({ label, a, b })
  }
  add('Title', plain(fa.title), plain(fb.title))
  add('Subject', plain(fa.subject), plain(fb.subject))
  add('Source', plain(fa.source), plain(fb.source))
  add('Max points', plain(fa.maxPoints), plain(fb.maxPoints))
  add('Statement (EN)', toText(fa.promptHtml), toText(fb.promptHtml))
  add('Statement (FI)', toText(fa.promptHtmlFi), toText(fb.promptHtmlFi))
  add('Marking guidelines', plain(fa.guidelines), plain(fb.guidelines))
  add('Answer', toText(fa.answerHtml), toText(fb.answerHtml))
  const pa = fa.parts || []
  const pb = fb.parts || []
  const labels = (ps) => ps.map((p) => `${p.label} (${p.maxPoints} p)`).join(', ')
  add('Parts', labels(pa), labels(pb))
  for (const p of pb) {
    const q = pa.find((x) => x.id === p.id) || { promptHtml: '', promptHtmlFi: '', answerHtml: '' }
    add(`${p.label} statement (EN)`, toText(q.promptHtml), toText(p.promptHtml))
    add(`${p.label} statement (FI)`, toText(q.promptHtmlFi), toText(p.promptHtmlFi))
    add(`${p.label} answer`, toText(q.answerHtml), toText(p.answerHtml))
  }
  for (const q of pa) {
    if (pb.some((p) => p.id === q.id)) continue
    add(`${q.label} statement (EN)`, toText(q.promptHtml), '')
    add(`${q.label} answer`, toText(q.answerHtml), '')
  }
  return out
}
