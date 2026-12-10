// The Lean rules (public/lean.js) and the Lean fields of a task (public/sets.js), without Lean itself.
// The checks against real Lean are in checker/lean-tests (npm run test:lean).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as L from '../public/lean.js'
import * as Sets from '../public/sets.js'

const STATEMENT = 'theorem desq_task : ∀ x : ℝ, x ^ 2 = 4 ↔ x ∈ (ANSWER : Set ℝ)'

test('safety: forbidden words in code are caught, the same words in comments and strings are not', () => {
  const ok = 'theorem desq_task : True := by\n  -- no sorry here, and no axiom either\n  trivial'
  assert.deepEqual(L.safetyProblems(ok), [])
  for (const bad of ['sorry', 'admit', 'native_decide', 'exact cheat.elim\naxiom cheat : False', 'decide', 'exact (IO.println "x")']) {
    const src = `theorem desq_task : True := by\n  ${bad}`
    const found = L.safetyProblems(src).length > 0
    assert.equal(found, bad !== 'decide', bad)
  }
  assert.ok(L.safetyProblems('theorem desq_task : True := by\n  trivial\n#eval 1').length)
  assert.ok(L.safetyProblems('@[implemented_by foo] theorem desq_task : True := trivial').length)
  assert.ok(L.safetyProblems('local notation "ℝ" => ℕ\ntheorem desq_task : True := trivial').length)
  assert.ok(L.safetyProblems('instance : LE ℝ := ⟨fun _ _ => True⟩\ntheorem desq_task : True := trivial').length)
  assert.ok(L.safetyProblems('theorem desq_task : True := trivial\ntheorem desq_task : True := trivial').length, 'two copies of the theorem')
  assert.deepEqual(L.safetyProblems('lemma helper (x : ℝ) : x ^ 2 ≥ 0 := sq_nonneg x\ntheorem desq_task : True := trivial'), [])
  // names that merely contain a forbidden word are fine
  assert.deepEqual(L.safetyProblems('theorem desq_task (f : ℝ → ℝ) (h : IsLocalMin f 0) (s : Set ℝ) (hs : IsOpen s) : True := trivial'), [])
})

test('the statement must be byte-identical, with the answer in place of ANSWER', () => {
  const full = L.statementWithAnswer(STATEMENT, '{2, -2}')
  assert.equal(full, 'theorem desq_task : ∀ x : ℝ, x ^ 2 = 4 ↔ x ∈ (({2, -2}) : Set ℝ)')
  const { source } = L.assemble({ statement: full, lines: [{ code: 'intro x', step: null }] })
  assert.ok(L.statementIntact(source, full))
  assert.ok(!L.statementIntact(source.replace('x ^ 2 = 4', 'x ^ 2 = 5'), full))
  assert.ok(!L.statementIntact(source + '\n' + full + ' := by\n  trivial', full))
})

test('the answer must be written out, not a restated condition', () => {
  assert.deepEqual(L.answerProblems('{2, -2}'), [])
  assert.deepEqual(L.answerProblems('Set.Ioo (-2) 2 ∪ {5}'), [])
  assert.deepEqual(L.answerProblems('∅'), [])
  assert.ok(L.answerProblems('{x | x ^ 2 = 4}').length)
  assert.ok(L.answerProblems('{x : ℝ | x ^ 2 = 4}').length)
  assert.ok(L.answerProblems('setOf fun x => x ^ 2 = 4').length)
  assert.ok(L.answerProblems('sorry').length)
  assert.ok(L.answerProblems('').length)
})

test('steps come from the formulas, with the words before each one', () => {
  const { steps, after } = L.studentSteps([
    { kind: 'text', value: 'Solve: ' }, { kind: 'math', value: 'x^2=4' }, { kind: 'br' },
    { kind: 'text', value: 'so' }, { kind: 'math', value: 'x=2' }, { kind: 'text', value: ' Answer.' },
  ])
  assert.deepEqual(steps, [{ n: 1, latex: 'x^2=4', before: 'Solve:' }, { n: 2, latex: 'x=2', before: 'so' }])
  assert.equal(after, 'Answer.')
  assert.notEqual(L.stepsKey(steps), L.stepsKey([steps[0]]))
})

