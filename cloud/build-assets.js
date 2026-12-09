// Collects the page, the editor bundle and the MathQuill styles into .cloud-assets/,
// which the Worker serves directly (wrangler.jsonc "assets"). A UI change then goes live
// on the next deploy, without waiting for the container to restart.
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const OUT = path.join(ROOT, '.cloud-assets')

fs.rmSync(OUT, { recursive: true, force: true })
// public/package.json only tells Node (npm test) that the browser code is ES modules
fs.cpSync(path.join(ROOT, 'public'), OUT, { recursive: true, filter: (src) => src !== path.join(ROOT, 'public', 'package.json') })
fs.mkdirSync(path.join(OUT, 'vendor'), { recursive: true })
fs.copyFileSync(
  require.resolve('rich-text-editor/dist/rich-text-editor-bundle.js'),
  path.join(OUT, 'vendor', 'rich-text-editor-bundle.js'),
)
fs.cpSync(path.dirname(require.resolve('@digabi/mathquill/build/mathquill.css')), path.join(OUT, 'mathquill'), {
  recursive: true,
})
// the formula sheet (B6): every formula rendered once here, with the editor's own MathJax setup, so the panel opens
// at once instead of asking the container for each image; if this fails the panel falls back to /math.svg
;(async () => {
  // lobbies (lobbies/, written by the content chat): checked and built into lobby-data/ on every deploy, so a content
  // push needs no rebuild. A content problem stops the deploy (npm test names the file and the problem).
  const { writeLobbyData } = await import('../extras/lobbies.mjs')
  const lobbies = writeLobbyData(path.join(OUT, 'lobby-data'))
  console.log('lobbies:', lobbies.map((l) => l.id).join(', ') || 'none')
  try {
    const { allTex } = await import('../public/formulas.js')
    const { latexToSvg } = require('rich-text-editor/server/mathSvg.js')
    const svgs = {}
    for (const tex of allTex()) svgs[tex] = await new Promise((resolve) => latexToSvg(tex, resolve))
    fs.writeFileSync(path.join(OUT, 'formula-sheet.json'), JSON.stringify(svgs))
    console.log('formula sheet:', Object.keys(svgs).length, 'formulas')
  } catch (e) {
    console.warn('formula sheet not rendered:', e.message)
  }
  console.log('cloud assets ready in', path.relative(ROOT, OUT))
  process.exit(0)
})()
