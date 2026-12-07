// C: the Lean route end to end on the local Worker (scripted Claude, real Lean): statement, approve, run
const APP = process.env.APP || 'http://localhost:8787'
const j = async (method, path, body) => { const r = await fetch(APP + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => ({})) } }
const ok = (n, c, x = '') => console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  · ' + x : ''}`)
const math = (l) => ({ kind: 'math', value: l })
const prompt = [{ kind: 'text', value: 'Solve ' }, math('\\sqrt{x+3}=x-3'), { kind: 'text', value: '.' }]
const { data: t } = await j('POST', '/api/tasks', { title: 'Root equation', subject: 'Mathematics (long)', promptHtml: 'Solve <img src="/math.svg?latex=x" alt="\\sqrt{x+3}=x-3">.' })
ok('task created', t.id, t.id)
let r = await j('POST', `/api/tasks/${t.id}/lean`, { action: 'run', items: [] })
ok('run before approval is refused (409)', r.status === 409, JSON.stringify(r.data))
r = await j('POST', `/api/tasks/${t.id}/lean`, { action: 'statement', promptItems: prompt, lang: 'en' })
ok('statement formalised, with ANSWER, not approved', r.status === 200 && r.data.lean.statement.includes('ANSWER') && r.data.lean.approvedAt === null, JSON.stringify(r.data).slice(0, 200))
const st = r.data.lean.statement
r = await j('POST', `/api/tasks/${t.id}/lean`, { action: 'approve', statement: st + ' ' })
ok('approve refuses a different statement', r.status === 409)
r = await j('POST', `/api/tasks/${t.id}/lean`, { action: 'approve', statement: st })
ok('approve', r.status === 200 && r.data.lean.approvedAt)
const wrong = ['\\sqrt{x+3}=x-3', 'x+3=(x-3)^2', 'x^2-7x+6=0', 'x=1 \\lor x=6'].map(math)
r = await j('POST', `/api/tasks/${t.id}/lean`, { action: 'run', promptItems: prompt, items: wrong, lang: 'en' })
const run = r.data.lean?.lastRun
ok('run: the squaring step (2) is ✗, the others ✓', run && run.results.map((x) => x.status).join(',') === 'ok,fail,ok,ok', run && run.results.map((x) => x.status).join(','))
ok('run: not proved, with an explanation for step 2', run && !run.proved && /only an implication/.test(run.results[1].explanation), run?.results?.[1]?.explanation)
ok('run: Lean and Mathlib versions recorded', run && run.leanVersion === '4.36.0' && /^[0-9a-f]{12}$/.test(run.mathlibRev), `${run?.leanVersion} ${run?.mathlibRev}`)
ok('run: the Lean file has the statement with the answer', run && run.source.includes('(({1, 6}) : Set ℝ)'))
const back = (await j('GET', `/api/tasks/${t.id}`)).data
ok('stored on the task (lean.lastRun)', back.lean?.lastRun?.at === run?.at)
const right = ['\\sqrt{x+3}=x-3', 'x+3=(x-3)^2 \\land x-3\\ge 0', 'x^2-7x+6=0 \\land x\\ge 3', '(x=1 \\lor x=6) \\land x\\ge 3', 'x=6'].map(math)
r = await j('POST', `/api/tasks/${t.id}/lean`, { action: 'run', promptItems: prompt, items: right, lang: 'en' })
ok('the correct chain: proved, every step ✓', r.data.lean?.lastRun?.proved && r.data.lean.lastRun.results.every((x) => x.status === 'ok'), r.data.lean?.lastRun?.results?.map((x) => x.status).join(','))
await j('PUT', `/api/tasks/${t.id}`, { promptHtml: 'Solve <img src="/math.svg?latex=x" alt="\\sqrt{x+3}=x-2">.' })
const ed = (await j('GET', `/api/tasks/${t.id}`)).data
ok('editing the statement clears the approval, keeps the last run', ed.lean.approvedAt === null && ed.lean.statementEdited && ed.lean.lastRun)
r = await j('POST', `/api/tasks/${t.id}/lean`, { action: 'run', promptItems: prompt, items: right })
ok('... and a run needs a new approval', r.status === 409)
const calls = await (await fetch('http://127.0.0.1:5591/calls')).json()
ok('every Claude call used structured outputs', calls.length >= 4 && calls.every((c) => c.hasSchema), calls.map((c) => c.kind).join(','))
