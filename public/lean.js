// Lean proof checking (part C): the rules every copy of Desq shares, with no network and no Lean in here.
// The Worker (cloud/worker.js), the local server (server/index.js) and the page (app.js) import it.
//
// How a run works (server/leanflow.mjs does the Claude calls):
//   1. Claude turns the task statement into a theorem header, `theorem desq_task ... : <claim>`. When the task asks
//      for an answer (solve, find, compute), the header holds the placeholder ANSWER instead of the answer, so the
//      statement the student approves never gives the answer away. The student approves it (lean.approvedAt).
//   2. Claude turns the student's steps into proof lines, each tagged with the number of the student step it came
//      from, and writes the student's final answer as a Lean term when the header has ANSWER.
//   3. assemble() builds the Lean file, safetyProblems() rejects anything that could cheat, Lean checks it, and
//      mapResults() turns Lean's messages back into one result per student step.

export const THEOREM = 'desq_task'
export const PLACEHOLDER = 'ANSWER'
// the fixed start of every file: kept out of the safety check because it is ours, not generated
export const PREAMBLE = ['set_option maxHeartbeats 400000', 'set_option linter.unusedVariables false', 'open Real', ''].join('\n')

// ---------------------------------------------------------------- reading Lean source
// Lean code with comments and string literals blanked out (same length, newlines kept), so the safety check only
// sees code and the positions stay the same.
export function codeOnly(src) {
  const s = String(src || '')
  let out = ''
  let i = 0
  let depth = 0 // nested /- -/ comments
  while (i < s.length) {
    const c = s[i]
    const two = s.slice(i, i + 2)
    if (depth > 0) {
      if (two === '/-') {
        depth++
        out += '  '
        i += 2
      } else if (two === '-/') {
        depth--
        out += '  '
        i += 2
      } else {
        out += c === '\n' ? '\n' : ' '
        i++
      }
    } else if (two === '/-') {
      depth = 1
      out += '  '
      i += 2
    } else if (two === '--') {
      while (i < s.length && s[i] !== '\n') {
        out += ' '
        i++
      }
    } else if (c === '"') {
      out += ' '
      i++
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\') {
          out += ' '
          i++
        }
        if (i < s.length) out += s[i] === '\n' ? '\n' : ' '
        i++
      }
      if (i < s.length) {
        out += ' '
        i++
      }
    } else {
      out += c
      i++
    }
  }
  return out
}

// What generated Lean may not contain. Some can prove anything (sorry, axioms, native_decide); the rest could
// change what the approved statement means without changing a byte of it (notation, instances, definitions, open,
// options) or run code (#eval, IO, meta-programming). Helper lemmas are fine: they are proved like everything else.
const FORBIDDEN_WORDS = [
  'sorry', 'admit', 'axiom', 'axioms', 'native_decide', 'unsafe', 'implemented_by', 'extern', 'IO', 'opaque',
  'run_cmd', 'run_tac', 'run_elab', 'elab', 'elab_rules', 'macro', 'macro_rules', 'syntax', 'notation', 'infix', 'infixl', 'infixr',
  'prefix', 'postfix', 'instance', 'def', 'abbrev', 'structure', 'class', 'inductive', 'attribute', 'local', 'scoped',
  'open', 'namespace', 'section', 'variable', 'universe', 'set_option', 'import', 'initialize', 'builtin_initialize',
  'export', 'mutual', 'ofReduceBool', 'ofNat_decide', 'decide_eq_true_eq_unsafe', 'Lean', 'Elab', 'Meta', 'TacticM', 'CoreM', 'MetaM',
  // more ways to run code while a file is checked, or to read files
  'run_meta', 'by_elab', 'simproc', 'simproc_decl', 'dsimproc', 'notation3', 'include_str', 'declare_syntax_cat', 'binder_predicate',
  'deriving', 'unsafeCast', 'dbg_trace', 'dbgTrace', 'panic',
]
const FORBIDDEN_RE = new RegExp(`(?<![\\w.'])(${FORBIDDEN_WORDS.join('|')})(?![\\w'])`)
// namespaces that reach the system or Lean's own machinery, however they are written (_root_.IO, Lean.Elab ...)
const FORBIDDEN_NAMESPACE_RE = /(?<![\w'])(_root_|IO|Lean|Elab|Meta|System|Process|FS|TacticM|CoreM|MetaM|TermElabM|CommandElabM)(?![\w'])/

