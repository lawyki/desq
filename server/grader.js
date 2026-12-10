// Grades a whole worked solution with the Claude API, against the task's marking guidelines.
const fs = require('fs')
const path = require('path')

const GRADE_TOOL = {
  name: 'submit_grade',
  description: 'Submit the grading of the student answer.',
  input_schema: {
    type: 'object',
    properties: {
      points: { type: 'integer', description: 'Points awarded, 0..max_points.' },
      max_points: { type: 'integer' },
      verdict: { type: 'string', description: 'One or two sentences: overall assessment.' },
      final_answer: {
        type: 'object',
        properties: {
          stated: { type: 'boolean', description: 'Is a clear final answer stated?' },
          correct: { type: ['boolean', 'null'], description: 'Is the final answer correct? null if it cannot be judged.' },
          comment: { type: 'string' },
        },
        required: ['stated', 'correct', 'comment'],
      },
      criteria: {
        type: 'array',
        description: 'Point breakdown, following the marking guidelines when given.',
        items: {
          type: 'object',
          properties: {
            criterion: { type: 'string' },
            awarded: { type: 'number' },
            possible: { type: 'number' },
            comment: { type: 'string' },
          },
          required: ['criterion', 'awarded', 'possible', 'comment'],
        },
      },
      issues: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            step: { type: 'string', description: "The student's step this concerns, quoted (LaTeX in $...$)." },
            type: {
              type: 'string',
              enum: ['calculation', 'reasoning', 'justification', 'notation', 'units', 'missing_step', 'final_answer', 'other'],
            },
            severity: { type: 'string', enum: ['minor', 'major'] },
            explanation: { type: 'string' },
            fix: { type: 'string', description: 'What should have been written instead.' },
          },
          required: ['step', 'type', 'severity', 'explanation', 'fix'],
        },
      },
      strengths: { type: 'array', items: { type: 'string' } },
      to_full_points: { type: 'string', description: 'Concrete changes that would earn full points. If the answer already has full points, say so in one short sentence.' },
      improvements: {
        type: 'array',
        description:
          'How to make this answer better, most important first. Give these also when the answer has full points but is not flawless (a full-points answer is often around 90% of a perfect one). Empty only for a truly flawless answer.',
        items: {
          type: 'object',
          properties: {
            priority: {
              type: 'string',
              enum: ['points', 'clarity', 'polish'],
              description: 'points: costs points now; clarity: would make a grader more certain (justification, wording, structure); polish: small things a perfect answer would have.',
            },
            tip: { type: 'string', description: 'What to do, concretely, quoting the step it concerns.' },
            example: { type: 'string', description: 'Optional: how it could be written (LaTeX in $...$), as a sentence or formula the student could use.' },
          },
          required: ['priority', 'tip'],
        },
      },
      quality: {
        type: 'integer',
        description: 'How close the answer is to a model answer, 0..100, judging mathematics and written reasoning together. Full points usually means about 85-100.',
      },
    },
    required: ['points', 'max_points', 'verdict', 'final_answer', 'criteria', 'issues', 'strengths', 'to_full_points', 'improvements', 'quality'],
  },
}

// a task in parts (a, b, c, ...): the same tool, plus points per part; points is then their sum
const PARTS_PROPERTY = {
  type: 'array',
  description: 'Points per part, one entry per part of the task, in order. points must be the sum of these.',
  items: {
    type: 'object',
    properties: {
      label: { type: 'string', description: 'The part label, e.g. "a".' },
      points: { type: 'integer', description: 'Points awarded for this part, 0..max_points of the part.' },
      max_points: { type: 'integer' },
      comments: { type: 'string', description: 'One to three sentences on this part.' },
    },
    required: ['label', 'points', 'max_points', 'comments'],
  },
}
function gradeTool(parts) {
  if (!parts) return GRADE_TOOL
  const schema = GRADE_TOOL.input_schema
  return { ...GRADE_TOOL, input_schema: { ...schema, properties: { ...schema.properties, parts: PARTS_PROPERTY }, required: [...schema.required, 'parts'] } }
}

