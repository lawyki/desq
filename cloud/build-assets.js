// Collects the page, the editor bundle and the MathQuill styles into .cloud-assets/,
// which the Worker serves directly (wrangler.jsonc "assets"). A UI change then goes live
// on the next deploy, without waiting for the container to restart.
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const OUT = path.join(ROOT, '.cloud-assets')

fs.rmSync(OUT, { recursive: true, force: true })
fs.cpSync(path.join(ROOT, 'public'), OUT, { recursive: true })
fs.mkdirSync(path.join(OUT, 'vendor'), { recursive: true })
fs.copyFileSync(
  require.resolve('rich-text-editor/dist/rich-text-editor-bundle.js'),
  path.join(OUT, 'vendor', 'rich-text-editor-bundle.js'),
)
fs.cpSync(path.dirname(require.resolve('@digabi/mathquill/build/mathquill.css')), path.join(OUT, 'mathquill'), {
  recursive: true,
})
console.log('cloud assets ready in', path.relative(ROOT, OUT))
