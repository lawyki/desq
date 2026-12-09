// Lobbies: the content in lobbies/ is complete (both languages, guidelines starting with "Answer:", valid levels,
// topics that exist, coverage in both directions, unique packRefs), and the shared rules (public/lobbies.js) behave.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadLobbies, catalogEntry, writeLobbyData } from '../extras/lobbies.mjs'
import * as L from '../public/lobbies.js'

test('lobbies/: every file passes the content contract', () => {
  const { lobbies, errors } = loadLobbies()
  assert.deepEqual(errors, [], 'content problems:\n' + errors.join('\n'))
  assert.ok(lobbies.length >= 1, 'at least one lobby')
  for (const l of lobbies) {
    for (const tp of l.topics) {
      assert.ok(tp.sets.length, `${l.id}/${tp.id} has tasks`)
      for (const ps of tp.sets) {
        assert.equal(ps.mode, L.levelMode(l.kind, ps.level))
        for (const t of ps.tasks) {
          assert.match(t.packRef, L.PACKREF_RE)
          assert.ok(t.promptHtml || t.parts?.length, `${t.packRef}: editor HTML`)
          assert.ok(t.promptHtmlFi || t.parts?.length, `${t.packRef}: Finnish editor HTML`)
          assert.ok(t.answer, `${t.packRef}: the answer line`)
        }
      }
    }
  }
})

test('the catalog carries every set and its packRefs, and no task text', () => {
  const { lobbies } = loadLobbies()
  const c = catalogEntry(lobbies[0])
  assert.equal(c.taskCount, lobbies[0].topics.reduce((a, tp) => a + tp.sets.reduce((b, ps) => b + ps.tasks.length, 0), 0))
  assert.ok(!JSON.stringify(c).includes('promptMd'))
  assert.ok(c.topics.every((tp) => tp.sets.every((ps) => ps.refs.length && ps.name)))
})

// a small lobby in a temporary folder, to see each rule fail
function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobbies-'))
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), typeof body === 'string' ? body : JSON.stringify(body))
  }
  return dir
}
const task = ({ fm = '', en = 'Solve $x^2=4$.', fi = 'Ratkaise $x^2=4$.', guide = 'Answer: x = ±2.\n6 p: both roots.' } = {}) =>
  `---\ndesq: 1\n${fm}maxPoints: 6\n---\n\n# A task\n\n## Task (EN)\n\n${en}\n\n## Task (FI)\n\n${fi}\n\n## Marking guidelines\n\n${guide}\n\n## Answer\n`
const lobbyJson = (extra = {}) => ({
  id: 'demo', title: 'Demo', courses: ['MAA02'], kind: 'school', blurb: 'A demo.', intro: 'Intro **text**.',
  topics: [{ id: 'quad', title: 'Quadratic equations', blurb: 'b' }, { id: 'roots', title: 'Roots', blurb: 'b' }],
  covers: [{ item: 'MAA02 §2 · quadratics', topics: ['quad'] }, { item: 'MAA02 §7 · roots', topics: ['roots'] }],
  ...extra,
})

test('a complete fixture lobby passes and builds in order: I, II, III, mechanical, set 2 after set 1', () => {
  const dir = fixture({
    'index.json': ['demo'],
    'demo/lobby.json': lobbyJson(),
    'demo/quad/m-01-long.md': task(),
    'demo/quad/2-01-yo.md': task({ fm: 'lobby: demo\ntopic: quad\nlevel: 2\ngradingMode: scored\n' }),
    'demo/quad/1-02-second.md': task(),
    'demo/quad/1-01-first.md': task(),
    'demo/quad/1s2-01-more.md': task(),
    'demo/quad/pink-01-hard.md': task(),
    'demo/roots/1-01-surd.md': task(),
  })
  const { lobbies, errors } = loadLobbies(dir)
  assert.deepEqual(errors, [])
  const quad = lobbies[0].topics[0]
  assert.deepEqual(quad.sets.map((s) => s.name), ['Quadratic equations I', 'Quadratic equations I · set 2', 'Quadratic equations II', 'Quadratic equations III', 'Quadratic equations · mechanical'])
  assert.deepEqual(quad.sets[0].tasks.map((t) => t.packRef), ['demo/quad/1-01-first', 'demo/quad/1-02-second'])
  assert.deepEqual(quad.sets.map((s) => s.mode), ['drill', 'drill', 'scored', 'drill', 'drill'])
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lobby-data-'))
  writeLobbyData(out, dir)
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'))[0].id, 'demo')
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'demo.json'), 'utf8')).topics[0].sets[0].tasks[0].title, 'A task')
})

