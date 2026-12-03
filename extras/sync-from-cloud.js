#!/usr/bin/env node
// Copy every task and image from the cloud Desq into DATA_DIR (e.g. a Google Drive folder),
// so you keep a plain-file copy. Never deletes anything locally.
//
// Needs in .env: DESQ_URL (https://desq.example.com) and DATA_DIR. If the cloud Desq is behind
// Cloudflare Access, also CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (a service token).
// Run: node extras/sync-from-cloud.js
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
require('dotenv').config({ path: path.join(ROOT, '.env') })

const BASE = (process.env.DESQ_URL || '').replace(/\/+$/, '')
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data')
if (!BASE) throw new Error('Set DESQ_URL in .env')
const headers = {}
if (process.env.CF_ACCESS_CLIENT_ID) {
  headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID
  headers['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET || ''
}

async function get(p) {
  const res = await fetch(BASE + p, { headers, redirect: 'manual' })
  if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`)
  return res
}

function writeIfChanged(file, data) {
  if (fs.existsSync(file) && Buffer.compare(fs.readFileSync(file), Buffer.from(data)) === 0) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file + '.tmp', data)
  fs.renameSync(file + '.tmp', file)
  return true
}

;(async () => {
  const dump = await (await get('/api/export')).json()
  let tasks = 0
  let images = 0
  for (const t of dump.tasks) {
    if (!/^[a-z0-9-]+$/i.test(t.id || '')) continue
    if (writeIfChanged(path.join(DATA_DIR, 'tasks', t.id + '.json'), JSON.stringify(t, null, 2))) tasks++
  }
  for (const img of dump.images) {
    if (!/^[A-Za-z0-9._-]+$/.test(img.name)) continue
    const file = path.join(DATA_DIR, 'images', img.name)
    if (fs.existsSync(file) && fs.statSync(file).size === img.size) continue
    writeIfChanged(file, Buffer.from(await (await get('/api/export/image/' + img.name)).arrayBuffer()))
    images++
  }
  console.log(`${new Date().toISOString()} synced: ${tasks} task(s), ${images} image(s) updated, ${dump.tasks.length} tasks in the cloud`)
})().catch((e) => {
  console.error(new Date().toISOString(), 'sync failed:', e.message)
  process.exit(1)
})
