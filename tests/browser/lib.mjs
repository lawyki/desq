// Paths shared by the browser tests, worked out from this file's place in the repo.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

export const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO = path.resolve(HERE, '../..')
// screenshots and result files (git-ignored); SHOTS_DIR puts them elsewhere
export const OUT = process.env.SHOTS_DIR || path.join(HERE, 'shots')
fs.mkdirSync(OUT, { recursive: true })
// axe-core for the accessibility checks, when installed (npm install --no-save axe-core); null skips those checks
export const AXE = (() => {
  try {
    return createRequire(path.join(REPO, 'package.json')).resolve('axe-core/axe.min.js')
  } catch {
    return null
  }
})()
