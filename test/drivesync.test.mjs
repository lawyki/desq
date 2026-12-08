// The sync pass (public/drivesync.js) against an in-memory Google Drive and an in-memory Desq.
// The fake Drive answers the same REST calls as the real one and follows the drive.file rule: without
// drive.readonly, Desq only sees the files it made itself, and it can only write those.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { syncPass, setupFolder, driveClient, FOLDER } from '../public/drivesync.js'
import { parseTaskMd, taskToMd } from '../public/mdconv.js'
import { newSet, setTaskOps, updateSet } from '../public/sets.js'
import { FakeDrive } from './fakedrive.mjs'

const EDITABLE = ['title', 'subject', 'source', 'maxPoints', 'promptHtml', 'promptHtmlFi', 'guidelines', 'answerHtml', 'answerText', 'parts']
const clone = (x) => JSON.parse(JSON.stringify(x))
const enc = (s) => new TextEncoder().encode(s)

class FakeDesq {
  constructor() {
    this.tasks = new Map()
    this.sets = new Map()
    this.trashed = new Map()
    this.images = new Map()
    this.state = {}
    this.saves = 0
    this.clock = Date.parse('2026-12-04T10:00:00Z')
    this.imports = 0
    this.skip = new Set() // ids "open and being edited" in the app
  }
  tick() {
    this.clock += 1000
    return new Date(this.clock).toISOString()
  }
  add(t) {
    const now = this.tick()
    const task = { subject: 'Mathematics (long)', source: '', maxPoints: 12, promptHtml: '', promptHtmlFi: '', guidelines: '', answerHtml: '', answerText: '', createdAt: now, updatedAt: now, lastCheck: { results: [{ status: 'ok' }] }, gradings: [{ at: now, result: { points: 8, max_points: 12, verdict: 'ok' } }], ...t }
    this.tasks.set(task.id, task)
    return task
  }
  edit(id, fields) {
    Object.assign(this.tasks.get(id), fields, { updatedAt: this.tick() })
  }
  // sets as the Worker keeps them: task.setId follows set.taskIds (and the task's updatedAt does not change)
  addSet(body) {
    const set = newSet(body, this.tick())
    this.sets.set(set.id, set)
    if (body.taskIds) this.setTasks(set.id, { add: body.taskIds })
    return this.sets.get(set.id)
  }
  editSet(id, body) {
    this.sets.set(id, updateSet(this.sets.get(id), body, this.tick()))
  }
  removeSet(id) {
    for (const tid of this.sets.get(id).taskIds) delete this.tasks.get(tid).setId
    this.sets.delete(id)
  }
  setTasks(id, ops) {
    const r = setTaskOps(this.sets.get(id), ops)
    for (const tid of r.added) {
      for (const other of this.sets.values()) if (other.id !== id) other.taskIds = other.taskIds.filter((x) => x !== tid)
      this.tasks.get(tid).setId = id
    }
    for (const tid of r.removed) delete this.tasks.get(tid).setId
    this.sets.set(id, { ...r.set, updatedAt: this.tick() })
    return this.sets.get(id)
  }
  // the Desq side as syncPass sees it (same shapes as the Worker's routes)
  api() {
    return {
      setTasks: async (id, ops) => {
        this.setCalls = (this.setCalls || 0) + 1
        return this.setTasks(id, ops)
      },
      exportAll: async () => ({ tasks: clone([...this.tasks.values()]), sets: clone([...this.sets.values()]), images: [...this.images].map(([name, b]) => ({ name, size: b.length })), trash: [...this.trashed.keys()] }),
      updateTask: async (id, fields) => {
        if (this.skip.has(id)) return { skipped: true }
        const t = this.tasks.get(id)
        for (const k of EDITABLE) if (k in fields) t[k] = fields[k]
        t.updatedAt = this.tick()
        return { ok: true, updatedAt: t.updatedAt }
      },
      deleteTask: async (id) => {
        if (this.skip.has(id)) return { skipped: true }
        this.trashed.set(id, this.tasks.get(id))
        this.tasks.delete(id)
        return { ok: true }
      },
      setConflict: async (id, c) => {
        this.tasks.get(id).driveConflict = c
        return { ok: true }
      },
      createTask: async (body) => {
        const { setId, ...rest } = body
        const t = this.add({ id: '2026-12-04-' + crypto.randomBytes(3).toString('hex'), ...rest })
        if (setId && this.sets.has(setId)) this.setTasks(setId, { add: [t.id] }) // as the Worker does
        return this.tasks.get(t.id)
      },
      listSets: async () => clone([...this.sets.values()]),
      createSet: async (body) => clone(this.addSet(body)),
      driveImport: async (body) => {
        this.imports++
        const created = [1, 2].map((n) => this.add({ id: '2026-12-04-' + crypto.randomBytes(3).toString('hex'), title: `${body.file.name} task ${n}`, origin: { driveFileId: body.file.id, number: String(n) } }))
        return { found: 2, created, skipped: 0 }
      },
      uploadImage: async (bytes) => {
        const name = crypto.createHash('sha1').update(new Uint8Array(bytes)).digest('hex').slice(0, 16) + '.png'
        this.images.set(name, new Uint8Array(bytes))
        return { src: '/images/' + name }
      },
      image: async (name) => new Blob([this.images.get(name)], { type: 'image/png' }),
      saveState: async (s) => {
        this.state = clone(s)
        this.saves++
      },
    }
  }
}