function systemPrompt(language) {
  return `You are an experienced grader (sensori) of the Finnish matriculation examination (ylioppilastutkinto). You grade one worked answer the way the Matriculation Examination Board's graders would.

Grade the whole solution, not only the final answer. The written explanation counts as much as the formulas, as in the real exam:
- correctness of every step, including equivalence vs implication (⇔ / ⇒) and lost or extraneous solutions;
- whether each essential step is justified (why a rule applies, checking candidates, domain conditions, derivative sign tables, etc.), and justified correctly: a step whose stated reason is wrong (e.g. the wrong theorem, a false claim about the function, a sign table that does not support the conclusion) loses points even when the formula is right;
- whether the explanations in words are correct: a statement in the text that is mathematically false or misleading, a conclusion that does not follow, or a partly wrong explanation lowers the points, just as a wrong formula would;
- whether the reasoning is complete and readable by a grader, with a clearly stated final answer and conclusions written out where the exam expects them;
- notation and units where they matter (physics and chemistry: units, significant figures, sign conventions).

If marking guidelines (hyvän vastauksen piirteet / pisteitysohje) are provided, follow them exactly and map points to their items. Without guidelines, build a fair breakdown in the same style. Award whole points. Do not give credit for steps that are only implied. Errors that carry forward are penalised once, as long as later work is consistent and does not make the problem easier.

The answer was written in the exam's math editor: formulas appear as $LaTeX$ inline, and images are screenshots the student attached (for example graphs from GeoGebra). An automated SymPy step check is included for reference; it can misread notation, so verify its flags yourself before relying on them. Sometimes a Lean check is included too: Lean proved or rejected a formal translation of the steps. A step Lean proved is mathematically valid as translated; a step Lean rejected usually hides a real gap (a lost case, a missing condition), but check it yourself; a step Lean did not formalise says nothing either way. The written explanation is never checked by Lean.

The answer may be written in any language (often Finnish or English, sometimes a mix), and the task statement may be in Finnish or English. The choice of language never matters, and neither do spelling or grammar as long as the meaning is clear. What the text says does matter: judge the content of the explanations exactly as you judge the formulas. Connecting words between formulas in any language (for example ja, eli, joten, siis, tai, Vastaus) are reasoning words like ⇔ and ⇒, and must be used correctly (e.g. "joten"/"so" where only an implication holds is fine, "eli"/"i.e." claims equivalence).

Full points do not require perfection: like the Board's graders, give full points to an answer that is complete and correct in everything essential, even if it could be polished. But always list in improvements what would make it better, also at full points, unless it is truly flawless; and give quality, an honest 0..100 estimate of how close it is to a model answer.

Quote the student's own steps when you point out issues (keep their wording, in whatever language they wrote). Always write all of your own comments, verdicts and suggestions in ${language}, whatever the language of the answer.${
    language === 'Finnish'
      ? ' Write as a Finnish YTL grader (sensori) would: natural Finnish with the correct Finnish mathematical and scientific terms (for example derivaatta, kulmakerroin, merkkikaavio, ääriarvo, nollakohta, määrittelyjoukko, yhtäpitävä, perustelu, yksikkö), not word-for-word translations from English.'
      : ''
  } Respond only by calling the submit_grade tool.`
}

