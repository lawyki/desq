// A scripted Messages API for the Lean flow (structured outputs): the statement, the faithful translation and the
// explanation come from checker/lean-tests/tasks.mjs, so Lean itself (the real checker) decides what passes.
import http from 'node:http'
import { TASKS } from '../../../checker/lean-tests/tasks.mjs'

const PORT = Number(process.env.PORT || 5591)
const calls = []
const norm = (s) => String(s).replace(/\s+/g, '')
const reply = (res, obj) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ id: 'msg_mock', model: 'mock', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }], usage: { input_tokens: 1, output_tokens: 1 } }))
}

function statementFor(text, sys) {
  if (/triangle|kolmio/i.test(text)) return { suitable: false, reason: 'The task depends on a figure (synthetic geometry), which Lean cannot state faithfully here.', statement: '', readable: '', answerType: '' }
  const t = /sqrt\{?x\s*\+\s*3|√\(x \+ 3\)/.test(text) ? TASKS.find((x) => x.id === 'root-equation') : TASKS.find((x) => x.id === 'quadratic')
  const fi = /Lean todistaa/.test(sys)
  return { suitable: true, statement: t.statement, readable: (fi ? 'Lean todistaa: ' : 'Lean will prove: ') + (t.id === 'root-equation' ? 'for every real number x with x + 3 ≥ 0, √(x + 3) = x − 3 exactly when x is in your answer set.' : 'for every real number x, x² − 5x + 6 = 0 exactly when x is in your answer set.'), answerType: 'Set ℝ' }
}

function translate(text) {
  const block = text.split("THE STUDENT'S STEPS:\n")[1]?.split('\n\nTHE WHOLE ANSWER')[0] || ''
  const steps = [...block.matchAll(/^\d+\. (?:\[[^\]]*\] )?\$(.*)\$$/gm)].map((m) => m[1])
  const t = TASKS.find((x) => x.steps.length === steps.length && x.steps.every((s, i) => norm(s) === norm(steps[i])))
  if (!t) return { suitable: false, reason: `Mock: no scripted translation for these steps: ${steps.join(' | ')}`, answer: '', answerReadable: '', lines: [], skipped: [] }
  return { suitable: true, reason: '', answer: t.answer || '', answerReadable: t.answer ? t.answer.replace(/[{}]/g, '').replace(/, /g, ' or ') : '', lines: t.lines, skipped: [] }
}

function explain(text) {
  const steps = [...text.matchAll(/^step (\d+):$/gm)].map((m) => Number(m[1]))
  return {
    steps: steps.map((step) => ({ step, verdict: 'gap', explanation: step === 0 ? 'The final answer does not match the steps.' : 'Squaring both sides is only an implication: x = 1 gives √4 = 2 but x − 3 = −2. Check the candidates in the original equation.', lines: [] })),
    helpers: [],
  }
}

http
  .createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (req.url === '/calls') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(calls))
        return
      }
      let r = {}
      try {
        r = JSON.parse(body)
      } catch {}
      const sys = String(r.system || '')
      const text = typeof r.messages?.[0]?.content === 'string' ? r.messages[0].content : JSON.stringify(r.messages?.[0]?.content || '')
      const kind = sys.startsWith('You formalise') ? 'statement' : sys.startsWith('You translate') ? 'translate' : sys.startsWith('Lean rejected') ? 'explain' : 'other'
      calls.push({ kind, hasSchema: Boolean(r.output_config?.format?.schema), model: r.model, ...(kind === 'other' ? { text: text.slice(0, 20000) } : {}) })
      if (kind === 'statement') return reply(res, statementFor(text, sys))
      if (kind === 'translate') return reply(res, translate(text))
      if (kind === 'explain') return reply(res, explain(text))
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'mock: unexpected request' } }))
    })
  })
  .listen(PORT, '127.0.0.1', () => console.log('anthropic-lean mock on', PORT))