const m = (latex) => `<img src="/math.svg?latex=${encodeURIComponent(latex)}" alt="${latex}">`

async function world({ canRead = false, tasks = 3 } = {}) {
  const drive = new FakeDrive({ canRead })
  const desq = new FakeDesq()
  desq.images.set('a1b2c3d4e5f60718.png', enc('PNGDATA'))
  const subjects = ['Mathematics (long)', 'Physics', 'Chemistry']
  for (let i = 0; i < tasks; i++) {
    desq.add({ id: `2026-12-0${(i % 9) + 1}-${String(i).padStart(6, 'a')}`, title: `Task ${i}`, subject: subjects[i % 3], promptHtml: `Solve ${m('x^2=' + i)}`, answerHtml: i === 0 ? `${m('x=1')}<br><img src="/images/a1b2c3d4e5f60718.png">` : '' })
  }
  const client = driveClient(drive.fetch, () => 'token')
  const { state, fellBack } = await setupFolder({ drive: client })
  desq.state = state
  const pass = async () => {
    const r = await syncPass({ drive: client, desq: desq.api(), state: desq.state, canRead: drive.canRead, now: () => new Date(desq.clock) })
    desq.state = r.state
    return r.report
  }
  return { drive, desq, client, pass, fellBack, sub: (name) => desq.state.subfolders[name], fileOf: (id) => drive.files.get(desq.state.files[id].fileId) }
}

test('first pass makes the folders and one file per task; a quiet pass writes nothing', async () => {
  const w = await world({ tasks: 3 })
  assert.equal(w.fellBack, false)
  const root = w.drive.files.get(w.desq.state.folderId)
  assert.equal(root.name, 'Desq')
  assert.deepEqual(w.drive.children(root.id).map((f) => f.name).sort(), ['Inbox', 'Mathematics', 'Other', 'Physics', 'Trash', 'data', 'images'])
  const r = await w.pass()
  assert.equal(r.created, 3)
  assert.equal(r.images, 1)
  assert.equal(r.data, 3)
  assert.deepEqual(w.drive.children(w.sub('Mathematics')).map((f) => f.name), ['Task 0 · aaaaa0.md'])
  assert.deepEqual(w.drive.children(w.sub('Physics')).map((f) => f.name), ['Task 1 · aaaaa1.md'])
  assert.deepEqual(w.drive.children(w.sub('Other')).map((f) => f.name), ['Task 2 · aaaaa2.md'])
  // the image link in the .md points from Desq/Mathematics to Desq/images
  const file = w.fileOf('2026-12-01-aaaaa0')
  assert.match(w.drive.text(file.id), /!\[\]\(\.\.\/images\/a1b2c3d4e5f60718\.png\)/)
  assert.equal(w.drive.files.get(file.parents[0]).parents[0], w.drive.files.get(w.sub('images')).parents[0])
  assert.ok(w.drive.find('a1b2c3d4e5f60718.png', w.sub('images')))
  assert.ok(w.desq.state.lastSync)
  const before = w.drive.writes
  const r2 = await w.pass()
  assert.equal(w.drive.writes, before, 'a pass with nothing changed writes nothing')
  assert.equal(r2.created + r2.updated + r2.pulled, 0)
})