test('every broken rule is reported, file by file', () => {
  const dir = fixture({
    'index.json': ['demo'],
    'demo/lobby.json': lobbyJson({ covers: [{ item: 'MAA02 §2 · quadratics', topics: ['quad', 'empty'] }], topics: [...lobbyJson().topics, { id: 'empty', title: 'Empty', blurb: '' }] }),
    'demo/quad/1-01-no-finnish.md': task({ fi: '' }),
    'demo/quad/1-02-no-answer.md': task({ guide: '6 p: both roots.' }),
    'demo/quad/3-01-bad-level.md': task(),
    'demo/quad/1-02-same-number.md': task(),
    'demo/quad/2-01-drill.md': task({ fm: 'gradingMode: drill\n' }),
    'demo/quad/1-03-elsewhere.md': task({ fm: 'topic: roots\n' }),
    'demo/roots/1-01-surd.md': task(),
    'demo/stray/1-01-x.md': task(),
  })
  const { errors } = loadLobbies(dir)
  const has = (re) => assert.ok(errors.some((e) => re.test(e)), `expected ${re} in:\n${errors.join('\n')}`)
  has(/1-01-no-finnish\.md: the Finnish statement/)
  has(/1-02-no-answer\.md: the marking guidelines do not start with "Answer:"/)
  has(/3-01-bad-level\.md: the file name is not/)
  has(/number 2 is used twice/)
  has(/2-01-drill\.md: gradingMode "drill": a level 2 task in a school lobby is scored/)
  has(/1-03-elsewhere\.md: front matter topic "roots" is not quad/)
  has(/stray\/: this folder is not a topic/)
  has(/covers "MAA02 §2 · quadratics" names the topic "empty", which has no tasks/)
  has(/topic "roots" is not named by any covers item/)
  assert.throws(() => writeLobbyData(fs.mkdtempSync(path.join(os.tmpdir(), 'x-')), dir), /problem/)
})

test('purple lobbies are always drill; a lobby folder must be in index.json', () => {
  const dir = fixture({
    'index.json': ['uni'],
    'uni/lobby.json': { ...lobbyJson(), id: 'uni', kind: 'purple', courses: [], topics: [{ id: 'quad', title: 'Q', blurb: '' }], covers: [{ item: 'x', topics: ['quad'] }] },
    'uni/quad/2-01-scored.md': task({ fm: 'gradingMode: scored\n' }),
    'extra/lobby.json': lobbyJson(),
  })
  const { errors } = loadLobbies(dir)
  assert.ok(errors.some((e) => /gradingMode "scored": a level 2 task in a purple lobby is drill/.test(e)), errors.join('\n'))
  assert.ok(errors.some((e) => /extra\/: not listed in index\.json/.test(e)))
})

test('set names, levels and packRefs', () => {
  assert.equal(L.setName('Quadratic equations', '1'), 'Quadratic equations I')
  assert.equal(L.setName('Quadratic equations', '2'), 'Quadratic equations II')
  assert.equal(L.setName('Quadratic equations', 'pink'), 'Quadratic equations III')
  assert.equal(L.setName('Quadratic equations', 'm'), 'Quadratic equations · mechanical')
  assert.equal(L.setName('Quadratic equations', '2', 2), 'Quadratic equations II · set 2')
  assert.deepEqual(L.parsePackFile('2s2-03-two-roots.md'), { level: '2', setNo: 2, nn: 3, slug: 'two-roots' })
  assert.equal(L.parsePackFile('3-01-x.md'), null)
  assert.deepEqual(L.parsePackRef('algebra-1/quadratic/pink-01-odd'), { lobby: 'algebra-1', topic: 'quadratic', level: 'pink', setNo: 1, nn: 1, slug: 'odd' })
  assert.equal(L.levelMode('school', '2'), 'scored')
  assert.equal(L.levelMode('purple', '2'), 'drill')
  assert.deepEqual(L.LEVEL_ORDER.map(L.levelShort), ['I', 'II', 'III', 'M'])
})

