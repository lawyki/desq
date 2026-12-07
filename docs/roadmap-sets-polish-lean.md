# Roadmap: task sets, polish, Lean proof checking

Status: parts A, B and C built and live on desq.lwyki.com (7 Dec 2026). Written 4 Dec 2026. Read together with `docs/drive-two-way-sync.md`.

Build order:

1. **A. Task sets and multi-part tasks.** The Drive folder layout depends on it.
2. **B. Polish and tools.**
3. **C. Lean proof checking.**
4. **Drive sync phase 1**, then phase 2 (separate spec).

Ship and test each part on desq.lwyki.com before starting the next. Commit in small steps to `main` of lawyki/desq; a push deploys.

Goal: Desq should feel like real study software, not a demo. That means fast, keyboard-friendly and consistent, with no dead ends, every action undoable, clear empty states, and no layout jumps. It must work for the signed-in cloud notebook, for signed-out visitors (IndexedDB) and for the local server (`server/index.js`) alike.

---

## A. Task sets and multi-part tasks

### Sets

A set is an ordered group of tasks: one course chat session, a homework sheet, a mock exam, a chapter. One task belongs to at most one set; it can still be ungrouped.

Storage: `sets/<id>.json` in the user's R2 prefix, also in IndexedDB for visitors and in `data/sets/` on the local server:

```json
{
  "id": "...",
  "title": "MAA02 · polynomial inequalities, hard",
  "course": "MAA02",
  "subject": "Mathematics (long)",
  "description": "",
  "taskIds": ["...", "..."],
  "mode": "practice",
  "timeLimitMin": null,
  "createdAt": "...",
  "updatedAt": "..."
}
```

`mode` is `practice` or `exam`. A task gets an optional `setId`. The order lives only in `set.taskIds`.

Routes (Worker, and the same ones in `server/index.js`):
- `GET/POST /api/sets`
- `GET/PUT/DELETE /api/sets/:id` (delete moves the set to `trash/sets/` and leaves its tasks ungrouped; it never deletes tasks)
- `POST /api/sets/:id/tasks` to add, remove or reorder
- `/api/export` and `/api/import` carry `sets` as well

UI:
- Sidebar: sets are collapsible groups (title, `7/12 done`, average %), with ungrouped tasks below. Drag tasks into and out of sets and reorder within a set (keyboard: Alt+↑/↓).
- Set view (click the set title): title, course, description, and a table of tasks. Each row shows the number, title, max points, last score, status (not started, in progress, checked, graded) and a mini bar. Totals at the bottom, like a YO exam result: points out of max, and %.
- In a task inside a set, show a header "Set · task 3 of 12" with previous and next buttons (shortcuts J/K or Ctrl+←/→), and keep the scroll position per task.
- "New set" and "Add task to set". "Make a set from these" works on a multi-selection in the sidebar.
- Open from Drive → Make tasks: offer "Put them in a new set" (default on, titled after the file).
- Course field: a free-text code with suggestions MAA02…MAA12, MAA18, FY1…FY8. Filter the sidebar by course.

Exam mode (a set with `mode: exam`):
- "Start exam" starts a timer (`timeLimitMin`, default 360 like the YO exam) shown in the top bar.
- Grading results stay hidden until "Submit exam". Then every task is graded in one go (with a progress bar), and a result page shows points per task, the total, and the strongest and weakest topics from the graders' comments.
- Step checks stay available during the exam as an option, off by default, because the real exam has none.

### Purple sets (added 7 Dec)

A set has an optional `tier: "purple"` for university-level sets (see `purple-sections.md` in the Project and in Drive). They are shown with a purple accent (`#7c3aed`, also checked in dark mode) on the set title, in the sidebar group and in the set view. Purple sets are always `drill` and are counted separately on the progress page ("Purple"). Course chats can send `tier` with a set in `/api/import`.

### Multi-part tasks

Long YO and olympiad tasks have parts a), b), c). A task gets an optional `parts`:

```json
"parts": [
  { "label": "a", "maxPoints": 4, "promptHtml": "...", "promptHtmlFi": "...", "answerHtml": "...", "answerText": "...", "lastCheck": null },
  { "label": "b", "maxPoints": 8, "promptHtml": "...", "promptHtmlFi": "...", "answerHtml": "...", "answerText": "...", "lastCheck": null }
]
```

The task's own `promptHtml` stays as the shared intro. Each part gets its own statement editor (EN/FI toggle as now), its own answer editor and its own step check. "Add part" and "Remove part" (removal is undoable).

Grading grades the whole task at once with the parts labelled, and the grader returns points per part plus the total. Extend the `submit_grade` tool schema with an optional `parts: [{label, points, max_points, comments}]`. The task's `maxPoints` becomes the sum of the parts when parts exist.

Translation, import/export, the two-way sync Markdown format (`## a) Task (EN)`, `## a) Answer`, ...) and the Drive split-into-tasks prompt all learn about parts. The splitter should keep a) b) c) together as one task instead of splitting them.

The rule in Drive `study/stem/mathematics/chat-prompts.md` stays valid. Course chats that add tasks can now send `setId` or a `set` object with `/api/import`; document this in README.

---

### Drill tasks and scored tasks (added 7 Dec)

Every task has a `gradingMode`:

- **`drill`** (default): grade as often as you like. Each grading is just as strict as today, with "How to improve" tips. It is for honing an answer until it is perfect. Use it for the hardest learning tasks.
- **`scored`**: the **first grading is the official score and it locks**. Use it for YO-level tasks (math and physics) that test you, so the score can't be improved by re-submitting.

How scored tasks work:
- Before the first grading, a confirmation says: "Scored task: your first grading counts and can't be redone." In the cloud version, step checks are off until the official grading (like the real exam) unless the task sets `allowStepCheck: true`; on the local server they stay available.
- The official grading is saved as `officialGrade: {points, max_points, at, answerHtml, answerText, gradingId}`, a snapshot of the answer as it was submitted. The Worker (and `server/index.js`) set this on the first grading of a scored task and refuse every later attempt to change or clear it, including through `/api/import`, PUT, restore from Trash, and the Drive sync Markdown. A Drive edit to a scored task's answer after the official grading only changes the practice answer.
- After the official grading the task opens for practice: you can keep editing and grading, and those are practice gradings. The task header shows both, e.g. **Official 7/12** · Best practice 12/12. History marks the official one and can show its locked answer snapshot.
- **Changing the mode:**
  - `drill` → `scored` is only allowed while the task has no gradings at all, so you can't drill a task to perfect and then switch it to scored.
  - `scored` → `drill` is allowed, but `officialGrade` stays and is still shown.
- **Copies:** "Try again" (Review queue) and "Duplicate" on a scored task create a drill copy linked with `copyOf`. A copy never gets an official score.
- **Exam-mode sets:** all their tasks are treated as scored; submitting the exam makes each task's official grading.
- **Totals:** progress, set totals, the sidebar and the Review queue use the official score for scored tasks, and the latest grading for drill tasks. The progress page shows "Scored average" (official scores only) separately from the drill average.
- **Look:** a small lock badge on scored tasks in the sidebar and the set table, and the mode as a select in the task header ("Drill / Scored").
- **Course chats:** they can send `gradingMode` with `/api/import`. Document it in README. Rule: YO-level testing tasks are scored; the hardest olympiad-style learning tasks are drill.

### Feedback language

Grading feedback follows the EN | FI toggle. When the task is shown in Finnish (`state.lang === 'fi'`), the client sends `lang: 'fi'` with the grade request. The grader then writes the verdict, comments, "How to improve" and quality notes in Finnish, with correct Finnish math terms (YTL grader style). Otherwise feedback is in English. Store `lang` on each grading. Answers can still be written in either language. The same applies to Lean findings and progress-page summaries.

## B. Polish and tools