test('1. an edit in Desq rewrites the .md within one pass', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  const fileId = w.fileOf(id).id
  w.desq.edit(id, { answerHtml: `${m('x=1')}<br>${m('x=-1')}` })
  const r = await w.pass()
  assert.equal(r.updated, 1)
  assert.equal(w.fileOf(id).id, fileId, 'same Drive file')
  assert.match(w.drive.text(fileId), /\$\$x=-1\$\$/)
  const before = w.drive.writes
  await w.pass()
  assert.equal(w.drive.writes, before)
})

test('2. an edit in Drive reaches Desq; step checks and gradings stay; the file is not written back', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  const file = w.fileOf(id)
  const before = { lastCheck: clone(w.desq.tasks.get(id).lastCheck), gradings: clone(w.desq.tasks.get(id).gradings), promptHtml: w.desq.tasks.get(id).promptHtml }
  // as a text editor on Windows or the Mac Drive folder might save it
  w.drive.userEdit(file.id, w.drive.text(file.id).replace('$$x=1$$', '$$x=1$$\n\nso $x$ is one').replace(/\n/g, '\r\n'))
  const userMd5 = w.drive.files.get(file.id).md5Checksum
  const r = await w.pass()
  assert.equal(r.pulled, 1)
  assert.deepEqual(r.changedTasks, [id])
  const t = w.desq.tasks.get(id)
  assert.equal(t.answerHtml, `${m('x=1')}<br>so ${m('x')} is one<br><img src="/images/a1b2c3d4e5f60718.png">`)
  assert.equal(t.answerText, 'so  is one')
  assert.deepEqual(t.lastCheck, before.lastCheck)
  assert.deepEqual(t.gradings, before.gradings)
  assert.equal(t.promptHtml, before.promptHtml, 'untouched sections keep their exact HTML')
  assert.equal(w.drive.files.get(file.id).md5Checksum, userMd5)
  await w.pass()
  await w.pass()
  assert.equal(w.drive.files.get(file.id).md5Checksum, userMd5, 'the user\'s file is never rewritten after a Drive-only edit')
})

test('3. edits on both sides: the Drive version is kept as a copy, the banner is set, nothing is lost', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  const file = w.fileOf(id)
  const driveText = w.drive.text(file.id).replace('$$x=1$$', '$$x=2$$')
  w.drive.userEdit(file.id, driveText)
  w.desq.edit(id, { answerHtml: m('x=3') })
  const r = await w.pass()
  assert.equal(r.conflicts.length, 1)
  const copy = w.drive.files.get(r.conflicts[0].fileId)
  assert.match(copy.name, /^Task 0 · aaaaa0 \(Drive copy \d{4}-\d\d-\d\d \d\d\.\d\d\)\.md$/)
  assert.deepEqual(copy.parents, file.parents, 'next to the file')
  assert.equal(w.drive.text(copy.id), driveText)
  assert.equal(w.desq.tasks.get(id).driveConflict.fileId, copy.id)
  assert.equal(w.desq.tasks.get(id).answerHtml, m('x=3'), 'Desq keeps its version')
  assert.match(w.drive.text(file.id), /\$\$x=3\$\$/)
  // next pass: no second copy and the .md stays (only data/<id>.json follows, it now carries driveConflict)
  const md5Now = w.drive.files.get(file.id).md5Checksum
  const r2 = await w.pass()
  assert.equal(r2.conflicts.length + r2.updated + r2.created, 0)
  assert.equal(w.drive.files.get(file.id).md5Checksum, md5Now)
  assert.equal(r2.data, 1)
})

