// The Claude half of Lean proof checking (part C): turn a task statement into a Lean theorem, turn a student's steps
// into a Lean proof of it, and, when Lean rejects a step, tell a real gap from a tactic that was too weak.
// Shared by the Worker (cloud/worker.js) and the local server (server/index.js); the Lean checker itself is passed in
// as `check(source)` (the LeanCompute container, or LEAN_URL locally). The rules (safety, the file, the mapping back
// to the student's steps) are in public/lean.js.
//
// Answers come as JSON that follows a schema (output_config.format): current models refuse a forced tool call.
import * as L from '../public/lean.js'

const DEFAULT_MODEL = 'claude-opus-5-5'

async function askJson({ system, content, schema, apiKey, model, baseUrl, fetchImpl = fetch, effort = 'high', maxTokens = 32000 }) {
  if (!apiKey) throw new Error('No ANTHROPIC_API_KEY: Lean checking is off.')
  const res = await fetchImpl(`${baseUrl || 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: model || DEFAULT_MODEL,
      max_tokens: maxTokens,
      system,
      output_config: { effort, format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content }],
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`The Lean step failed (${res.status}): ${data?.error?.message || 'API error'}`)
  if (data.stop_reason === 'refusal') throw new Error('Claude declined to formalise this task.')
  if (data.stop_reason === 'max_tokens') throw new Error('The Lean translation was too long. Try a shorter answer or fewer steps.')
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('')
  try {
    return { out: JSON.parse(text), model: data.model, usage: data.usage }
  } catch {
    throw new Error('The Lean step returned an unreadable answer.')
  }
}

const languageName = (lang) => (lang === 'fi' ? 'Finnish' : 'English')
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false })
const str = { type: 'string' }

// ---------------------------------------------------------------- 1. the statement
const STATEMENT_SCHEMA = obj({
  suitable: { type: 'boolean' },
  reason: str,
  statement: str,
  readable: str,
  answerType: str,
})

const statementSystem = (lang) => `You formalise one mathematics task from Finnish upper secondary school (lukio, matriculation exam level, courses such as MAA02-MAA08) as a Lean 4 theorem statement using Mathlib. Lean will later check a student's worked answer against your statement, and the student approves the statement first, so it must say exactly what the task asks: no more, no less.

Rules for "statement":
- Exactly one declaration header and nothing else: \`theorem desq_task <binders> : <proposition>\`. No \`:=\`, no proof, no comments, no imports, no \`open\`, no \`set_option\`, no definitions. \`open Real\` is already active, so π and Real.sqrt, Real.log, Real.exp, Real.sin are available; write Real.sqrt x for a square root.
- Numbers are real (ℝ) unless the task is about integers or natural numbers. Write multiplication with * and powers with ^ (x ^ 2).
- Keep every condition of the task (x ≠ 1, n ≥ 1, a > 0 ...). Domain conditions that the task leaves implicit become hypotheses: a denominator is nonzero, the argument of a square root is ≥ 0, the argument of a logarithm is > 0.
- Never put the answer of the task into the statement when the task asks the student to find something (solve, find, compute, determine the largest...). Write the placeholder ANSWER exactly once where the answer goes, with its type, for example
  theorem desq_task : ∀ x : ℝ, x ^ 2 - 5 * x + 6 = 0 ↔ x ∈ (ANSWER : Set ℝ)
  theorem desq_task : ∀ x : ℝ, x ≠ 1 → ((x + 1) / (x - 1) ≥ 2 ↔ x ∈ (ANSWER : Set ℝ))
  theorem desq_task : IsLeast {y : ℝ | ∃ x : ℝ, y = x ^ 2 - 4 * x + 7} (ANSWER : ℝ)
  For an equation or inequality, use the form ∀ x, condition ↔ x ∈ (ANSWER : Set ℝ) so that both a lost solution and an extra one make the proof fail. For "show that", "prove" and "justify that" tasks the claim is given: no placeholder.
- When the task is one part of a task in parts, formalise only that part, using the shared introduction as context.

"suitable" is false when Lean and Mathlib cannot state the task faithfully: synthetic geometry (figures, constructions, angles in a drawing), word problems that need modelling first, probability or statistics from data, physics, tasks that depend on a figure or a table you do not have, or tasks that only ask for an explanation. Then give the reason in one sentence in ${languageName(lang)} and leave statement, readable and answerType empty.

"readable": the statement for the student, in ${languageName(lang)}, starting with "${lang === 'fi' ? 'Lean todistaa:' : 'Lean will prove:'}", in plain words with Unicode maths (x², √, ≤, ≠, ∈, ℝ, ⇔), no LaTeX and no Lean syntax. With a placeholder, call it "${lang === 'fi' ? 'vastauksesi' : 'your answer'}" (e.g. "for every real number x, x² − 5x + 6 = 0 exactly when x is in your answer set").

"answerType": the Lean type of ANSWER (Set ℝ, ℝ, ℕ ...) or "" when there is no placeholder.`

function statementPrompt({ taskText, partText, feedback, previous, errors }) {
  let s = `TASK STATEMENT:\n${taskText || '(empty)'}\n`
  if (partText) s += `\nTHE PART TO FORMALISE:\n${partText}\n`
  if (previous) s += `\nYOUR EARLIER STATEMENT:\n${previous}\n`
  if (errors) s += `\nLEAN COULD NOT READ IT:\n${errors}\nFix the statement so that Lean accepts it.\n`
  if (feedback) s += `\nTHE STUDENT SAYS THE EARLIER STATEMENT IS WRONG:\n${String(feedback).slice(0, 1500)}\nTake this into account, but stay faithful to the task.\n`
  return s
}

// Lean must accept the statement (with sorry for the proof and the placeholder) before the student sees it
async function statementErrors(statement, check) {
  const probe = statement.replace(L.PLACEHOLDER, 'sorry')
  const probs = L.safetyProblems(`${probe} := by\n  sorry`).filter((p) => !/sorry/.test(p.text))
  if (probs.length) return probs.map((p) => p.text).join('\n')
  const r = await check(L.withPreamble(`${probe} := by\n  sorry`))
  const errs = (r.messages || []).filter((m) => m.severity === 'error')
  if (r.timeout || r.error) return r.error || 'Lean timed out.'
  return errs.length ? errs.map((m) => m.text).join('\n').slice(0, 2000) : ''
}

export async function formaliseStatement({ taskText, partText, lang = 'en', feedback, previous, check, ...api }) {
  const ask = (extra) => askJson({ system: statementSystem(lang), content: statementPrompt({ taskText, partText, feedback, previous, ...extra }), schema: STATEMENT_SCHEMA, effort: 'high', ...api })
  let { out } = await ask({})
  for (let attempt = 0; attempt < 2 && out.suitable; attempt++) {
    const statement = cleanStatement(out.statement)
    const shapeError = statementShape(statement)
    const errors = shapeError || (await statementErrors(statement, check))
    if (!errors) return { suitable: true, statement, readable: String(out.readable || '').slice(0, 1200), answerType: statement.includes(L.PLACEHOLDER) ? String(out.answerType || '').slice(0, 60) : '' }
    if (attempt === 1) throw new Error(`Lean could not read the statement Claude wrote for this task. Try again, or describe what it should say.`)
    ;({ out } = await ask({ previous: statement, errors }))
  }
  return { suitable: false, reason: String(out.reason || 'Lean cannot state this task faithfully.').slice(0, 400) }
}

const cleanStatement = (s) => String(s || '').trim().replace(/\s*:=[\s\S]*$/, '').replace(/^```\w*\s*|```$/g, '').trim()
const statementShape = (s) => L.statementProblem(s)

// ---------------------------------------------------------------- 2. the answer
const LINE = obj({ code: str, step: { type: ['integer', 'null'] } })
const ANSWER_SCHEMA = obj({
  suitable: { type: 'boolean' },
  reason: str,
  answer: str,
  answerReadable: str,
  lines: { type: 'array', items: LINE },
  skipped: { type: 'array', items: obj({ step: { type: 'integer' }, reason: str }) },
})

const answerSystem = (lang) => `You translate a student's worked answer into a Lean 4 proof (Mathlib) of a theorem the student has approved, so that Lean can check each step the student wrote. You are a faithful translator, not a tutor: a wrong step must stay wrong so that Lean can find it.

You get the approved theorem statement, the task, and the student's steps, numbered. Each step is one formula, with the words the student wrote before it (⇔, ⇒, "so", "squaring both sides", "Vastaus" ...).

Write "lines", the tactic proof that comes after \`:= by\`:
- One Lean step per student step, in the student's order. Each line carries "step": the number of the student step it comes from. A student step may need a few lines (all tagged with its number). Lines that only give structure (intro, constructor, a case bullet, rintro) have step null. When step 1 only restates the task's equation or inequality, tag the line that brings it in (usually the intro) with step 1. The lines at the end that close the theorem from the student's steps have step 0.
- How steps connect: words like ⇔, "eli", "i.e." or a plain list of lines in a solution claim equivalence with the previous step: write \`have hN : (step N-1) ↔ (step N) := by <tactic>\`, so that a step that is not an equivalence (squaring both sides without a sign condition, dividing by an expression that can be zero, cancelling a factor) fails at that very step. ⇒, "so", "joten", "siis" claim only an implication: \`have hN : (step N-1) → (step N) := by <tactic>\`. In a calculation (a = b = c or a chain of inequalities) use calc with one line per student step. For a proof task, a step is a fact that follows from the earlier ones: \`have hN : <fact> := by <tactic>\`.
- Close each step with one short standard tactic: ring_nf, field_simp, norm_num, linarith, nlinarith, positivity, simp, omega, decide, or a direct term. constructor / intro / rcases inside a step's ↔ are fine. Give nlinarith or linarith hints only from facts the student wrote or standard facts (sq_nonneg, mul_pos, Real.sq_sqrt with its condition, Real.sqrt_nonneg).
- Never add a step, a condition, a case or a check the student did not write. Never repair the student's reasoning. If the student's final answer misses a solution or has an extra one, the closing lines will fail: that is correct.
- Never write sorry, admit, native_decide, decide := true, axiom, set_option, def, instance, notation, open, attributes, #-commands, or a second theorem. Do not restate the theorem.
- Indentation: top-level lines start with no spaces; inside a · bullet or a nested tactic block add two spaces per level.
- A step that is only words, refers to a graph or picture, or cannot be translated faithfully goes in "skipped" with a short reason (${languageName(lang)}), and later steps continue without it.

"answer": only when the statement contains ANSWER: the student's final answer, as written by them, as a Lean term of the given type: {2, 3}, ∅, Set.Ioo 1 4, Set.Iic (-2) ∪ Set.Ioi 1, (7 : ℝ) ... Never a set-builder {x | ...} or anything that restates the condition. Otherwise "". "answerReadable": that answer in Unicode maths, as the student would read it ("x = 2 or x = 3", "1 < x < 4"), or "".

"suitable" is false only when the answer has no formal steps at all (only words or pictures); then "reason" (${languageName(lang)}) says why and lines is empty.`

function stepsBlock(steps, after) {
  return (
    steps.map((s) => `${s.n}. ${s.before ? `[${s.before}] ` : ''}$${s.latex}$`).join('\n') + (after ? `\n[after the last formula: ${after}]` : '')
  )
}

function answerPrompt({ statement, answerType, taskText, partText, steps, after, answerText }) {
  return `APPROVED THEOREM STATEMENT:\n${statement}\n${answerType ? `(ANSWER has type ${answerType})\n` : ''}\nTASK:\n${taskText || '(empty)'}\n${partText ? `\nTHIS PART:\n${partText}\n` : ''}\nTHE STUDENT'S STEPS:\n${stepsBlock(steps, after)}\n\nTHE WHOLE ANSWER AS WRITTEN (for context):\n${String(answerText || '').slice(0, 12000)}`
}

// ---------------------------------------------------------------- 3. a failed step: a real gap, or a weak tactic?
const EXPLAIN_SCHEMA = obj({
  steps: {
    type: 'array',
    items: obj({ step: { type: 'integer' }, verdict: { type: 'string', enum: ['gap', 'tactic'] }, explanation: str, lines: { type: 'array', items: str } }),
  },
  helpers: { type: 'array', items: str },
})

const explainSystem = (lang) => `Lean rejected some steps of a student's answer that you translated into Lean. For each failed step decide honestly:
- "gap": the step does not follow from the earlier steps and the hypotheses: a lost or extra solution, squaring or dividing without the condition that makes it valid, a missing case, a sign error, a wrong direction of implication, a calculation error, or the steps not reaching the claim.
- "tactic": the step is mathematically correct and follows from what came before, but the tactic was too weak. Then give "lines": new lines for that step only, proving the very same claim (copy the claim text exactly; only the part after := may change), indented like the original, optionally using helper lemmas you put in "helpers" (each item one line of a \`lemma\` declaration with its own proof; the same rules: no sorry, axiom, native_decide, def, instance, notation, open, set_option, attributes). For "gap" leave lines empty.
Step 0 means the closing lines (the steps did not reach the theorem).

"explanation": one or two sentences for the student in ${languageName(lang)}, concrete and kind, with Unicode maths, saying what is missing or wrong (for example "x = −3 also satisfies x² = 9, so this step loses a solution: write x = ±3." or "Squaring both sides is only an implication: check the candidates in the original equation."). For "tactic", say that the step is fine and Lean only needed more help. No Lean syntax.`

function explainPrompt({ statement, steps, source, failures }) {
  return `THEOREM:\n${statement}\n\nTHE STUDENT'S STEPS:\n${stepsBlock(steps)}\n\nTHE LEAN PROOF (each line tagged with its student step):\n${source}\n\nTHE FAILED STEPS AND LEAN'S MESSAGES:\n${failures.map((f) => `step ${f.step}:\n${f.message}`).join('\n\n')}`
}

// ---------------------------------------------------------------- one whole run
// lean: the stored { statement, answerType, approvedAt }; steps/after/answerText from public/lean.js studentSteps.
// check(source) -> the checker's answer. Returns the record stored as lean.lastRun.
export async function runLean({ lean, taskText, partText, steps, after, answerText, lang = 'en', check, versions = {}, ...api }) {
  const at = new Date().toISOString()
  const base = { at, statement: lean.statement, stepsKey: L.stepsKey(steps), leanVersion: versions.lean || '', mathlibRev: versions.mathlib || '' }
  if (!steps.length) return { ...base, unsuitable: true, reason: lang === 'fi' ? 'Vastauksessa ei ole kaavoja, joita Lean voisi tarkistaa.' : 'The answer has no formulas for Lean to check.', results: [], findings: [], proved: false, ok: false }

  const { out } = await askJson({ system: answerSystem(lang), content: answerPrompt({ statement: lean.statement, answerType: lean.answerType, taskText, partText, steps, after, answerText }), schema: ANSWER_SCHEMA, effort: 'high', ...api })
  if (!out.suitable) return { ...base, unsuitable: true, reason: String(out.reason || '').slice(0, 400), results: steps.map((s) => ({ n: s.n, latex: s.latex, status: 'none', note: '' })), findings: [], proved: false, ok: false }

  const hasAnswer = lean.statement.includes(L.PLACEHOLDER)
  const answer = hasAnswer ? String(out.answer || '').trim() : ''
  if (hasAnswer) {
    const bad = L.answerProblems(answer, lean.answerType)
    if (bad.length) return { ...base, answer, answerReadable: String(out.answerReadable || ''), results: steps.map((s) => ({ n: s.n, latex: s.latex, status: 'none', note: '' })), findings: bad.map((text) => ({ kind: 'answer', step: null, text })), proved: false, ok: false }
  }
  const statement = L.statementWithAnswer(lean.statement, answer)
  const known = new Set(steps.map((s) => s.n))
  let lines = (Array.isArray(out.lines) ? out.lines : []).slice(0, 400).map((l) => ({ code: String(l.code ?? ''), step: Number.isInteger(l.step) && (l.step === 0 || known.has(l.step)) ? l.step : null }))
  const skipped = (Array.isArray(out.skipped) ? out.skipped : []).filter((s) => known.has(s.step)).map((s) => ({ step: s.step, reason: String(s.reason || '').slice(0, 300) }))

  const runOnce = async (lns, helpers = []) => {
    const { source, map } = L.assemble({ statement, lines: lns, helpers: helpers.map((code) => ({ code })) })
    const problems = L.safetyProblems(source)
    if (!L.statementIntact(source, statement)) problems.push({ line: null, text: 'The theorem statement was changed.' })
    if (problems.length) return { source, map, problems, check: null }
    return { source, map, problems, check: await check(L.withPreamble(source), L.THEOREM) }
  }

  let first = await runOnce(lines)
  if (first.problems.length) {
    return { ...base, statement, answer, answerReadable: String(out.answerReadable || ''), source: first.source, results: steps.map((s) => ({ n: s.n, latex: s.latex, status: 'none', note: '' })), findings: first.problems.map((p) => ({ kind: 'safety', step: null, text: `Rejected before Lean ran it: ${p.text}` })), proved: false, ok: false }
  }
  let mapped = L.mapResults({ steps, map: first.map, check: first.check, skipped, lines })
  let final = first
  let helpers = []
  const helped = []
  const explain = {}

  const failing = mapped.results.filter((r) => r.status === 'fail').map((r) => ({ step: r.n, message: r.message }))
  const concl = mapped.findings.find((f) => f.kind === 'conclusion')
  if (concl) failing.push({ step: 0, message: concl.message })
  if (failing.length && !first.check.timeout) {
    const { out: ex } = await askJson({ system: explainSystem(lang), content: explainPrompt({ statement, steps, source: first.source, failures: failing.slice(0, 12) }), schema: EXPLAIN_SCHEMA, effort: 'high', ...api }).catch(() => ({ out: { steps: [], helpers: [] } }))
    const verdicts = (ex.steps || []).filter((v) => failing.some((f) => f.step === v.step))
    for (const v of verdicts) explain[v.step] = String(v.explanation || '').slice(0, 600)
    // the second try: only steps judged correct, only new tactics for the same claims
    const retry = verdicts.filter((v) => v.verdict === 'tactic' && v.step > 0 && Array.isArray(v.lines) && v.lines.length)
    const kept = []
    let next = lines
    for (const v of retry) {
      const old = lines.filter((l) => l.step === v.step)
      const fresh = v.lines.slice(0, 40).map((code) => ({ code: String(code), step: v.step, help: true }))
      if (!sameClaims(old, fresh)) continue
      const i = next.findIndex((l) => l.step === v.step)
      next = [...next.slice(0, i), ...fresh, ...next.slice(i).filter((l) => l.step !== v.step)]
      kept.push(v.step)
    }
    if (kept.length) {
      helpers = (ex.helpers || []).slice(0, 20).map(String)
      const second = await runOnce(next, helpers)
      if (!second.problems.length && second.check) {
        const m2 = L.mapResults({ steps, map: second.map, check: second.check, skipped, lines: next })
        // a step counts as "proved with help" only if it now passes; nothing else may get worse
        const better = kept.filter((n) => m2.results.find((r) => r.n === n)?.status === 'ok')
        const worse = m2.results.some((r) => r.status === 'fail' && mapped.results.find((x) => x.n === r.n)?.status !== 'fail')
        if (better.length && !worse) {
          helped.push(...better)
          final = second
          lines = next
        } else helpers = []
      } else helpers = []
    }
    mapped = L.mapResults({ steps, map: final.map, check: final.check, skipped, lines, explain, helped })
  }
  return {
    ...base,
    statement,
    answer,
    answerReadable: String(out.answerReadable || '').slice(0, 300),
    source: L.withPreamble(final.source),
    results: mapped.results,
    findings: mapped.findings,
    proved: mapped.proved,
    ok: mapped.ok,
    ms: final.check?.ms,
    leanVersion: final.check?.lean || base.leanVersion,
    mathlibRev: final.check?.mathlib || base.mathlibRev,
  }
}

// ---------------------------------------------------------------- the route, shared by the Worker and the local server
// action: 'statement' (formalise the statement, or again with the student's feedback), 'approve' (the student
// approves exactly this statement), 'run' (check the answer). lean: the stored lean of the task or part. body:
// { statement, feedback, promptItems (the task statement, or a part's shared introduction), partPromptItems (the
// part's own statement), items (the answer) }. Returns the new lean to store. An error carries .status.
export async function leanAction({ action, lean, body = {}, lang = 'en', check, mock = false, ...api }) {
  const fail = (status, message) => Object.assign(new Error(message), { status })
  const now = new Date().toISOString()
  const taskText = L.itemsText(Array.isArray(body.promptItems) ? body.promptItems.slice(0, 2000) : []).slice(0, 20000)
  const partText = L.itemsText(Array.isArray(body.partPromptItems) ? body.partPromptItems.slice(0, 2000) : []).slice(0, 20000)
  if (action === 'statement') {
    if (!taskText && !partText) throw fail(400, 'Write the task statement first.')
    const r = mock ? mockStatement({ lang }) : await formaliseStatement({ taskText, partText, lang, feedback: body.feedback, previous: body.feedback ? lean?.statement : undefined, check, ...api })
    return r.suitable
      ? { suitable: true, statement: r.statement, readable: r.readable, answerType: r.answerType, lang, madeAt: now, approvedAt: null }
      : { suitable: false, reason: r.reason, lang, madeAt: now, approvedAt: null }
  }
  // a statement that did not come from formaliseStatement as it is (edited in a browser, an import or a file) is
  // never approved or run
  if ((action === 'approve' || action === 'run') && lean?.statement && L.statementProblem(lean.statement)) throw fail(409, 'This Lean statement cannot be used. Make the statement again.')
  if (action === 'approve') {
    if (!lean?.statement || typeof body.statement !== 'string' || body.statement !== lean.statement) throw fail(409, 'The statement changed. Read it again before approving it.')
    const { statementEdited, ...rest } = lean
    return { ...rest, approvedAt: now }
  }
  if (action === 'run') {
    if (!lean?.statement || !lean.approvedAt) throw fail(409, 'Approve the Lean statement first.')
    const items = Array.isArray(body.items) ? body.items.slice(0, 4000) : []
    const { steps, after } = L.studentSteps(items)
    const run = mock ? mockRun({ lean, steps }) : await runLean({ lean, taskText, partText, steps, after, answerText: L.itemsText(items), lang, check, ...api })
    return { ...lean, lastRun: run }
  }
  throw fail(400, 'Unknown Lean action.')
}

// the retried lines must state the same claims as the student's step did (only the tactics may change)
function sameClaims(old, fresh) {
  const claims = (ls) => ls.map((l) => L.codeOnly(l.code)).filter((c) => c.includes(':=')).map((c) => c.slice(0, c.indexOf(':=')).trim().replace(/^·\s*/, ''))
  const a = claims(old)
  const b = new Set(claims(fresh))
  return a.length > 0 && a.every((c) => b.has(c))
}

// ---------------------------------------------------------------- GRADER_MOCK=1 on the local server (tests, no API)
export function mockStatement({ lang = 'en' }) {
  return {
    suitable: true,
    statement: 'theorem desq_task : ∀ x : ℝ, 2 * x + 3 = 7 ↔ x ∈ (ANSWER : Set ℝ)',
    readable: lang === 'fi' ? 'Lean todistaa: jokaiselle reaaliluvulle x pätee 2x + 3 = 7 täsmälleen silloin, kun x kuuluu vastaukseesi.' : 'Lean will prove: for every real number x, 2x + 3 = 7 exactly when x is in your answer set.',
    answerType: 'Set ℝ',
  }
}

export function mockRun({ lean, steps, versions = {} }) {
  const results = steps.map((s, i) =>
    /\\text|^\s*$/.test(s.latex)
      ? { n: s.n, latex: s.latex, status: 'none', note: 'Not formalised.' }
      : i === steps.length - 1 && steps.length > 2
        ? { n: s.n, latex: s.latex, status: 'fail', claim: 'x = 2', goal: null, hyps: [], message: 'linarith failed to find a contradiction', explanation: 'Mock: this step does not follow from the previous one.' }
        : i === 1 && steps.length > 3
          ? { n: s.n, latex: s.latex, status: 'help', claim: 'x = 2' }
          : { n: s.n, latex: s.latex, status: 'ok', claim: null },
  )
  const proved = !results.some((r) => r.status === 'fail')
  return {
    at: new Date().toISOString(),
    statement: L.statementWithAnswer(lean.statement, '{2}'),
    answer: '{2}',
    answerReadable: 'x = 2',
    stepsKey: L.stepsKey(steps),
    leanVersion: versions.lean || 'mock',
    mathlibRev: versions.mathlib || 'mock',
    source: L.withPreamble(`${L.statementWithAnswer(lean.statement, '{2}')} := by\n  intro x  -- mock`),
    results,
    findings: proved ? [] : [{ kind: 'conclusion', step: steps.length, text: 'Mock: the steps do not reach the claim.' }],
    proved,
    ok: proved && !results.some((r) => r.status === 'help'),
  }
}