In priority order. Each item must work on mobile width too.

1. **Command palette** (Ctrl/Cmd+K): open a task or set by name, new task, new set, check steps, grade, toggle EN/FI, switch space, start exam, open from Drive, sync now. Add a shortcuts sheet on `?`.
2. **Undo and version history per task:** keep the last 50 saved versions of the editable fields in `history/<taskId>/<ts>.json` (in IndexedDB for visitors). A "Versions" tab shows them with time and a diff preview, plus a "Restore" button (which itself makes a new version). Deleted tasks and sets get a Trash view in the sidebar footer with "Restore".
3. **Search across content**, not just titles: statement, answer and guidelines in both languages. Highlight matches and filter by course, set, status and score range.
4. **Practice queue:** "Review" lists tasks whose last grade was under 75%, or that were graded more than 14 days ago, ordered by score and then age. "Try again" opens a copy of the task with an empty answer and keeps the old attempts in History. That gives spaced repetition without a separate system.
5. **Progress page:** per course and per set, show tasks done, average %, a trend over time (the existing sparkline idea, larger), and the most frequent issues in graders' comments (group comments by topic with one Claude call, cached).
6. **Formula sheet panel:** a side panel with the MAOL-style formulas the YO exam allows, searchable and collapsible, closed by default. Write the formulas yourself from standard definitions; don't copy a published table.
7. **Print / PDF:** print a task or a whole set cleanly (statement, answer, optional grading) with formulas as vector images, and a "Print as exam paper" variant without answers.
8. **Saving state that can be trusted:** a top-bar indicator (Saved / Saving / Offline, changes kept). Queue saves while offline and retry. Warn before leaving with unsaved changes. Never lose typed text.
9. **Look and feel:** dark mode (follow the system, with a toggle); consistent spacing and type scale; focus rings; toasts for actions with "Undo" (delete, move, remove part); skeleton loading instead of blank areas; empty states that say what to do next; nothing jumps when gradings load. Keep the existing colours: Math ocean blue `#0b5f9e`, Physics cyan `#0891b2`.
10. **Accessibility:** every control reachable by keyboard and labelled; contrast AA in both themes.

Out of scope: real-time collaboration, sharing tasks with other users, payments.

---

## C. Lean proof checking

### What each checker is for

- **SymPy** (`checker/stepcheck.py`, existing): fast checks that consecutive formulas are equivalent, for algebra chains. Stays the default "Check steps".
- **Lean 4 + Mathlib** (new): an optional "Verify with Lean" button for proof-style tasks and long equivalence chains. Lean only accepts a step when it is actually proved, so it catches what SymPy misses: dropped conditions (division by zero, squaring both sides, domain), wrong direction of implication, a quantifier slip, a case not covered.
- **Claude grader** (existing): judges plain-text reasoning, the explanation, and anything Lean or SymPy can't formalise. It stays the final grade; the Lean result is extra evidence it can see.

Plain-text explanation is never checked by Lean. Lean checks the formal skeleton that is extracted from the answer.

### Flow