test('3b. the same edit on both sides is no conflict', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  const file = w.fileOf(id)
  w.drive.userEdit(file.id, w.drive.text(file.id).replace('# Task 0', '# Task zero'))
  w.desq.edit(id, { title: 'Task zero' })
  const r = await w.pass()
  assert.equal(r.conflicts.length, 0)
  assert.equal(w.desq.tasks.get(id).driveConflict, undefined)
})

test('3c. a task open and being edited in Desq is not overwritten by a Drive edit', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  const file = w.fileOf(id)
  w.drive.userEdit(file.id, w.drive.text(file.id).replace('$$x=1$$', '$$x=2$$'))
  w.desq.skip.add(id)
  const r = await w.pass()
  assert.equal(r.pulled, 0)
  // the app saves the typing, then the next pass sees both sides changed
  w.desq.skip.delete(id)
  w.desq.edit(id, { answerHtml: m('x=5') })
  const r2 = await w.pass()
  assert.equal(r2.conflicts.length, 1)
  assert.equal(w.desq.tasks.get(id).answerHtml, m('x=5'))
})

test('4. delete in Desq moves the file to Desq/Trash; trashing the file in Drive moves the task to Desq trash', async () => {
  const w = await world()
  await w.pass()
  const a = '2026-12-01-aaaaa0'
  const b = '2026-12-02-aaaaa1'
  const fa = w.fileOf(a)
  const fb = w.fileOf(b)
  await w.desq.api().deleteTask(a)
  w.drive.userTrash(fb.id)
  const r = await w.pass()
  assert.equal(r.movedToTrash, 1)
  assert.deepEqual(w.drive.files.get(fa.id).parents, [w.sub('Trash')])
  assert.equal(w.drive.files.get(fa.id).trashed, false, 'moved, not trashed')
  assert.equal(r.trashedInDesq, 1)
  assert.ok(w.desq.trashed.has(b))
  assert.ok(!w.desq.tasks.has(b))
  assert.equal(w.desq.state.files[a], undefined)
  assert.equal(w.desq.state.files[b], undefined)
  // a file deleted for good (emptied from the Drive trash) counts the same
  const c = '2026-12-03-aaaaa2'
  w.drive.userDeleteForever(w.fileOf(c).id)
  const r2 = await w.pass()
  assert.equal(r2.trashedInDesq, 1)
  assert.ok(w.desq.trashed.has(c))
})

test('4b. trashed in Drive but edited in Desq since: the file comes back', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  const old = w.fileOf(id)
  w.drive.userTrash(old.id)
  w.desq.edit(id, { answerHtml: m('x=9') })
  const r = await w.pass()
  assert.equal(r.recreated, 1)
  assert.ok(w.desq.tasks.has(id))
  assert.notEqual(w.fileOf(id).id, old.id)
  assert.match(w.drive.text(w.fileOf(id).id), /x=9/)
})

test('4c. the whole Desq folder or a subject folder in the Drive trash never empties Desq', async () => {
  const w = await world()
  await w.pass()
  w.drive.userTrash(w.sub('Physics'))
  const r = await w.pass()
  assert.equal(r.trashedInDesq, 0)
  assert.ok(r.problems.some((p) => /Physics/.test(p.message)))
  assert.equal(w.desq.tasks.size, 3)
  w.drive.userTrash(w.desq.state.folderId)
  const r2 = await w.pass()
  assert.equal(r2.trashedInDesq, 0)
  assert.equal(r2.problems[0].kind, 'root')
  assert.equal(w.desq.tasks.size, 3)
})