function itemsToText(items) {
  // items: [{kind:'text'|'math'|'image'|'br', value}]
  let out = ''
  for (const it of items) {
    if (it.kind === 'math') out += ` $${it.value}$ `
    else if (it.kind === 'text') out += it.value
    else if (it.kind === 'br') out += '\n'
    else if (it.kind === 'image') out += ` [image ${it.n}] `
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

function imageBlock(src, imgDir) {
  if (src.startsWith('data:')) {
    const m = src.match(/^data:(image\/[a-z+]+);base64,(.*)$/)
    if (!m) return null
    return { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } }
  }
  if (/(^|\/)images\/[^/]+$/.test(src)) {
    const file = path.join(imgDir, path.basename(src))
    if (!fs.existsSync(file)) return null
    const ext = path.extname(file).slice(1)
    const media = ext === 'jpg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : 'image/png'
    return { type: 'image', source: { type: 'base64', media_type: media, data: fs.readFileSync(file).toString('base64') } }
  }
  return null
}

// the Lean result (public/lean.js leanSummary), made by the caller while the answer is the one Lean checked
const leanBlock = (summary) => (String(summary || '').trim() ? `\n\nLEAN CHECK (Lean 4 + Mathlib, the formal steps only):\n${String(summary).slice(0, 4000)}` : '')

function stepCheckSummary(check) {
  const r = check?.results || []
  if (!r.length) return '(not run)'
  return r
    .map((x, i) => `${i + 1}. [${x.status}] $${x.latex}$: ${x.message}`)
    .join('\n')
}

// parts: [{ label, maxPoints, promptItems, items, lastCheck }] for a task in parts (then promptItems is the shared
// introduction and items is usually empty). lang 'fi': the feedback is written in Finnish, otherwise in English;
// the answer itself may be in either language.
async function gradeAnswer({ task, items = [], promptItems = [], parts, imgDir, lang }) {
  const model = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5'
  const language = lang === 'fi' ? 'Finnish' : 'English'
  parts = Array.isArray(parts) && parts.length ? parts : null
  const maxPoints = parts ? parts.reduce((a, p) => a + (Number(p.maxPoints) || 0), 0) || 12 : Number(task.maxPoints) || 12

  // number images across prompt and answer so the text can refer to them
  let n = 0
  const images = []
  for (const list of [promptItems, items, ...(parts || []).flatMap((p) => [p.promptItems || [], p.items || []])]) {
    for (const it of list) {
      if (it.kind === 'image') {
        it.n = ++n
        images.push(it)
      }
    }
  }

  const head = `TASK: ${task.title} (${task.subject}${task.source ? ', ' + task.source : ''})
Maximum points: ${maxPoints}${parts ? ` (${parts.map((p) => `${p.label}) ${Number(p.maxPoints) || 0} p`).join(', ')})` : ''}
`
  const guidelines = `MARKING GUIDELINES:
${(task.guidelines || '').trim() || '(none provided)'}`
  const text = parts
    ? `${head}
This task is in ${parts.length} parts. Grade each part against its own maximum and give the points per part in "parts"; points is their sum. A mistake carried from an earlier part into a later one is penalised once.

TASK STATEMENT (shared introduction):
${itemsToText(promptItems) || '(none)'}

${guidelines}
${itemsToText(items) ? `\nSTUDENT'S GENERAL NOTES:\n${itemsToText(items)}\n` : ''}${parts
        .map(
          (p) => `
=== PART ${p.label}) (max ${Number(p.maxPoints) || 0} points) ===
STATEMENT:
${itemsToText(p.promptItems || []) || '(see the introduction)'}

STUDENT ANSWER:
${itemsToText(p.items || []) || '(empty)'}

AUTOMATED STEP CHECK (SymPy, may misread notation):
${stepCheckSummary(p.lastCheck)}${leanBlock(p.leanSummary)}`,
        )
        .join('\n')}`
    : `${head}
TASK STATEMENT:
${itemsToText(promptItems) || '(no statement given; infer the task from the answer and say so in the verdict)'}

${guidelines}

STUDENT ANSWER:
${itemsToText(items) || '(empty)'}

AUTOMATED STEP CHECK (SymPy, may misread notation):
${stepCheckSummary(task.lastCheck)}${leanBlock(task.leanSummary)}`

  const content = [{ type: 'text', text }]
  for (const img of images) {
    const block = imageBlock(img.value, imgDir)
    if (block) {
      content.push({ type: 'text', text: `[image ${img.n}]` })
      content.push(block)
    }
  }

  if (process.env.GRADER_MOCK === '1') {
    return { model: 'mock', usage: null, grade: normalise(mockGrade(maxPoints, parts, language), maxPoints, parts), request: text }
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error('No ANTHROPIC_API_KEY found. Add it to the .env file in the app folder and restart.')
  }

  const Anthropic = require('@anthropic-ai/sdk')
  const client = new Anthropic.default({ apiKey: process.env.ANTHROPIC_API_KEY })
  const request = {
    model,
    max_tokens: 16000,
    system: systemPrompt(language) + '\n\nAlways answer by calling the submit_grade tool exactly once.',
    tools: [gradeTool(parts)],
    tool_choice: { type: 'tool', name: 'submit_grade' },
    messages: [{ role: 'user', content }],
  }
  let msg
  try {
    msg = await client.messages.create(request)
  } catch (e) {
    // some models (e.g. with built-in reasoning) refuse a forced tool choice: let the model pick, it is told to use the tool
    if (!/tool_choice/.test(String(e.message || e))) throw e
    msg = await client.messages.create({ ...request, tool_choice: { type: 'auto' } })
  }
  // The answer must be a complete grade. A model now and then leaves the tool call out, or sends one with fields
  // missing or garbled; such an answer is never stored as a grading (it would read as 0 points): it is asked for
  // again, twice at most, and then the grading fails with a message instead.
  let problem = ''
  for (let attempt = 0; ; attempt++) {
    const tool = msg.content.find((b) => b.type === 'tool_use')
    const grade = tool ? repair(tool.input) : null
    problem = grade ? gradeProblem(grade, parts) : 'no grade in the answer'
    if (!problem) return { model: msg.model, usage: msg.usage, grade: normalise(grade, maxPoints, parts) }
    console.error(`grader: incomplete answer from the model (${problem})${attempt < 2 ? ', asking again' : ''}`)
    if (attempt >= 2) break
    msg = await client.messages.create(attempt === 0 ? request : { ...request, tool_choice: { type: 'auto' } }).catch((e) => {
      if (!/tool_choice/.test(String(e.message || e))) throw e
      return client.messages.create({ ...request, tool_choice: { type: 'auto' } })
    })
  }
  throw new Error('The grader returned an incomplete grade three times. Nothing was saved: try again in a moment.')
}

// a field the model sent as JSON text instead of the value itself is read back into the value
const LISTS = ['criteria', 'issues', 'strengths', 'improvements', 'parts']
function repair(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const grade = { ...input }
  for (const k of [...LISTS, 'final_answer']) {
    if (typeof grade[k] !== 'string' || !/^\s*[[{]/.test(grade[k])) continue
    try {
      grade[k] = JSON.parse(grade[k])
    } catch {}
  }
  return grade
}

// What is wrong with a grade as the model sent it ('' when it is complete): every part of the result the page
// shows has to be there and of the right kind, and a task in parts needs the points of each part.
function gradeProblem(grade, parts) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v)
  if (!grade || typeof grade !== 'object') return 'not an object'
  if (!num(grade.points)) return 'points missing'
  if (typeof grade.verdict !== 'string' || !grade.verdict.trim()) return 'verdict missing'
  const fa = grade.final_answer
  if (!fa || typeof fa !== 'object' || typeof fa.stated !== 'boolean') return 'final_answer missing'
  for (const k of ['criteria', 'issues', 'strengths', 'improvements']) if (!Array.isArray(grade[k])) return `${k} missing`
  if (grade.criteria.some((c) => !c || typeof c !== 'object' || !num(c.awarded) || !num(c.possible))) return 'criteria without points'
  if (parts) {
    if (!Array.isArray(grade.parts) || grade.parts.length < parts.length) return 'points per part missing'
    if (grade.parts.some((p) => !p || typeof p !== 'object' || !num(p.points))) return 'a part without points'
  }
  return ''
}

// whole points within the maximum; with parts, each part within its own maximum and points = their sum
function normalise(grade, maxPoints, parts) {
  const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)))
  if (parts) {
    const given = Array.isArray(grade.parts) ? grade.parts : []
    grade.parts = parts.map((p, i) => {
      const g = given.find((x) => String(x?.label).replace(/\)$/, '').trim() === String(p.label)) || given[i] || {}
      const max = Number(p.maxPoints) || 0
      return { label: p.label, points: clamp(g.points, max), max_points: max, comments: typeof g.comments === 'string' ? g.comments : '' }
    })
    grade.points = grade.parts.reduce((a, p) => a + p.points, 0)
  } else {
    delete grade.parts
    grade.points = clamp(grade.points, maxPoints)
  }
  grade.max_points = maxPoints
  return grade
}

function mockGrade(maxPoints, parts, language) {
  if (language === 'Finnish') {
    return {
      ...mockGrade(maxPoints, parts),
      verdict: 'Testiarviointi (GRADER_MOCK=1). Menetelmä on oikea, mutta yksi vaihe on perustelematta.',
      to_full_points: 'Perustele ääriarvojen laatu merkkikaaviolla.',
    }
  }
  if (parts) {
    return {
      ...mockGrade(maxPoints),
      parts: parts.map((p, i) => ({ label: p.label, points: Math.max(0, (Number(p.maxPoints) || 0) - (i === 0 ? 0 : 1)), max_points: Number(p.maxPoints) || 0, comments: i === 0 ? 'Correct and justified.' : 'One step lacks justification.' })),
    }
  }
  return {
    points: Math.max(0, maxPoints - 3),
    max_points: maxPoints,
    verdict: 'Mock grading (GRADER_MOCK=1). The method is right but one step lacks justification.',
    final_answer: { stated: true, correct: true, comment: 'Final answer $x = 2$ is stated clearly.' },
    criteria: [
      { criterion: 'Derivative computed', awarded: 2, possible: 2, comment: '$f\'(x) = 3x^2 - 3$ is correct.' },
      { criterion: 'Zeros of derivative', awarded: 2, possible: 2, comment: 'Both zeros found.' },
      { criterion: 'Nature of extrema justified', awarded: 0, possible: 2, comment: 'No sign table.' },
    ],
    issues: [
      {
        step: '$x^2 = 1$',
        type: 'justification',
        severity: 'major',
        explanation: 'The type of each extremum is not justified.',
        fix: 'Add a sign table of $f\'(x)$ or use the second derivative.',
      },
    ],
    strengths: ['Clear structure'],
    to_full_points: 'Justify the type of each extremum with a sign table.',
    improvements: [
      { priority: 'points', tip: 'Justify the type of each extremum: add a sign table of $f\'(x)$.', example: '$f\'(x) > 0$ when $x < -1$, $f\'(x) < 0$ when $-1 < x < 1$, so $x = -1$ is a local maximum.' },
      { priority: 'clarity', tip: 'Write "⇔" between $3x^2 - 3 = 0$ and $x^2 = 1$ so the equivalence is explicit.' },
      { priority: 'polish', tip: 'State the final answer as a full sentence.' },
    ],
    quality: 70,
  }
}

module.exports = { gradeAnswer, itemsToText, gradeProblem, repair, normalise }
