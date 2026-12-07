// Drive sync phase 2 against the local Worker (wrangler dev, wrangler-p2.jsonc): connect with a one-time code,
// tokens from the Worker, the scheduled pass with no browser, the lock, a withdrawn permission, disconnect.
import { FakeDrive, FOLDER } from '../../test/fakedrive.mjs'
import { driveClient, setupFolder } from '../../public/drivesync.js'
import { taskToMd } from '../../public/mdconv.js'
import { startGoogle } from './mocks/google.mjs'

const APP = 'http://localhost:8787'
const results = []
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: Boolean(cond) })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  · ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const call = async (method, path, body, headers = {}) => {
  const r = await fetch(APP + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
  let data = null
  try {
    data = await r.json()
  } catch {}
  return { status: r.status, data }
}
const api = async (...a) => (await call(...a)).data
const READ = 'https://www.googleapis.com/auth/drive.readonly'
const FILE = 'https://www.googleapis.com/auth/drive.file'

const drive = new FakeDrive({ canRead: true })
const { g, close } = await startGoogle(drive)
// the scheduled pass, as Cloudflare would run it; then wait until its pass has saved (or nothing changes for 6 s)
async function cron() {
  const before = JSON.stringify(await api('GET', '/api/drive/sync-state'))
  const r = await fetch(APP + '/__scheduled?cron=*/10+*+*+*+*')
  const t0 = Date.now()
  while (Date.now() - t0 < 20000) {
    await sleep(500)
    const lock = await call('POST', '/api/drive/lock', { holder: 'probe' })
    if (lock.status === 200) {
      await call('POST', '/api/drive/lock', { holder: 'probe', release: true })
      const after = JSON.stringify(await api('GET', '/api/drive/sync-state'))
      if (after !== before || Date.now() - t0 > 6000) break
    }
  }
  return r.status
}

try {
  const cfg = await api('GET', '/api/config')
  ok('config: lasting Drive access is set up, not connected yet', cfg.driveOffline === true && cfg.driveConnected === false)
  const none = await call('GET', '/api/drive/token')
  ok('no token before connecting (404 not_connected)', none.status === 404 && none.data.code === 'not_connected')
  const bad = await call('POST', '/api/drive/connect', { code: 'made-up' })
  ok('a made-up code is refused', bad.status === 400 && /invalid_grant/.test(bad.data.error), bad.data.error)

  const t = await api('POST', '/api/drive/connect', { code: g.code(`${FILE} ${READ}`) })
  ok('connect: the code becomes an access token, with read access', /^fake-a/.test(t.access_token) && t.canRead === true && t.expires_in > 3000)
  ok('the exchange sent the client secret and the page origin as redirect_uri', g.tokenCalls.some((c) => c.grant === 'authorization_code' && c.hasSecret && c.redirect === 'http://localhost:8787'))
  ok('the reply carries no refresh token', !JSON.stringify(t).includes('rt-'))
  ok('config: connected', (await api('GET', '/api/config')).driveConnected === true)
  const t2 = await api('GET', '/api/drive/token')
  ok('GET /api/drive/token gives an access token (no Google window)', /^fake-/.test(t2.access_token) && t2.canRead === true)

  // the Desq folder, as the browser sets it up
  const client = driveClient((u, i) => drive.fetch(String(u), i), () => t2.access_token)
  const { state } = await setupFolder({ drive: client, parentId: null })
  await call('PUT', '/api/drive/sync-state', state)
  const now = new Date().toISOString()
  await api('POST', '/api/import', {
    tasks: [{ id: '2026-12-07-aaaa01', title: 'Server pass task', subject: 'Mathematics (long)', source: '', maxPoints: 6, promptHtml: 'Solve 2x = 4.', promptHtmlFi: '', guidelines: '', answerHtml: 'x = 2', answerText: 'x = 2', createdAt: now, updatedAt: now }],
  })

  // 1. no browser at all: the scheduled pass writes the file
  const st1 = await cron()
  const math = state.subfolders.Mathematics
  const file = () => drive.children(math).find((f) => f.name.includes('Server pass task'))
  ok('scheduled pass (no tab): the task file appears in Desq/Mathematics', st1 === 200 && file(), file()?.name)
  const s1 = await api('GET', '/api/drive/sync-state')
  ok('the state says the server made the pass', s1.lastPassBy === 'server' && s1.lastSync && !s1.serverError, `${s1.lastPassBy} ${s1.lastSync}`)
  ok('the lock is free again after the pass', (await call('POST', '/api/drive/lock', { holder: 'x1' })).status === 200)
  await call('POST', '/api/drive/lock', { holder: 'x1', release: true })

  // 2. an edit in Drive reaches Desq with no tab open
  const edited = drive.text(file().id).replace('x = 2', 'x = 2, since 4 / 2 = 2')
  drive.userEdit(file().id, edited)
  await cron()
  const task = await api('GET', '/api/tasks/2026-12-07-aaaa01')
  ok('an edit in Drive reaches Desq with no tab open', /since 4 \/ 2 = 2/.test(task.answerText || task.answerHtml), task.answerText)

  // 3. an Inbox file becomes a task (read permission)
  const inbox = state.subfolders.Inbox
  const md = taskToMd({ id: 'x', title: 'From the Inbox', subject: 'Physics', source: '', maxPoints: 3, promptHtml: 'What is g?', promptHtmlFi: '', guidelines: '', answerHtml: '', updatedAt: now }).replace(/^id: .*\n/m, '')
  drive.userAdd(inbox, 'inbox task.md', md)
  await cron()
  const list = await api('GET', '/api/tasks')
  ok('an Inbox .md becomes a task in a server pass', list.some((x) => x.title === 'From the Inbox'), list.map((x) => x.title).join(', '))

  // 4. a browser synced a minute ago: the server leaves it to the open tab
  const s4 = await api('GET', '/api/drive/sync-state')
  await call('PUT', '/api/drive/sync-state', { ...s4, lastPassBy: 'browser', lastSync: new Date(Date.now() - 60_000).toISOString() })
  drive.userEdit(file().id, drive.text(file().id).replace('Solve 2x = 4.', 'Solve 2x = 4 (edited while a tab is open).'))
  await cron()
  ok('skipped while a browser has synced in the last 7 minutes', !/tab is open/.test((await api('GET', '/api/tasks/2026-12-07-aaaa01')).promptHtml))
  await call('PUT', '/api/drive/sync-state', { ...(await api('GET', '/api/drive/sync-state')), lastSync: new Date(Date.now() - 8 * 60_000).toISOString() })
  await cron()
  ok('runs again once the tab has been quiet for 7 minutes', /tab is open/.test((await api('GET', '/api/tasks/2026-12-07-aaaa01')).promptHtml))

  // 5. a pass holds the lock: the scheduled pass waits for the next round
  const held = await call('POST', '/api/drive/lock', { holder: 'tab-1' })
  const other = await call('POST', '/api/drive/lock', { holder: 'tab-2' })
  ok('the lock: the first holder gets it, a second one does not (409)', held.status === 200 && other.status === 409)
  ok('the holder renews it', (await call('POST', '/api/drive/lock', { holder: 'tab-1' })).status === 200)
  drive.userEdit(file().id, drive.text(file().id).replace('Server pass task', 'Server pass task renamed'))
  const before5 = (await api('GET', '/api/drive/sync-state')).lastSync
  await fetch(APP + '/__scheduled?cron=*/10+*+*+*+*')
  await sleep(3000)
  ok('the scheduled pass does nothing while the lock is held', (await api('GET', '/api/drive/sync-state')).lastSync === before5 && (await api('GET', '/api/tasks/2026-12-07-aaaa01')).title === 'Server pass task')
  // saving progress with the lock header renews it
  await call('PUT', '/api/drive/sync-state', await api('GET', '/api/drive/sync-state'), { 'x-desq-lock': 'tab-1' })
  await call('POST', '/api/drive/lock', { holder: 'tab-1', release: true })
  await cron()
  ok('after the lock is released, the next scheduled pass catches up', (await api('GET', '/api/tasks/2026-12-07-aaaa01')).title === 'Server pass task renamed')

  // 6. permission withdrawn in the Google Account: asked to connect again, the dead token is gone
  g.withdrawn = true
  const w = await call('GET', '/api/drive/token?fresh=1')
  ok('withdrawn: /api/drive/token says connect again (409 reconnect)', w.status === 409 && w.data.code === 'reconnect', w.data.error)
  ok('withdrawn: config no longer connected', (await api('GET', '/api/config')).driveConnected === false)
  g.withdrawn = false

  // 7. connect again (drive.file only), then disconnect: revoked at Google, nothing left to refresh
  const t7 = await api('POST', '/api/drive/connect', { code: g.code(FILE) })
  ok('connect again with drive.file only: no read access', /^fake-/.test(t7.access_token) && t7.canRead === false)
  const d = await call('POST', '/api/drive/disconnect')
  ok('disconnect: revoked at Google', d.status === 200 && g.revoked.length === 1 && g.revoked[0].startsWith('rt-'))
  ok('disconnect: no token, not connected, folder state kept', (await call('GET', '/api/drive/token')).status === 404 && (await api('GET', '/api/config')).driveConnected === false && (await api('GET', '/api/drive/sync-state')).folderId === state.folderId)
  const calls = g.driveCalls
  await fetch(APP + '/__scheduled?cron=*/10+*+*+*+*')
  await sleep(2500)
  ok('disconnected: the scheduled pass leaves Drive alone', g.driveCalls === calls)
  ok('nothing in Desq or Drive was deleted', drive.children(math).length >= 1 && (await api('GET', '/api/tasks')).length >= 2)
} finally {
  close()
}
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