test('5. Inbox: a task-format .md and a PDF become tasks exactly once, also after many passes', async () => {
  const w = await world({ canRead: false })
  await w.pass()
  const inbox = w.sub('Inbox')
  const own = taskToMd({ id: 'x', title: 'From the inbox', subject: 'Physics', source: 'my notes', maxPoints: 6, promptHtml: `Find ${m('v')}`, answerHtml: m('v=3') }).replace('id: x\n', '')
  const mdFile = w.drive.userAdd(inbox, 'new task.md', own)
  const pdf = w.drive.userAdd(inbox, 'exam.pdf', new Uint8Array([37, 80, 68, 70]), 'application/pdf')
  const zip = w.drive.userAdd(inbox, 'stuff.zip', new Uint8Array([1, 2]), 'application/zip')
  const broken = w.drive.userAdd(inbox, 'broken.md', '---\ndesq: 1\n---\n\nno title')
  // without drive.readonly the Inbox cannot be read: say so, import nothing
  const r0 = await w.pass()
  assert.equal(r0.needsRead, true)
  assert.equal(w.desq.tasks.size, 3)
  w.drive.canRead = true
  const r = await w.pass()
  assert.equal(r.needsRead, false)
  assert.equal(r.inbox.created, 3)
  assert.equal(w.desq.imports, 1)
  const made = [...w.desq.tasks.values()].find((t) => t.title === 'From the inbox')
  assert.equal(made.subject, 'Physics')
  assert.equal(made.maxPoints, 6)
  assert.equal(made.answerHtml, m('v=3'))
  assert.equal(w.desq.state.inboxDone[mdFile.id], made.id)
  assert.ok(w.desq.state.inboxDone[pdf.id])
  assert.equal(w.desq.state.inboxDone[zip.id], 'skipped')
  assert.equal(w.desq.state.inboxDone[broken.id], undefined, 'a task file that does not read is left for the user to fix')
  assert.equal(r.inbox.errors[0].fileId, broken.id)
  for (let i = 0; i < 5; i++) await w.pass()
  assert.equal(w.desq.tasks.size, 6)
  assert.equal(w.desq.imports, 1)
  // the new tasks got their own files, and the user's Inbox files are where they were
  assert.equal(Object.keys(w.desq.state.files).length, 6)
  assert.deepEqual(w.drive.files.get(mdFile.id).parents, [inbox])
})

test('5b. Inbox: "set:" groups imported tasks into one set (made once, then reused) and "gradingMode: scored" sticks', async () => {
  const w = await world({ canRead: true })
  await w.pass()
  const inbox = w.sub('Inbox')
  const file = (title, extra) =>
    taskToMd({ id: 'x', title, subject: 'Mathematics (long)', source: '', maxPoints: 12, promptHtml: `Solve ${m('x=1')}` }).replace('id: x\n', extra)
  w.drive.userAdd(inbox, 'a.md', file('Task A', 'set: Algebra I · Set 3\ncourse: MAA02\ngradingMode: scored\n'))
  w.drive.userAdd(inbox, 'b.md', file('Task B', 'set: algebra i · set 3\n'))
  w.drive.userAdd(inbox, 'c.md', file('Task C', 'set: MIT · Groups 1\ntier: purple\n'))
  await w.pass()
  const sets = [...w.desq.sets.values()]
  assert.equal(sets.length, 2, 'one set per title, the second file reuses the first one (case-insensitive)')
  const alg = sets.find((x) => x.title === 'Algebra I · Set 3')
  const mit = sets.find((x) => x.title === 'MIT · Groups 1')
  assert.equal(alg.course, 'MAA02')
  assert.equal(mit.tier, 'purple')
  const byTitle = (t) => [...w.desq.tasks.values()].find((x) => x.title === t)
  assert.deepEqual(alg.taskIds, [byTitle('Task A').id, byTitle('Task B').id])
  assert.deepEqual(mit.taskIds, [byTitle('Task C').id])
  assert.equal(byTitle('Task A').gradingMode, 'scored')
  assert.equal(byTitle('Task B').gradingMode, undefined)
  // later passes neither import again nor make another set
  for (let i = 0; i < 3; i++) await w.pass()
  assert.equal(w.desq.sets.size, 2)
  assert.equal(w.desq.tasks.size, 6)
})