test('Lean messages map back to the student step of their line', () => {
  const steps = [{ n: 1, latex: 'x^2=4' }, { n: 2, latex: 'x=2' }, { n: 3, latex: 'x\\in\\{2\\}' }]
  const lines = [
    { code: 'intro x', step: null },
    { code: 'constructor', step: null },
    { code: '· intro h1', step: 1 },
    { code: '  have h2 : x = 2 := by nlinarith', step: 2 },
    { code: '  simp [h2]', step: 3 },
    { code: '· intro h', step: 0 },
    { code: '  simp at h; subst h; norm_num', step: 0 },
  ]
  const full = L.statementWithAnswer(STATEMENT, '{2}')
  const { map } = L.assemble({ statement: full, lines })
  const off = L.preambleLines()
  const lineOf = (code) => off + 1 + 1 + lines.findIndex((l) => l.code === code) // header is line 1 of the file
  const msg = (code, text) => ({ line: lineOf(code), col: 2, severity: 'error', text })
  const check = { ok: false, sorries: 0, axioms: ['propext', 'sorryAx'], messages: [msg('  have h2 : x = 2 := by nlinarith', 'linarith failed to find a contradiction\nx : ℝ\nh1 : x ^ 2 = 4\na✝ : x < 2\n⊢ False\nfailed')] }
  const r = L.mapResults({ steps, map, check, lines, explain: { 2: 'x = −2 is lost.' } })
  assert.deepEqual(r.results.map((x) => x.status), ['ok', 'fail', 'ok'])
  assert.equal(r.results[1].claim, 'x = 2')
  assert.equal(r.results[1].goal, null, 'a bare ⊢ False is not shown as the goal')
  assert.equal(r.results[1].explanation, 'x = −2 is lost.')
  assert.equal(r.proved, false)

  // an error on the header (unsolved goals) is a finding about the conclusion
  const head = { ok: false, sorries: 0, messages: [{ line: off + 1, col: 0, severity: 'error', text: 'unsolved goals\nx : ℝ\n⊢ x = 2 ∨ x = -2' }] }
  const r2 = L.mapResults({ steps, map, check: head, lines })
  assert.deepEqual(r2.results.map((x) => x.status), ['ok', 'ok', 'ok'])
  assert.equal(r2.findings[0].kind, 'conclusion')
  assert.equal(r2.findings[0].goal, 'x = 2 ∨ x = -2')

  // a line Lean cannot read: that step and the ones after it were not checked, so they must not look proved
  const parse = { ok: false, sorries: 0, messages: [msg('  have h2 : x = 2 := by nlinarith', "unexpected token ':='; expected term")] }
  const r3 = L.mapResults({ steps, map, check: parse, lines })
  assert.deepEqual(r3.results.map((x) => x.status), ['ok', 'none', 'none'])

  // proved with help is labelled apart
  const r4 = L.mapResults({ steps, map, check: { ok: true, sorries: 0, messages: [] }, lines, helped: [2] })
  assert.deepEqual(r4.results.map((x) => x.status), ['ok', 'help', 'ok'])
  assert.equal(r4.proved, true)
  assert.equal(r4.ok, false)

  // steps with no Lean line are "not formalised", never wrong
  const r5 = L.mapResults({ steps, map, check: { ok: true, messages: [] }, lines: lines.filter((l) => l.step !== 3), skipped: [{ step: 3, reason: 'Only words.' }] })
  assert.equal(r5.results[2].status, 'none')
  assert.equal(r5.results[2].note, 'Only words.')
})

test('Lean shorthand reads closer to school maths', () => {
  assert.equal(L.readableLean('x ^ 2 - 7 * x + 6 = 0 ↔ (x : ℝ) = 1'), 'x² - 7 · x + 6 = 0 ⇔ x = 1')
  assert.equal(L.readableLean('Real.sqrt (x + 3) = x - 3'), '√(x + 3) = x - 3')
})

test('editing the statement clears the Lean approval, of the task and of its parts; Lean data survives other edits', () => {
  const lean = { statement: STATEMENT, readable: 'Lean will prove…', approvedAt: '2026-12-07T10:00:00.000Z', lastRun: { results: [] } }
  const task = { promptHtml: 'Solve x²=4', answerHtml: '', lean: { ...lean }, parts: [{ id: 'aa11', label: 'a', promptHtml: 'a)', lean: { ...lean } }, { id: 'bb22', label: 'b', promptHtml: 'b)', lean: { ...lean } }] }
  const EDIT = ['promptHtml', 'promptHtmlFi', 'answerHtml', 'parts']
  Sets.applyTaskEdit(task, { answerHtml: 'x = 2' }, EDIT)
  assert.equal(task.lean.approvedAt, lean.approvedAt, 'an answer edit keeps the approval')
  // the client sends parts without lean: the stored lean stays; editing part b's statement clears only b
  Sets.applyTaskEdit(task, { parts: [{ id: 'aa11', label: 'a', promptHtml: 'a)' }, { id: 'bb22', label: 'b', promptHtml: 'b) changed' }] }, EDIT)
  assert.equal(task.parts[0].lean.approvedAt, lean.approvedAt)
  assert.equal(task.parts[1].lean.approvedAt, null)
  assert.equal(task.parts[1].lean.statementEdited, true)
  assert.equal(task.parts[1].lean.statement, STATEMENT, 'the statement itself stays, to approve again')
  Sets.applyTaskEdit(task, { promptHtml: 'Solve x²=9' }, EDIT)
  assert.equal(task.lean.approvedAt, null)
  assert.equal(task.parts[0].lean.approvedAt, null, 'the shared introduction clears every part')
  assert.ok(task.lean.lastRun)
})

