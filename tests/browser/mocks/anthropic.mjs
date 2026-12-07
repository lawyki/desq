// A mock of the Messages API for local tests: answers submit_tasks with one plain task and one in parts
import http from 'node:http'
const calls = []
const tasks = [
  { number: '1', title: 'Plain task', statement: 'Solve $x+1=2$.', statementFi: 'Ratkaise $x+1=2$.', maxPoints: 6, subject: 'Mathematics (long)', solution: '$x=1$' },
  {
    number: '2', title: 'Task in parts', statement: 'Let $f(x)=x^3-3x$.', statementFi: 'Olkoon $f(x)=x^3-3x$.', maxPoints: 12, subject: 'Mathematics (long)', solution: '',
    parts: [
      { label: 'a', statement: 'Find the zeros.', statementFi: 'Etsi nollakohdat.', maxPoints: 4, solution: '$x=0, \\pm\\sqrt3$' },
      { label: 'b)', statement: 'Find the extreme values.', statementFi: 'Etsi ääriarvot.', maxPoints: 8, solution: '' },
    ],
  },
]
http
  .createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (req.url === '/calls') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ topics: calls.filter((c) => c.tools?.[0]?.name === 'submit_topics').length }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      let req0 = {}
      try {
        req0 = JSON.parse(body)
      } catch {}
      calls.push(req0)
      if (req0.tools?.[0]?.name === 'submit_topics') {
        // the progress page: every comment line "n. [task] (type, severity) text" grouped by its type
        const by = {}
        for (const line of String(req0.messages?.[0]?.content || '').split('\n')) {
          const m = /^(\d+)\. \[[^\]]*\] \((\w+),/.exec(line)
          if (m) (by[m[2]] ||= []).push(Number(m[1]))
        }
        const fi = /advice in Finnish/.test(req0.system || '')
        const topics = Object.entries(by).map(([type, items]) => ({ topic: (fi ? 'Aihe: ' : 'Topic: ') + type, advice: fi ? 'Harjoittele.' : 'Practise it.', items }))
        res.end(JSON.stringify({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'submit_topics', input: { topics } }] }))
        return
      }
      res.end(JSON.stringify({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'submit_tasks', input: { tasks } }] }))
    })
  })
  .listen(5591, '127.0.0.1')
