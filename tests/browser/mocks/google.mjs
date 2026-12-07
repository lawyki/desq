// A fake Google for the phase 2 tests: the OAuth token and revoke endpoints, and a FakeDrive over HTTP
// (the Worker under wrangler dev reaches it through DEV_GOOGLE_URL).
import http from 'node:http'

export function startGoogle(drive, port = 5592) {
  const g = {
    codes: new Map(), // code -> scope
    refresh: new Map(), // refresh token -> scope
    revoked: [],
    tokenCalls: [],
    driveCalls: 0,
    seq: 0,
    withdrawn: false,
  }
  g.code = (scope) => {
    const c = 'code-' + ++g.seq
    g.codes.set(c, scope)
    return c
  }
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const ch of req) chunks.push(ch)
    const buf = Buffer.concat(chunks)
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type })
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
    }
    const url = new URL(req.url, 'http://x')
    if (url.pathname === '/token') {
      const p = Object.fromEntries(new URLSearchParams(buf.toString()))
      g.tokenCalls.push({ grant: p.grant_type, redirect: p.redirect_uri, hasSecret: Boolean(p.client_secret) })
      if (!p.client_secret || p.client_id !== 'local-test-client') return send(401, { error: 'invalid_client' })
      if (p.grant_type === 'authorization_code') {
        const scope = g.codes.get(p.code)
        if (!scope) return send(400, { error: 'invalid_grant' })
        g.codes.delete(p.code)
        const rt = 'rt-' + ++g.seq
        g.refresh.set(rt, scope)
        return send(200, { access_token: 'fake-a' + ++g.seq, refresh_token: rt, expires_in: 3599, scope, token_type: 'Bearer' })
      }
      if (p.grant_type === 'refresh_token') {
        if (g.withdrawn || !g.refresh.has(p.refresh_token)) return send(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
        return send(200, { access_token: 'fake-r' + ++g.seq, expires_in: 3599, scope: g.refresh.get(p.refresh_token), token_type: 'Bearer' })
      }
      return send(400, { error: 'unsupported_grant_type' })
    }
    if (url.pathname === '/revoke') {
      const p = Object.fromEntries(new URLSearchParams(buf.toString()))
      g.revoked.push(p.token)
      g.refresh.delete(p.token)
      return send(200, {})
    }
    // Drive: /drive/v3/... and /upload/drive/v3/...
    if (!/^Bearer fake-/.test(req.headers.authorization || '') || g.withdrawn) return send(401, { error: 'no token' })
    g.driveCalls++
    const ct = req.headers['content-type'] || ''
    let body
    if (buf.length) {
      if (ct.startsWith('multipart/')) body = await new Request('http://x/', { method: 'POST', headers: { 'content-type': ct }, body: buf }).formData()
      else if (ct.includes('json')) body = buf.toString('utf8')
      else body = new Uint8Array(buf)
    }
    const r = await drive.fetch('https://www.googleapis.com' + req.url, { method: req.method, body })
    send(r.status, Buffer.from(await r.arrayBuffer()), r.headers.get('content-type') || 'application/octet-stream')
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ g, close: () => server.close() })))
}