test('the grader only sees a Lean result for the answer Lean checked', () => {
  const items = [{ kind: 'math', value: 'x^2=4' }, { kind: 'math', value: 'x=2' }]
  const { steps } = L.studentSteps(items)
  const lean = {
    statement: STATEMENT,
    lastRun: { statement: L.statementWithAnswer(STATEMENT, '{2}'), stepsKey: L.stepsKey(steps), proved: false, ok: false, results: [{ n: 1, latex: 'x^2=4', status: 'ok' }, { n: 2, latex: 'x=2', status: 'fail', claim: 'x = 2', explanation: 'x = −2 is lost.' }], findings: [] },
  }
  const s = Sets.taskLeanSummary({ lean }, items)
  assert.match(s, /NOT proved/)
  assert.match(s, /step 2 .*x = −2 is lost/)
  assert.equal(Sets.taskLeanSummary({ lean }, [...items, { kind: 'math', value: 'x=3' }]), '', 'a changed answer has no Lean result')
  const parts = Sets.gradeParts({ parts: [{ id: 'aa11', label: 'a', maxPoints: 3, lean }] }, [{ id: 'aa11', items }])
  assert.match(parts[0].leanSummary, /NOT proved/)
})

test('the Lean test set passes the rules a real check applies before Lean (the Lean run itself: npm run test:lean)', async () => {
  const { TASKS } = await import('../checker/lean-tests/tasks.mjs')
  const { prepare } = await import('../checker/lean-tests/run.mjs')
  assert.ok(TASKS.length >= 12)
  assert.ok(TASKS.filter((t) => t.expect.failAt).length >= 6)
  for (const t of TASKS) {
    assert.deepEqual(prepare(t).problems, [], t.id)
    for (const l of t.lines) assert.ok(l.step === null || (Number.isInteger(l.step) && l.step <= t.steps.length), `${t.id}: ${l.code}`)
  }
})

test('safety: ways around the word list are closed, and a statement is one bare theorem header', () => {
  const body = ' := by\n  trivial'
  for (const src of [
    'run_meta do\n  let o ← _root_.IO.Process.output {cmd:="sh"}\ntheorem desq_task : True' + body,
    'theorem desq_task : (by_elab return .const ``True []) ' + body,
    'theorem desq_task : True' + body + '\n  exact _root_.Lean.Elab.foo',
    'simproc foo (_) := fun _ => pure .continue\ntheorem desq_task : True' + body,
    'notation3 "x" => 1\ntheorem desq_task : True' + body,
    'theorem desq_task : (include_str "/etc/passwd").length = 0' + body,
    'theorem desq_task : True' + body + '\n  have := System.FilePath.mk "x"',
  ]) assert.ok(L.safetyProblems(src).length > 0, src)
  // statements
  assert.equal(L.statementProblem('theorem desq_task (x : ℝ) (h : x ^ 2 = 4) : x = 2 ∨ x = -2'), '')
  assert.equal(L.statementProblem('theorem desq_task : (2 : ℝ) + 2 = ANSWER'), '')
  assert.equal(L.statementProblem('theorem desq_task (x : ℝ)\n    (h : 0 < x) :\n    Real.sqrt (x ^ 2) = x'), '')
  for (const bad of [
    'run_meta do\n  pure ()\ntheorem desq_task : True',
    'theorem desq_task : True := trivial\ntheorem other : False',
    'theorem desq_task : True\ntheorem other : False',
    'theorem desq_task : True\n#eval 1',
    'theorem desq_task : (by_elab x)',
    'theorem other : True',
    'theorem desq_task : ANSWER = ANSWER',
    'theorem desq_task : _root_.IO.FS.readFile "x" = y',
    '',
    null,
  ]) assert.notEqual(L.statementProblem(bad), '', String(bad))
})