const demoLobby = {
  id: 'demo', title: 'Demo', courses: ['MAA02'], kind: 'school',
  topics: [
    { id: 'quad', title: 'Quadratic equations', sets: [
      { level: '1', setNo: 1, tasks: [{ packRef: 'demo/quad/1-01-a' }, { packRef: 'demo/quad/1-02-b' }, { packRef: 'demo/quad/1-03-c' }] },
      { level: '2', setNo: 1, tasks: [{ packRef: 'demo/quad/2-01-d' }] },
    ] },
    { id: 'roots', title: 'Roots', sets: [{ level: 'm', setNo: 1, tasks: [{ packRef: 'demo/roots/m-01-e' }] }] },
  ],
}

test('Add and Update: only missing sets and tasks, matched by key and packRef', () => {
  const none = L.addPlan(demoLobby, [], [])
  assert.deepEqual(none.map((p) => [p.key, p.create.title, p.missing.length]), [
    ['demo/quad/1/1', 'Quadratic equations I', 3],
    ['demo/quad/2/1', 'Quadratic equations II', 1],
    ['demo/roots/m/1', 'Roots · mechanical', 1],
  ])
  assert.deepEqual(none[1].create, { title: 'Quadratic equations II', subject: 'Mathematics (long)', course: 'MAA02', lobby: 'demo', topic: 'quad', level: '2' })
  // the student already has set I with two of its tasks; one of them was moved to another set
  const sets = [{ id: 's1', title: 'My renamed set', lobby: 'demo', topic: 'quad', level: '1', taskIds: ['t1'] }]
  const tasks = [{ id: 't1', packRef: 'demo/quad/1-01-a', setId: 's1' }, { id: 't2', packRef: 'demo/quad/1-03-c', setId: 'other' }]
  const plan = L.addPlan(demoLobby, sets, tasks, { topic: 'quad', level: '1' })
  assert.equal(plan.length, 1)
  assert.equal(plan[0].set.id, 's1')
  assert.equal(plan[0].create, null)
  assert.deepEqual(plan[0].missing.map((t) => t.packRef), ['demo/quad/1-02-b'])
  assert.equal(L.addPlan(demoLobby, sets, tasks, { topic: 'roots' }).length, 1)
  // the body of a new pack task: scored at level II, its packRef, its set
  const body = L.taskBody(demoLobby, demoLobby.topics[0].sets[1], { packRef: 'demo/quad/2-01-d', title: 'T', maxPoints: 12, promptHtml: 'x', promptHtmlFi: 'y', guidelines: 'Answer: 1' }, 's2')
  assert.equal(body.gradingMode, 'scored')
  assert.equal(body.packRef, 'demo/quad/2-01-d')
  assert.equal(body.setId, 's2')
  assert.equal(L.setFields({ ...demoLobby, kind: 'purple' }, demoLobby.topics[0], demoLobby.topics[0].sets[0]).tier, 'purple')
})

test('the merged order keeps pack order and the student’s own tasks in place', () => {
  const refOf = (id) => ({ a: 'r1', b: 'r2', c: 'r3' })[id]
  // the set was [c, mine, a]; b was just appended
  assert.deepEqual(L.mergedOrder(['c', 'mine', 'a', 'b'], refOf, ['r1', 'r2', 'r3']), ['a', 'mine', 'b', 'c'])
})

test('progress: done/total with the missing pack tasks, average, scored average', () => {
  const rows = [
    { lastScore: 6, maxPoints: 12, gradingMode: 'scored', officialPoints: 6 },
    { lastScore: 12, maxPoints: 12 },
    { lastScore: null, maxPoints: 12 },
  ]
  assert.deepEqual(L.progressOf(rows, 2), { done: 2, total: 5, avg: 75, scoredAvg: 50 })
  const sets = [{ id: 's1', lobby: 'demo', topic: 'quad', level: '1', taskIds: ['t1'] }, { id: 's9', lobby: 'demo', topic: 'quad', level: '1', setNo: 3, taskIds: ['t9'] }]
  const byId = { t1: { id: 't1', packRef: 'demo/quad/1-01-a', lastScore: 3, maxPoints: 6 }, t9: { id: 't9', lastScore: null, maxPoints: 6 } }
  const tasksOf = (s) => s.taskIds.map((id) => byId[id])
  const p = L.lobbyProgress(demoLobby, sets, tasksOf, new Set(['demo/quad/1-01-a']))
  // pack: 5 tasks, 1 in the notebook (graded 50%); plus the student's own set with one more task
  assert.equal(p.total, 6)
  assert.equal(p.done, 1)
  assert.equal(p.avg, 50)
  assert.equal(L.progressText(p), '1/6 done · 50%')
})