1. **Formalise the task once.** Claude turns the task statement (or one part) into a Lean 4 theorem statement using Mathlib. Show the statement next to the task in readable form ("Lean will prove: ∀ x : ℝ, x ≠ 1 → …"). The student must approve it before it is used, because a wrong formalisation makes every later check meaningless. Store it as `lean.statement` on the task (or part), plus `lean.approvedAt`. Editing the task statement clears the approval.
2. **Formalise the answer.** Claude turns the student's steps, in order, into a Lean proof of that approved statement. Each written step becomes one `have`, or one line of a `calc` block, or one case of `rcases`/`by_cases`, closed by a short standard tactic (`ring_nf`, `field_simp`, `norm_num`, `nlinarith`, `positivity`, `linarith`, `simp`, `omega`, `decide`, `polyrith` where available). The prompt must forbid adding steps the student did not write, and forbid `sorry`, `admit`, `native_decide` and new `axiom`s. Each Lean step carries a comment with the index of the student step it came from.
3. **Check.** Run Lean on the file and map the errors back to student steps. Each step is shown as ✓ proved, ✗ not proved (with Lean's goal in readable math), or ? not formalised (plain text, or too far for the tactics). A missing case or condition is reported as its own finding, attached to the step where it should have been.
4. **Second try, honestly labelled:** if a step fails only because the tactic was too weak, Claude may retry that one step with a stronger tactic or a helper lemma. The UI labels it "proved with help", never as the student's own ✓.
5. Store the result as `lean.lastRun {at, statement, source, results[], leanVersion, mathlibRev}`. Show it in a new "Lean" tab next to Steps / Grade / History. Pass a short summary to the grader prompt.

Safety checks on generated Lean, done before compiling:
- reject the file if it contains `sorry`, `admit`, `axiom`, `native_decide`, `unsafe`, `@[implemented_by]`, `#eval` or IO;
- check that the theorem statement in the file is byte-identical to the approved one;
- compile with a time limit (about 60 s) and a memory limit.

### Where Lean runs

A separate Cloudflare Container class `LeanCompute`. Don't add it to the current `DesqCompute`: that one runs on `basic` and must stay small and quick.
- Image: Lean 4 via `elan`, pinned toolchain, a pinned Mathlib with its build cache (`lake exe cache get`) baked in at image build time, and a tiny HTTP server: `POST /check {source}` → `{ok, messages[{line, col, severity, text, goal?}]}`.
- Keep one warm Lean REPL process with `import Mathlib` already loaded (for example leanprover-community/repl), so a check costs seconds rather than the minutes of loading Mathlib each time.
- Choose the largest instance type the account allows, since Mathlib needs several GB of memory. Use `max_instances` 1 and `sleepAfter` about 10 min.
- The Worker routes `/api/tasks/:id/lean` (formalise statement, formalise answer, check) and counts each run against the guest's daily grade limit.
- The Docker image will be large. Check the Containers image size limit before building; if it is too large, report the options instead of working around it silently.

Expectations to state in the UI help text:
- Lean + Mathlib is strong on algebra, inequalities, number theory, sequences and series, and basic real analysis (limits, derivatives, integrals, where Mathlib has them).
- Lean is weak on synthetic geometry and on word-problem modelling. For those, the Lean tab says "not suitable for this task" rather than giving a false ✗.
- A ✓ means Lean proved that step of the formal version; the approved statement is what makes that meaningful.

### Test set

Create `checker/lean-tests/` with at least 12 tasks:
- MAA02/MAA05/MAA06-level equivalence chains: polynomial and rational inequalities, absolute value and root equations;
- 3 proofs: AM-GM style, divisibility, induction;
- 2 deliberately wrong answers each: a squared both sides without a sign condition, a division by zero, a missing case.

Lean must accept the correct answers and reject each planted error at the right step. Run it in CI with `npm test`, or as a script if the toolchain is too heavy for CI.

---

## Done criteria (whole roadmap)

- A set of 10 tasks can be made, reordered, worked through with previous/next, done as a timed exam, and submitted, with the result page shown.
- A three-part task grades with points per part.
- A scored task locks its first grading (a second grading is practice, the official score stays, and switching drill → scored after a grading is refused); feedback comes in Finnish when FI is on.
- Command palette, version restore, Trash restore, content search, Review queue, dark mode and print all work signed in, signed out, and on the local server.
- The Lean test set passes, and on a real MAA02 chain with one planted error the Lean tab marks exactly that step.
- Nothing that works today breaks: EN/FI, Finnish answers, grading with "How to improve", Open from Drive, the Drive backup, the owner's Apps Script backup, and per-user notebooks.

## Ground rules

- Never print, paste or read the Anthropic API key or Google secrets; Tiger pastes secrets himself.
- Never delete user content (R2, IndexedDB, Drive): move to Trash.
- Don't touch OneDrive.
- No em dashes in UI text.