// [{ text, line }] for each problem; [] when the code is fine
export function safetyProblems(src) {
  const code = codeOnly(src)
  const problems = []
  const lines = code.split('\n')
  lines.forEach((l, i) => {
    const w = FORBIDDEN_RE.exec(l) || FORBIDDEN_NAMESPACE_RE.exec(l)
    if (w) problems.push({ line: i + 1, text: `“${w[1]}” is not allowed in a checked proof.` })
    if (/#[A-Za-z_]/.test(l)) problems.push({ line: i + 1, text: 'Commands such as #eval or #print are not allowed.' })
    if (/@\[/.test(l)) problems.push({ line: i + 1, text: 'Attributes (@[...]) are not allowed.' })
  })
  // declarations: only lemmas and theorems (helpers and the task's own theorem)
  const decls = [...code.matchAll(/(?<![\w.'])(theorem|lemma|example)\s+([^\s:(\[{]+)?/g)]
  const main = decls.filter((d) => d[2] === THEOREM)
  if (main.length !== 1) problems.push({ line: null, text: `The file must hold exactly one theorem ${THEOREM}.` })
  return problems
}

// the theorem header must be exactly the approved one (with the student's answer in place of ANSWER)
export function statementWithAnswer(template, answer) {
  const t = String(template || '')
  if (!t.includes(PLACEHOLDER)) return t
  return t.replace(PLACEHOLDER, `(${String(answer || '').trim()})`)
}

// The student's final answer as a Lean term: a plain value or set (numbers, intervals, finite sets, unions), never
// something that restates the condition (a set-builder {x | ...}, a function, a quantifier), which would make the
// theorem true whatever the student answered.
export function answerProblems(answer, answerType) {
  const a = String(answer || '').trim()
  if (!a) return ['Lean needs your final answer, and none was found in the steps.']
  const out = []
  if (a.length > 400) out.push('The final answer is too long to check.')
  if (/(?<![\w.'])(fun|let|if|then|else|match|with|by|sorry|setOf|sInf|sSup|iInf|iSup|Classical|choose|Exists|range|image|preimage|ANSWER|desq_task)(?![\w'])|[λ∀∃⨅⨆↦]|=>|:=/.test(codeOnly(a))) {
    out.push('The final answer must be a value or a set written out, not a description of it.')
  }
  if (/\{[^{}]*(\||:)[^{}]*\}/.test(a)) out.push('The final answer must list its values, not describe them with {x | ...}.')
  const code = codeOnly(a)
  if (FORBIDDEN_RE.test(code) || /#[A-Za-z_]|@\[/.test(code)) out.push('The final answer contains something that is not allowed.')
  return out
}

// ---------------------------------------------------------------- the student's steps
// answer items (app.js extractItems: text, math, image, br) -> numbered steps, one per formula, with the words
// written before it (⇔, "so", "squaring both sides", ...) since they say what kind of step it is
export function studentSteps(items) {
  const steps = []
  let words = ''
  for (const it of items || []) {
    if (it.kind === 'math' && String(it.value || '').trim()) {
      steps.push({ n: steps.length + 1, latex: String(it.value).slice(0, 2000), before: words.replace(/\s+/g, ' ').trim().slice(-300) })
      words = ''
    } else if (it.kind === 'text') words += ' ' + String(it.value || '')
    else if (it.kind === 'br') words += ' '
  }
  const tail = words.replace(/\s+/g, ' ').trim()
  return { steps: steps.slice(0, 120), after: tail.slice(0, 600) }
}

export function itemsText(items) {
  let out = ''
  for (const it of items || []) {
    if (it.kind === 'math') out += ` $${it.value}$ `
    else if (it.kind === 'text') out += it.value
    else if (it.kind === 'br') out += '\n'
    else if (it.kind === 'image') out += ' [image] '
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

// a short fingerprint of the steps, so a Lean result is only shown to the grader while the answer is unchanged
export function stepsKey(steps) {
  const s = JSON.stringify((steps || []).map((x) => [x.latex, x.before]))
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0') + ':' + (steps || []).length
}

// ---------------------------------------------------------------- the Lean file
const cleanLine = (code) => String(code ?? '').replace(/\t/g, '  ').replace(/\s+$/, '').replace(/\n/g, ' ')

// lines: [{ code, step }] with indentation relative to the proof (step: the student step number, 0 for the lines
// that close the goal at the end, null for structure such as intro or a case bullet). helpers: [{ code, step }]
// lemma lines put before the theorem (only in the second try). Returns the file without the preamble and, for each
// of its lines, what it belongs to.
export function assemble({ statement, lines = [], helpers = [] }) {
  const out = []
  const map = []
  for (const h of helpers) {
    out.push(cleanLine(h.code))
    map.push({ kind: 'helper', step: h.step ?? null })
  }
  if (helpers.length) {
    out.push('')
    map.push({ kind: 'blank' })
  }
  const header = String(statement).split('\n')
  header.forEach((l, i) => {
    out.push(i === header.length - 1 ? `${l} := by` : l)
    map.push({ kind: 'header' })
  })
  let last = null
  for (const l of lines) {
    const code = cleanLine(l.code)
    if (!code.trim()) continue
    const step = Number.isInteger(l.step) ? l.step : null
    const tag = step > 0 ? `  -- step ${step}` : step === 0 ? '  -- conclusion' : ''
    out.push('  ' + code + tag)
    if (step != null) last = step
    map.push({ kind: 'line', step, owner: step ?? last, help: Boolean(l.help) })
  }
  if (!lines.some((l) => cleanLine(l.code).trim())) {
    out.push('  skip')
    map.push({ kind: 'line', step: null, owner: null })
  }
  return { source: out.join('\n'), map }
}

export const withPreamble = (source) => PREAMBLE + '\n' + source

// A theorem statement that may be approved and run: the one header "theorem desq_task ... : ..." with no body, no
// second command and nothing the safety rules forbid. Statements are written by the server; this is checked again
// whenever one comes back (from a browser, an import, a stored task), so a statement made elsewhere cannot run.
// Returns '' or what is wrong.
export function statementProblem(statement) {
  const s = String(statement ?? '')
  if (!new RegExp(`^theorem ${THEOREM}[\\s(:{\\[]`).test(s)) return `The statement must start with "theorem ${THEOREM}".`
  if (s.length > 2000) return 'The statement is too long.'
  if (s.split(PLACEHOLDER).length > 2) return `${PLACEHOLDER} may appear only once.`
  const code = codeOnly(s)
  if (code.includes(':=')) return 'The statement must not have a body.'
  if (/(?<![\w.'])(theorem|lemma|example)(?![\w'])/.test(code.slice('theorem'.length))) return 'The statement must be one theorem.'
  const bad = safetyProblems(`${s} := by\n  skip`)
  return bad.length ? bad[0].text : ''
}

// the safety rule "the theorem statement must be byte-identical to the approved one": exactly one copy of the
// approved header (with the answer filled in), followed by the proof
export function statementIntact(source, statement) {
  const s = String(source || '')
  const at = s.indexOf(statement + ' := by')
  return at >= 0 && s.indexOf(statement + ' := by', at + 1) < 0 && (at === 0 || s[at - 1] === '\n')
}
export const preambleLines = () => PREAMBLE.split('\n').length

// the claim a proof line states: "have h3 : x = 2 := by linarith" -> "x = 2"; "_ = 3 * x := by ring" -> "_ = 3 * x"
export function lineClaim(code) {
  const c = codeOnly(String(code || ''))
  const at = c.indexOf(':=')
  const head = (at >= 0 ? String(code).slice(0, at) : String(code)).trim()
  const have = /^(?:·\s*)?(?:have|show|suffices|obtain)\s+(?:[^\s:]+\s*)?(?:\([^)]*\)\s*)*:\s*([\s\S]+)$/.exec(head)
  if (have) return have[1].trim()
  if (/^(?:·\s*)?(?:calc\s+)?_?\s*[^:]*\s(=|<|>|≤|≥|≠|↔|→)\s/.test(head) && at >= 0) return head.replace(/^(?:·\s*)?calc\s+/, '').trim()
  return null
}

// Lean's way of writing maths, a little closer to the student's: x ^ 2 -> x², * -> ·, ↔ -> ⇔, casts dropped
export function readableLean(s) {
  return String(s || '')
    .replace(/\(\s*([^()]+?)\s*:\s*[ℝℕℤℚℂ]\s*\)/g, '$1')
    .replace(/↑/g, '')
    .replace(/Real\.sqrt\s+/g, '√')
    .replace(/Real\.pi|π/g, 'π')
    .replace(/Real\.(exp|log|sin|cos|tan)\b/g, '$1')
    .replace(/\s*\^\s*2(?![\d.])/g, '²')
    .replace(/\s*\^\s*3(?![\d.])/g, '³')
    .replace(/\s*\^\s*/g, '^')
    .replace(/\s\*\s/g, ' · ')
    .replace(/↔/g, '⇔')
    .replace(/(?<![<>=])→/g, '⇒')
    .replace(/\s+/g, ' ')
    .trim()
}

// the goal part of a Lean message: the lines after the last "⊢", with the hypotheses Lean listed before it
export function readGoal(text) {
  const t = String(text || '')
  const i = t.lastIndexOf('⊢')
  if (i < 0) return null
  const goal = t.slice(i + 1).split('\n')[0].trim()
  const before = t.slice(0, i).split('\n')
  const hyps = []
  for (let k = before.length - 1; k >= 0; k--) {
    const m = /^\s*([^\s:]+(?:\s+[^\s:]+)*)\s:\s(.+)$/.exec(before[k])
    if (!m || /failed|error|case /.test(before[k])) break
    hyps.unshift({ name: m[1], type: m[2].trim() })
  }
  return { goal, hyps }
}

// ---------------------------------------------------------------- Lean's answer -> one result per student step
// steps: studentSteps().steps; map: assemble().map; check: the checker's answer { ok, messages, sorries, axioms };
// skipped: [{ step, reason }] (not formalised); lines: the proof lines (for the claims); explain: { [step]: text }
// from the second Claude pass. Status per step: ok (proved), help (proved after a stronger tactic, labelled so),
// fail (not proved), none (not formalised: plain text, or too far for the tactics).
export function mapResults({ steps, map, check, skipped = [], lines = [], explain = {}, helped = [] }) {
  const offset = preambleLines()
  const byStep = new Map()
  const conclusion = []
  const other = []
  // a line Lean could not read stops it reading the rest of the proof: those steps were never checked, so they must
  // not look proved
  let unreadFrom = Infinity
  let unreadStep = null
  for (const m of check.messages || []) {
    if (m.severity !== 'error' || m.line == null || !/^unexpected |^expected |unterminated/.test(m.text)) continue
    const k = m.line - offset - 1
    if (k < unreadFrom) {
      unreadFrom = k
      unreadStep = map[k]?.owner ?? null
    }
  }
  for (const m of check.messages || []) {
    if (m.severity !== 'error') continue
    const k = m.line != null ? m.line - offset - 1 : -1
    const info = k >= 0 ? map[k] : null
    if (k >= unreadFrom) continue
    if (info?.kind === 'line' && info.owner > 0) {
      if (!byStep.has(info.owner)) byStep.set(info.owner, [])
      byStep.get(info.owner).push({ ...m, info })
    } else if (info?.kind === 'header' || (info?.kind === 'line' && info.owner === 0)) conclusion.push(m)
    else other.push(m)
  }
  const firstLine = new Map()
  map.forEach((x, k) => {
    if (x.kind === 'line' && x.step > 0 && !firstLine.has(x.step)) firstLine.set(x.step, k)
  })
  const linesOf = new Map()
  for (const l of lines) if (Number.isInteger(l.step) && l.step > 0) (linesOf.get(l.step) || linesOf.set(l.step, []).get(l.step)).push(l)
  const skip = new Map(skipped.map((s) => [Number(s.step), String(s.reason || '')]))
  const results = steps.map((s) => {
    if (unreadFrom < Infinity && (s.n === unreadStep || (firstLine.has(s.n) && firstLine.get(s.n) > unreadFrom))) {
      return { n: s.n, latex: s.latex, status: 'none', note: s.n === unreadStep ? 'Lean could not read the translation of this step.' : 'Not checked: Lean stopped reading at an earlier step.' }
    }
    const errs = byStep.get(s.n)
    const own = linesOf.get(s.n) || []
    if (errs?.length) {
      const first = errs[0]
      const claimLine = own.find((l) => lineClaim(l.code)) || own[0]
      const g = readGoal(first.text)
      return {
        n: s.n,
        latex: s.latex,
        status: 'fail',
        claim: claimLine ? readableLean(lineClaim(claimLine.code) || claimLine.code) : null,
        goal: g && g.goal !== 'False' ? readableLean(g.goal) : null, // linarith's "⊢ False" says nothing
        hyps: g ? g.hyps.map((h) => `${h.name} : ${readableLean(h.type)}`).slice(-8) : [],
        message: first.text.slice(0, 1500),
        explanation: explain[s.n] || '',
      }
    }
    if (own.length) return { n: s.n, latex: s.latex, status: helped.includes(s.n) ? 'help' : 'ok', claim: readableLean(lineClaim(own[0].code) || '') || null }
    return { n: s.n, latex: s.latex, status: 'none', note: skip.get(s.n) || 'Not formalised.' }
  })
  const findings = []
  if (unreadFrom < Infinity && unreadStep == null) findings.push({ kind: 'other', step: null, text: 'Lean could not read part of the translated proof, so the steps after it were not checked.' })
  if (conclusion.length && unreadFrom === Infinity) {
    const g = readGoal(conclusion[0].text)
    findings.push({
      kind: 'conclusion',
      step: steps.length ? steps[steps.length - 1].n : null,
      text: explain[0] || 'The steps do not reach the claim: something is missing at the end (a case, a condition or the final conclusion).',
      goal: g && g.goal !== 'False' ? readableLean(g.goal) : null,
      message: conclusion[0].text.slice(0, 1500),
    })
  }
  for (const m of other.slice(0, 3)) findings.push({ kind: 'other', step: null, text: 'Lean found a problem outside the steps.', message: m.text.slice(0, 800) })
  if (check.timeout) findings.push({ kind: 'timeout', step: null, text: 'Lean ran out of time on this proof.' })
  if (check.memory) findings.push({ kind: 'timeout', step: null, text: 'Lean ran out of memory on this proof.' })
  if (check.error && !check.timeout && !check.memory) findings.push({ kind: 'other', step: null, text: check.error })
  if (Array.isArray(check.axioms) && check.axioms.some((a) => !['propext', 'Classical.choice', 'Quot.sound', 'sorryAx'].includes(a))) {
    findings.push({ kind: 'other', step: null, text: `The proof used axioms Lean does not accept here: ${check.axioms.join(', ')}.` })
  }
  const errors = (check.messages || []).filter((m) => m.severity === 'error').length
  const proved = Boolean(check.ok) && !errors && !check.sorries
  return { results, findings, proved, ok: proved && !results.some((r) => r.status === 'help') }
}

export function counts(results = []) {
  const c = { ok: 0, help: 0, fail: 0, none: 0 }
  for (const r of results) if (r.status in c) c[r.status]++
  return c
}

// ---------------------------------------------------------------- for the grader
// A short summary of the last Lean run for the grading prompt, or '' when there is none or the answer changed since.
export function leanSummary(lean, steps) {
  const run = lean?.lastRun
  if (!run || !Array.isArray(run.results)) return ''
  if (steps && run.stepsKey && run.stepsKey !== stepsKey(steps)) return ''
  if (run.unsuitable) return ''
  const c = counts(run.results)
  const head = `Lean 4 + Mathlib checked the formal skeleton of the answer against the statement the student approved (${run.statement.slice(0, 400)}). ${
    run.proved ? (run.ok ? 'The whole theorem was proved from the student\'s steps.' : 'The theorem was proved, but some steps only with a stronger tactic than the student\'s reasoning.') : 'The theorem was NOT proved from the student\'s steps.'
  } Steps: ${c.ok} proved, ${c.help} proved with help, ${c.fail} not proved, ${c.none} not formalised.`
  const rows = run.results
    .filter((r) => r.status !== 'ok')
    .slice(0, 12)
    .map((r) => `- step ${r.n} $${String(r.latex).slice(0, 160)}$: ${r.status === 'fail' ? `not proved${r.claim ? ` (Lean could not show ${r.claim})` : ''}${r.explanation ? `: ${r.explanation}` : ''}` : r.status === 'help' ? 'proved only with a stronger tactic' : `not formalised (${r.note || 'plain text'})`}`)
  const finds = (run.findings || []).slice(0, 4).map((f) => `- ${f.text}`)
  return [head, ...rows, ...finds, 'A step Lean did not formalise is not wrong because of that; judge it yourself. Lean results are evidence, the grade stays yours.'].join('\n').slice(0, 3500)
}
