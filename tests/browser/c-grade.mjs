// C: a grading of the root equation task (2026-12-07-ln0001, made by c-lean.mjs) sends the grader the Lean summary
// while the answer matches the verified one, and none once it changes. Needs a Lean config (start.sh lean) and APP.
const APP = process.env.APP || 'http://localhost:8787'
const math = (l) => ({ kind: 'math', value: l })
const RIGHT = ['\\sqrt{x+3}=x-3', 'x+3=(x-3)^2 \\land x-3\\ge 0', 'x^2-7x+6=0 \\land x\\ge 3', '(x=1 \\lor x=6) \\land x\\ge 3', 'x=6'].map(math)
const r = await fetch(APP + '/api/tasks/2026-12-07-ln0001/grade', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: RIGHT, lang: 'en' }) })
console.log('grade status', r.status)
const calls = await (await fetch('http://127.0.0.1:5591/calls')).json()
const g = calls.filter((c) => c.kind === 'other').pop()
const t = g?.text || ''
console.log(/LEAN CHECK/.test(t) ? 'PASS  the grader got the Lean summary' : 'FAIL  no Lean summary in the grading request')
console.log(t.slice(t.indexOf('LEAN CHECK'), t.indexOf('LEAN CHECK') + 700).replace(/\\n/g, '\n'))
const r2 = await fetch(APP + '/api/tasks/2026-12-07-ln0001/grade', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: RIGHT.slice(0, 4), lang: 'en' }) })
const calls2 = await (await fetch('http://127.0.0.1:5591/calls')).json()
const g2 = calls2.filter((c) => c.kind === 'other').pop()
console.log(g2 && g2 !== g && !/LEAN CHECK/.test(g2.text) ? 'PASS  a changed answer: no Lean summary' : 'FAIL  changed answer still sent a Lean summary', r2.status)