test('6. an image linked in a Drive edit that Desq does not have is taken from Desq/images', async () => {
  const w = await world({ canRead: true })
  await w.pass()
  const id = '2026-12-02-aaaaa1'
  w.drive.userAdd(w.sub('images'), 'graph.png', new Uint8Array([9, 9, 9]), 'image/png')
  const file = w.fileOf(id)
  w.drive.userEdit(file.id, w.drive.text(file.id).replace('## Answer\n\n', '## Answer\n\nSee ![](../images/graph.png)\n\n'))
  await w.pass()
  const t = w.desq.tasks.get(id)
  const name = crypto.createHash('sha1').update(new Uint8Array([9, 9, 9])).digest('hex').slice(0, 16) + '.png'
  assert.equal(t.answerHtml, `See <img src="/images/${name}">`)
  assert.ok(w.desq.images.has(name))
})

test('unreadable files are listed and never overwritten', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  const file = w.fileOf(id)
  const broken = w.drive.text(file.id).replace('## Answer', '## My answer')
  w.drive.userEdit(file.id, broken)
  const r = await w.pass()
  assert.equal(r.unreadable.length, 1)
  assert.equal(r.unreadable[0].fileId, file.id)
  assert.match(r.unreadable[0].error, /My answer/)
  assert.equal(w.desq.state.unreadable.length, 1)
  w.desq.edit(id, { answerHtml: m('x=7') })
  await w.pass()
  assert.equal(w.drive.text(file.id), broken, 'not overwritten, even after an edit in Desq')
  // fixed by hand together with an edit: read again (both sides changed, so a copy is kept)
  w.drive.userEdit(file.id, broken.replace('## My answer', '## Answer').replace('$$x=1$$', '$$x=8$$'))
  const r3 = await w.pass()
  assert.equal(r3.unreadable.length, 0)
  assert.equal(r3.conflicts.length, 1)
  assert.equal(w.desq.tasks.get(id).answerHtml, m('x=7'))
})

test('a file put back exactly as Desq last wrote it counts as unchanged in Drive', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  const file = w.fileOf(id)
  const original = w.drive.text(file.id)
  w.drive.userEdit(file.id, original.replace('## Answer', '## My answer'))
  await w.pass()
  w.drive.userEdit(file.id, original)
  w.desq.edit(id, { answerHtml: m('x=7') })
  const r = await w.pass()
  assert.equal(r.conflicts.length, 0)
  assert.equal(r.updated, 1)
  assert.match(w.drive.text(file.id), /x=7/)
})

test('a new title or subject in Desq renames or moves the file, unless the user renamed it', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  w.desq.edit(id, { title: 'Renamed', subject: 'Physics' })
  await w.pass()
  assert.equal(w.fileOf(id).name, 'Renamed · aaaaa0.md')
  assert.deepEqual(w.fileOf(id).parents, [w.sub('Physics')])
  // the user's own name sticks
  w.fileOf(id).name = 'my name.md'
  w.desq.edit(id, { title: 'Renamed again' })
  await w.pass()
  assert.equal(w.fileOf(id).name, 'my name.md')
  assert.match(w.drive.text(w.fileOf(id).id), /# Renamed again/)
})