test('sorting: statements match through layout, each pack task once, originals before copies', () => {
  assert.equal(L.normStatement('Solve <img src="/math.svg?latex=x%5E2" alt="x^{2}">&nbsp;= 4.'), L.normStatement('<p>solve  <img alt="x^2" src="x"> = 4</p>'))
  assert.notEqual(L.normStatement('Solve x = 4'), L.normStatement('Solve x = 5'))
  const lobby = {
    id: 'demo', kind: 'school', title: 'Demo', courses: ['MAA02'],
    topics: [{ id: 'quad', title: 'Quadratics', sets: [
      { level: '1', setNo: 1, tasks: [{ packRef: 'demo/quad/1-01-a', promptHtml: 'Solve the equation <img alt="x^2=4">.' }] },
      { level: '2', setNo: 1, tasks: [{ packRef: 'demo/quad/2-01-b', promptHtml: 'Show that the equation has two roots.' }] },
    ] }],
  }
  const sets = [{ id: 'S2', lobby: 'demo', topic: 'quad', level: '2', taskIds: [] }]
  const tasks = [
    { id: 'copy', copyOf: 'orig', promptHtml: '<p>Solve the equation <img alt="x^{2}=4"></p>' },
    { id: 'orig', promptHtml: 'Solve the  equation <img alt="x^2 = 4">' },
    { id: 'two', promptHtml: 'Show that the equation has two roots' },
    { id: 'mine', promptHtml: 'Something of my own entirely' },
    { id: 'done', packRef: 'demo/quad/9-01-z', promptHtml: 'Solve <img alt="x^2=4">' },
  ]
  const { moves, unmatched } = L.sortPlan(tasks, [lobby], sets)
  assert.deepEqual(moves.map((m) => [m.task.id, m.packRef]), [['orig', 'demo/quad/1-01-a'], ['two', 'demo/quad/2-01-b']])
  assert.equal(moves[0].set, null, 'level I set does not exist yet')
  assert.equal(moves[1].set.id, 'S2', 'level II set is found by its key')
  assert.deepEqual(unmatched.map((t) => t.id).sort(), ['copy', 'mine'], 'the copy finds its pack task taken')
})

test('sorting: a task split into parts matches on its part statements too', () => {
  const lobby = {
    id: 'demo', kind: 'school', title: 'Demo', courses: ['MAA02'],
    topics: [{ id: 'exp', title: 'Expanding', sets: [
      { level: '1', setNo: 1, tasks: [
        { packRef: 'demo/exp/1-01-a', promptHtml: 'Expand:', parts: [{ label: 'a', promptHtml: '<img alt="(3x-2)^2">' }, { label: 'b', promptHtml: '<img alt="(x+5)(x-5)">' }] },
        { packRef: 'demo/exp/1-02-b', promptHtml: 'Expand:', parts: [{ label: 'a', promptHtml: '<img alt="(2x+1)^2">' }, { label: 'b', promptHtml: '<img alt="(x-4)(x+4)">' }] },
      ] },
    ] }],
  }
  const tasks = [
    { id: 'two', promptHtml: '<p>Expand:</p>', parts: [{ label: 'a', promptHtml: '<img alt="(2x+1)^{2}">' }, { label: 'b', promptHtml: '<img alt="(x-4)(x+4)">' }] },
    { id: 'bare', promptHtml: 'Expand:' },
  ]
  const { moves, unmatched } = L.sortPlan(tasks, [lobby], [])
  assert.deepEqual(moves.map((m) => [m.task.id, m.packRef]), [['two', 'demo/exp/1-02-b']])
  assert.deepEqual(unmatched.map((t) => t.id), ['bare'], 'a short shared statement alone matches nothing')
})
