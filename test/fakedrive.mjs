// An in-memory Google Drive for tests: it answers the same REST calls as the real one (files.list, get, media,
// export, multipart create, media and metadata PATCH) and follows the drive.file rule: without drive.readonly,
// Desq only sees the files it made itself, and it can only write into folders it made (or My Drive).
import crypto from 'node:crypto'

export const FOLDER = 'application/vnd.google-apps.folder'
const md5 = (u8) => crypto.createHash('md5').update(u8).digest('hex')
const enc = (s) => new TextEncoder().encode(s)
const dec = (u8) => new TextDecoder().decode(u8)

export class FakeDrive {
  constructor({ canRead = false } = {}) {
    this.canRead = canRead
    this.files = new Map()
    this.seq = 0
    this.writes = 0
    this.pageSize = 3 // small pages, so paging is exercised
    this.files.set('root', { id: 'root', name: 'My Drive', mimeType: FOLDER, parents: [], app: false, trashed: false })
  }
  add({ name, parent, mimeType, content, app }) {
    const id = 'f' + ++this.seq
    const f = { id, name, mimeType, parents: [parent], app, trashed: false, explicitlyTrashed: false }
    if (mimeType !== FOLDER) this.setContent(f, content ?? '')
    this.files.set(id, f)
    return f
  }
  setContent(f, content) {
    f.content = typeof content === 'string' ? enc(content) : new Uint8Array(content)
    f.md5Checksum = md5(f.content)
    f.size = String(f.content.length)
    f.modifiedTime = new Date().toISOString()
  }
  meta(f) {
    const { content, app, ...m } = f
    return { ...m, webViewLink: `https://drive.google.com/file/d/${f.id}/view` }
  }
  visible(f) {
    return f && (f.app || this.canRead || f.id === 'root')
  }
  children(id) {
    return [...this.files.values()].filter((f) => f.parents.includes(id))
  }
  // what the user does in Drive
  userAdd(parent, name, content, mimeType = 'text/markdown') {
    return this.add({ name, parent, mimeType, content, app: false })
  }
  userEdit(id, text) {
    this.setContent(this.files.get(id), text)
  }
  userMove(id, parent) {
    this.files.get(id).parents = [parent]
  }
  userTrash(id) {
    const f = this.files.get(id)
    f.trashed = true
    f.explicitlyTrashed = true
    const down = (pid) => {
      for (const c of this.children(pid)) {
        c.trashed = true
        down(c.id)
      }
    }
    down(id)
  }
  userDeleteForever(id) {
    this.files.delete(id)
  }
  text(id) {
    return dec(this.files.get(id).content)
  }
  find(name, parent) {
    return [...this.files.values()].find((f) => f.name === name && (!parent || f.parents.includes(parent)))
  }
  fetch = async (url, init = {}) => {
    const u = new URL(url)
    const method = init.method || 'GET'
    const ok = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    const err = (status) => new Response(JSON.stringify({ error: { code: status } }), { status })
    const m = u.pathname.match(/^\/(upload\/)?drive\/v3\/files(?:\/([^/]+))?(\/export)?$/)
    if (!m) return err(400)
    const [, upload, id, exp] = m
    const parentOk = (p) => {
      const f = this.files.get(p)
      return f && !f.trashed && (f.app || f.id === 'root') // drive.file: only into folders Desq made
    }
    if (method === 'GET' && !id) {
      // the queries Desq sends: '<id>' in parents and trashed=false, optionally with name='...' and mimeType='...'
      const q = u.searchParams.get('q')
      const pm = q.match(/'([^']+)' in parents/)
      const name = q.match(/name='((?:[^'\\]|\\.)*)'/)?.[1]?.replace(/\\(.)/g, '$1')
      const mime = q.match(/mimeType='([^']+)'/)?.[1]
      if (!pm || !/trashed=false/.test(q)) return err(400)
      const all = this.children(pm[1]).filter((f) => !f.trashed && this.visible(f) && (!name || f.name === name) && (!mime || f.mimeType === mime))
      const start = Number(u.searchParams.get('pageToken') || 0)
      const page = all.slice(start, start + this.pageSize)
      return ok({ files: page.map((f) => this.meta(f)), ...(start + this.pageSize < all.length ? { nextPageToken: String(start + this.pageSize) } : {}) })
    }
    const f = id ? this.files.get(id) : null
    if (method === 'GET') {
      if (!this.visible(f)) return err(404)
      if (exp || u.searchParams.get('alt') === 'media') return new Response(f.content, { status: 200 })
      return ok(this.meta(f))
    }
    this.writes++
    if (method === 'POST') {
      let meta
      let content
      if (upload) {
        meta = JSON.parse(await init.body.get('metadata').text())
        content = new Uint8Array(await init.body.get('file').arrayBuffer())
      } else meta = JSON.parse(init.body)
      const parent = meta.parents?.[0] || 'root'
      if (!parentOk(parent)) return err(404)
      return ok(this.meta(this.add({ name: meta.name, parent, mimeType: meta.mimeType || 'application/octet-stream', content, app: true })))
    }
    if (method === 'PATCH') {
      if (!f || !f.app) return err(f ? 403 : 404)
      if (upload) {
        const body = init.body
        this.setContent(f, typeof body === 'string' ? body : new Uint8Array(await new Response(body).arrayBuffer()))
      } else {
        const meta = JSON.parse(init.body || '{}')
        if (meta.name) f.name = meta.name
        const add = u.searchParams.get('addParents')
        const remove = u.searchParams.get('removeParents')
        if (add) {
          if (!parentOk(add)) return err(404)
          f.parents = [...f.parents.filter((p) => !(remove || '').split(',').includes(p)), add]
        }
      }
      return ok(this.meta(f))
    }
    return err(405)
  }
}