test('a translation saved without a new updatedAt still reaches Drive', async () => {
  const w = await world()
  await w.pass()
  const id = '2026-12-01-aaaaa0'
  w.desq.tasks.get(id).promptHtmlFi = `Ratkaise ${m('x^2=0')}`
  const r = await w.pass()
  assert.equal(r.updated, 1)
  assert.match(w.drive.text(w.fileOf(id).id), /## Task \(FI\)\n\nRatkaise \$x\^2=0\$/)
})

test('a pass cut short before the state was saved does not make files twice', async () => {
  const w = await world({ tasks: 4 })
  const saved = clone(w.desq.state)
  await w.pass()
  const count = () => [...w.drive.files.values()].filter((f) => f.name.endsWith('.md')).length
  assert.equal(count(), 4)
  w.desq.state = saved // as if the tab closed before any save
  const r = await w.pass()
  assert.equal(r.created, 0)
  assert.equal(count(), 4)
  assert.equal(Object.keys(w.desq.state.files).length, 4)
})

test('the state is saved along the way, not only at the end', async () => {
  const w = await world({ tasks: 25 })
  await w.pass()
  assert.ok(w.desq.saves >= 5, `saves: ${w.desq.saves}`)
})

test('setup falls back to My Drive when Drive refuses a folder Desq did not make', async () => {
  const drive = new FakeDrive({ canRead: true })
  const mine = drive.userAdd('root', 'study', '', FOLDER)
  const client = driveClient(drive.fetch, () => 'token')
  const r = await setupFolder({ drive: client, parentId: mine.id })
  assert.equal(r.fellBack, true)
  assert.deepEqual(drive.files.get(r.state.folderId).parents, ['root'])
  // a folder Desq made itself is fine
  const ok = await setupFolder({ drive: client, parentId: r.state.subfolders.Other })
  assert.equal(ok.fellBack, false)
})

test('every file Desq writes reads back', async () => {
  const w = await world({ tasks: 6 })
  await w.pass()
  for (const [id, rec] of Object.entries(w.desq.state.files)) {
    const p = parseTaskMd(w.drive.text(rec.fileId), { expectId: id })
    assert.ok(p.ok, p.error)
  }
})

test('sets: a folder per set with _set.md; task files in it; moves in Drive move tasks, moves in Desq move files', async () => {
  const w = await world({ tasks: 4 })
  const [a, b, , d] = ['2026-12-01-aaaaa0', '2026-12-02-aaaaa1', '2026-12-03-aaaaa2', '2026-12-04-aaaaa3']
  const s1 = w.desq.addSet({ title: 'MAA02 · inequalities', course: 'MAA02', taskIds: [a, d] })
  const s2 = w.desq.addSet({ title: 'Mock: exam/1', mode: 'exam', taskIds: [b] })
  const r = await w.pass()
  assert.equal(r.setFolders, 2)
  const f1 = w.desq.state.setFolders[s1.id].folderId
  const f2 = w.desq.state.setFolders[s2.id].folderId
  assert.equal(w.drive.files.get(f1).name, 'MAA02 · inequalities')
  assert.deepEqual(w.drive.files.get(f1).parents, [w.sub('Mathematics')], 'the set folder is in its subject folder')
  assert.equal(w.drive.files.get(f2).name, 'Mock- exam-1', 'a set title is made safe for a folder name')
  assert.deepEqual(w.drive.children(f1).map((f) => f.name).sort(), ['Task 0 · aaaaa0.md', 'Task 3 · aaaaa3.md', '_set.md'])
  assert.deepEqual(w.fileOf(b).parents, [f2], 'a Physics task in a Mathematics set lives in the set folder')
  const setMd = w.drive.text(w.drive.find('_set.md', f1).id)
  assert.match(setMd, /^---\ndesq-set: 1\nid: /)
  assert.match(setMd, /\n1\. Task 0 · 12 p · 8\/12\n2\. Task 3 · 12 p · 8\/12\n\nTotal 16\/24 \(67 %\) · 2 of 2 graded\n$/)
  assert.match(w.drive.text(w.drive.find('_set.md', f2).id), /Scores are hidden until the exam is submitted/)
  const quiet = w.drive.writes
  await w.pass()
  assert.equal(w.drive.writes, quiet, 'a quiet pass writes nothing')

  // moved in Drive into another set's folder: the task changes set (its content is untouched)
  w.drive.userMove(w.fileOf(d).id, f2)
  const r2 = await w.pass()
  assert.equal(r2.setMoves, 1)
  assert.equal(w.desq.tasks.get(d).setId, s2.id)
  assert.deepEqual(w.desq.sets.get(s1.id).taskIds, [a])
  assert.deepEqual(w.desq.sets.get(s2.id).taskIds, [b, d])
  assert.match(w.drive.text(w.drive.find('_set.md', f1).id), /\n1\. Task 0 · 12 p · 8\/12\n\nTotal 8\/12/, '_set.md follows')
  // moved back into a subject folder: out of any set
  w.drive.userMove(w.fileOf(d).id, w.sub('Mathematics'))
  await w.pass()
  assert.equal(w.desq.tasks.get(d).setId, undefined)
  assert.deepEqual(w.desq.sets.get(s2.id).taskIds, [b])
  const calls = w.desq.setCalls
  await w.pass()
  assert.equal(w.desq.setCalls, calls, 'and that is done once')

  // moved to another set in Desq: the file follows
  w.desq.setTasks(s1.id, { add: [d] })
  await w.pass()
  assert.deepEqual(w.fileOf(d).parents, [f1])
  // the set renamed in Desq: the folder follows, unless the user renamed it
  w.desq.editSet(s1.id, { title: 'MAA02 · hard ones' })
  await w.pass()
  assert.equal(w.drive.files.get(f1).name, 'MAA02 · hard ones')
  w.drive.files.get(f1).name = 'my folder'
  w.desq.editSet(s1.id, { title: 'MAA02 · again' })
  await w.pass()
  assert.equal(w.drive.files.get(f1).name, 'my folder')
  assert.match(w.drive.text(w.drive.find('_set.md', f1).id), /# MAA02 · again/)

  // the set deleted in Desq: its tasks' files go back to the subject folder, the folder to Desq/Trash
  w.desq.removeSet(s1.id)
  const r3 = await w.pass()
  assert.equal(r3.setFoldersTrashed, 1)
  assert.deepEqual(w.fileOf(a).parents, [w.sub('Mathematics')])
  assert.deepEqual(w.fileOf(d).parents, [w.sub('Mathematics')])
  assert.deepEqual(w.drive.files.get(f1).parents, [w.sub('Trash')], 'moved to Desq/Trash, never deleted')
  assert.equal(w.drive.files.get(f1).trashed, false)
  assert.ok(w.drive.find('_set.md', f1), '_set.md goes with it')
  assert.equal(w.desq.state.setFolders[s1.id], undefined)
  assert.equal(w.desq.trashed.size, 0, 'no task was deleted')
})

test('sets: files from before set folders move into them once; a set folder in the Drive trash empties nothing', async () => {
  const w = await world({ tasks: 3 })
  await w.pass()
  const a = '2026-12-01-aaaaa0'
  // phase 1 state: no "want" recorded yet
  delete w.desq.state.files[a].want
  const s = w.desq.addSet({ title: 'Later set', taskIds: [a] })
  await w.pass()
  const f = w.desq.state.setFolders[s.id].folderId
  assert.deepEqual(w.fileOf(a).parents, [f])
  w.drive.userTrash(f)
  const r = await w.pass()
  assert.ok(r.problems.some((p) => /set “Later set” is in the Drive trash/.test(p.message)))
  assert.ok(w.desq.tasks.has(a), 'the task stays in Desq')
  assert.equal(w.desq.tasks.get(a).setId, s.id, 'and in its set')
})
