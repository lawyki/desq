// Turns a study file from Google Drive (PDF, image or plain text) into separate Desq tasks with the Claude API.
// Used by the Worker (cloud/worker.js, POST /api/drive-import).

const SUBJECTS = ['Mathematics (long)', 'Mathematics (short)', 'Physics', 'Chemistry', 'Biology', 'Other']

const TOOL = {
  name: 'submit_tasks',
  description: 'Submit the tasks found in the file.',
  input_schema: {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            number: { type: 'string', description: 'The task number or label as in the file (e.g. "3", "2.4", "B7"); "1", "2", ... if the file has none.' },
            title: { type: 'string', description: 'A short English title describing the task, e.g. "Extreme values of a cubic".' },
            statement: { type: 'string', description: 'The full task statement. Formulas in LaTeX between $...$. Paragraphs separated by a blank line.' },
            statementFi: { type: 'string', description: 'The same statement in Finnish (only when asked for), with correct Finnish math terms.' },
            maxPoints: { type: 'integer', description: 'Points for the task if the file says; otherwise 12.' },
            subject: { type: 'string', enum: SUBJECTS },
            solution: { type: 'string', description: 'The answer, solution or marking notes for this task if the file contains them (LaTeX in $...$); empty if not.' },
          },
          required: ['number', 'title', 'statement', 'maxPoints', 'subject', 'solution'],
        },
      },
    },
    required: ['tasks'],
  },
}

function system(bilingual) {
  return `You read a study file (exam, problem set, worksheet or notes) and list the separate tasks in it, for a student who will solve each one in a math notebook.

- One task per exercise. Keep the sub-parts of one exercise (a), b), c) ...) together in the same task.
- Copy each statement faithfully and completely, with all numbers and conditions. Do not solve anything and do not invent tasks. Skip pure theory, examples that are already worked through, and headings.
- Write every formula in LaTeX between $...$ (standard LaTeX that MathJax understands: \\frac, \\sqrt, ^, _, \\int, \\lim, \\cdot, \\le ...). Plain words stay outside the $...$.
- ${bilingual ? 'statement is in English (translate it if the file is in Finnish or another language) and statementFi is the same task in Finnish, with the correct Finnish math terms (derivaatta, kulmakerroin, määrätty integraali, nollakohta, määrittelyjoukko ...).' : 'statement is in the language of the file. Leave statementFi out.'}
- If the file also gives the answer, a solution or marking notes for a task, put them in solution; otherwise leave solution empty. Never put them in the statement.
- If a task refers to a figure you cannot reproduce, describe the figure briefly in the statement in square brackets.
- If the file has no tasks at all, return an empty list.
Respond only by calling the submit_tasks tool.`
}

export async function extractTasks({ name, text, pdfBase64, image, bilingual, apiKey, model, baseUrl, fetchImpl = fetch }) {
  if (!apiKey) throw new Error('No ANTHROPIC_API_KEY: reading files is off.')
  const content = []
  if (pdfBase64) content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 } })
  if (image?.data) content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType || 'image/png', data: image.data } })
  if (text) content.push({ type: 'text', text: `FILE CONTENT:\n${String(text).slice(0, 400000)}` })
  if (!content.length) throw new Error('The file is empty or could not be read.')
  content.push({ type: 'text', text: `File name: ${name || '(unknown)'}\nList the tasks in this file.` })

  const res = await fetchImpl(`${baseUrl || 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: model || 'claude-sonnet-5-5',
      max_tokens: 32000,
      system: system(bilingual),
      tools: [TOOL],
      tool_choice: { type: 'tool', name: 'submit_tasks' },
      messages: [{ role: 'user', content }],
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`Reading the file failed (${res.status}): ${data?.error?.message || 'API error'}`)
  const tool = (data.content || []).find((b) => b.type === 'tool_use')
  if (!tool) throw new Error('Could not find tasks in the file.')
  if (data.stop_reason === 'max_tokens') throw new Error('The file has too many tasks to read at once; split it into smaller files.')
  return (tool.input.tasks || []).slice(0, 60).map((t, i) => ({
    number: String(t.number || i + 1).slice(0, 20),
    title: String(t.title || `Task ${i + 1}`).slice(0, 200),
    statement: String(t.statement || ''),
    statementFi: bilingual ? String(t.statementFi || '') : '',
    maxPoints: Math.max(1, Math.min(60, Math.round(Number(t.maxPoints) || 12))),
    subject: SUBJECTS.includes(t.subject) ? t.subject : 'Mathematics (long)',
    solution: String(t.solution || ''),
  }))
}

// "text with $latex$" -> the editor's HTML (formulas as <img src="/math.svg?latex=...">)
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
export function statementToHtml(s) {
  return String(s || '')
    .trim()
    .split(/(\$\$[^$]+\$\$|\$[^$]+\$)/g)
    .map((part) => {
      const m = part.match(/^\$\$?([^$]+?)\$?\$$/)
      if (m && part.length > 2) {
        const latex = m[1].trim()
        return `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${escHtml(latex)}">`
      }
      return escHtml(part).replace(/\n/g, '<br>')
    })
    .join('')
}
