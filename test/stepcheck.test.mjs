// The step checker (checker/stepcheck.py behind server/stepchecker.js): sums and binomials are checked fast, a step
// that takes too long ends by itself, and a worker that has to be restarted does not take the waiting requests down.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { StepChecker } = require('../server/stepchecker.js')
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const math = (value) => ({ kind: 'math', value })

// the real checker needs Python with SymPy (start.sh sets it up); without it these tests are skipped
const python = new StepChecker(ROOT).pythonPath()
let sympy = true
try {
  execFileSync(python, ['-c', 'import sympy, antlr4'], { stdio: 'ignore' })
} catch {
  sympy = false
}

test('a sum up to n is checked by sampling whole numbers, quickly', { skip: !sympy }, async () => {
  const c = new StepChecker(ROOT)
  try {
    const t0 = Date.now()
    const { results } = await c.check([
      math('\\left(a+b\\right)^n=\\sum_{k=0}^n\\binom{n}{k}a^{n-k}b^k=\\sum_{k=0}^n\\frac{n!}{k!\\left(n-k\\right)!}a^{n-k}b^k'),
      math('\\sum_{k=1}^{10}k=54'),
      math('\\binom{n}{2}=\\frac{n\\left(n-1\\right)}{2}'),
      math('\\left(-1\\right)^k\\frac{8!}{k!\\left(8-k\\right)!}\\frac{2^8x^8}{2^kx^k}\\frac{1}{x^k}=\\left(-1\\right)^k\\frac{256\\cdot8!}{2^kk!\\left(8-k\\right)!}\\left(x^{8-2k}\\right)'),
    ])
    assert.deepEqual(results.map((r) => r.status), ['ok', 'error', 'ok', 'ok'])
    assert.ok(Date.now() - t0 < 20000, 'the binomial theorem used to hang the checker for a minute')
  } finally {
    c.proc?.kill()
  }
})

test('an equation SymPy cannot solve quickly is left uncompared, and a new definition is not a wrong rewrite', { skip: !sympy }, async () => {
  const c = new StepChecker(ROOT)
  try {
    const t0 = Date.now()
    const { results } = await c.check([
      math('\\left(2x-\\frac{1}{x}\\right)^8=\\sum_{k=0}^8\\binom{8}{k}a^{8-k}b^k'),
      math('a=2x'),
      math('b=-\\frac{1}{x}'),
      math('\\binom{8}{k}\\left(2x\\right)^{8-k}\\left(-\\frac{1}{x}\\right)^k=\\frac{8!}{k!\\left(8-k\\right)!}\\left(2x\\right)^{8-k}\\left(-\\frac{1}{x}\\right)^k=Ax^4'),
      math('2a+4b=8'),
      math('a+2b=5'),
    ])
    const st = results.map((r) => r.status)
    assert.ok(!results.some((r) => /Timed out/.test(r.message)), 'no step runs into its time limit')
    assert.ok(!['warn', 'error'].includes(st[1]) && !['warn', 'error'].includes(st[2]), 'a = 2x and b = -1/x are definitions, not wrong steps')
    assert.equal(st[5], 'warn', 'a real wrong rewrite is still caught')
    assert.ok(Date.now() - t0 < 15000)
  } finally {
    c.proc?.kill()
  }
})

test('physics: units and values are checked, a rounded result agrees, a wrong unit does not', { skip: !sympy }, async () => {
  const c = new StepChecker(ROOT)
  const run = async (lines, mode = 'physics') => (await c.check(lines.map(math), mode)).results
  try {
    // the formula, the values with units, the result
    let r = await run(['a=\\frac{F}{m}=\\frac{12\\ \\text{N}}{3{,}0\\ \\text{kg}}=4{,}0\\ \\frac{\\text{m}}{\\text{s}^2}'])
    assert.equal(r[0].status, 'ok')
    assert.match(r[0].message, /Value and unit agree/)
    r = await run(['a=\\frac{F}{m}=\\frac{12\\ \\text{N}}{3{,}0\\ \\text{kg}}=4{,}0\\ \\frac{\\text{m}}{\\text{s}}'])
    assert.equal(r[0].status, 'error')
    assert.match(r[0].message, /Units do not match/)
    r = await run(['a=\\frac{F}{m}=\\frac{12\\ \\text{N}}{3{,}0\\ \\text{kg}}=5{,}0\\ \\frac{\\text{m}}{\\text{s}^2}'])
    assert.equal(r[0].status, 'error')
    assert.match(r[0].message, /about \$4\$, not \$5\$/)
    // prefixes and other units, rounding, temperatures
    r = await run(['v=72\\ \\mathrm{km/h}=20\\ \\mathrm{m/s}', 'v=10{,}4\\ \\frac{\\text{m}}{\\text{s}}=37{,}6\\ \\frac{\\text{km}}{\\text{h}}', 'T=20\\ °C=293\\ \\mathrm{K}', 'm=250\\ \\text{g}=2{,}5\\ \\text{kg}'])
    assert.deepEqual(r.map((x) => x.status), ['ok', 'ok', 'ok', 'error'])
    // a value follows from the formula and the values given on earlier lines
    r = await run(['m=3{,}0\\ \\text{kg}', 'F=12\\ \\text{N}', 'a=\\frac{F}{m}', 'a=4{,}0\\ \\frac{\\text{m}}{\\text{s}^2}', 'a=40\\ \\frac{\\text{m}}{\\text{s}^2}'])
    assert.equal(r[3].status, 'ok')
    assert.match(r[3].message, /Follows from/)
    assert.equal(r[4].status, 'warn')
    // units typed straight after the number may confirm a line, never fault it; symbols stay symbols
    r = await run(['W=Fs=12N\\cdot3m=36J', 'W=Fs=12N\\cdot3m=36W', 'F=2mg', '2x=6', 'x=3'])
    assert.equal(r[0].status, 'ok')
    assert.equal(r[1].status, 'unknown')
    assert.ok(!['warn', 'error'].includes(r[2].status))
    assert.match(r[4].message, /Equivalent to the previous step/)
    // the same lines read as mathematics are what they always were
    r = await run(['\\frac{1}{3}=0{,}33', '\\sqrt{2}\\approx1{,}41', '\\sqrt{2}\\approx1{,}5'], null)
    assert.deepEqual(r.map((x) => x.status), ['error', 'ok', 'error'])
  } finally {
    c.proc?.kill()
  }
})

// a stand-in worker: answers every line, except that a request with "hang" in it never answers
function fakeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desq-checker-'))
  fs.mkdirSync(path.join(root, 'checker'))
  fs.writeFileSync(
    path.join(root, 'checker', 'stepcheck.py'),
    'import sys, json, time\nfor line in sys.stdin:\n    if "hang" in line:\n        time.sleep(600)\n    sys.stdout.write(json.dumps({"results": [line.strip()[-12:]]}) + "\\n")\n    sys.stdout.flush()\n',
  )
  return root
}

test('a stuck request fails alone: the requests waiting behind it get a fresh worker', async () => {
  const c = new StepChecker(fakeRoot())
  c.timeoutMs = 400
  try {
    const stuck = c.check([math('hang')])
    const waiting = [c.check([math('x=1')]), c.check([math('x=2')])]
    await assert.rejects(stuck, /timed out/)
    const done = await Promise.all(waiting)
    assert.equal(done.length, 2)
    assert.ok(done.every((d) => Array.isArray(d.results)))
    // and the checker keeps working afterwards
    assert.ok(Array.isArray((await c.check([math('x=3')])).results))
  } finally {
    c.proc?.kill()
  }
})

test('the clock runs for the request being worked on, not for the ones waiting', async () => {
  const c = new StepChecker(fakeRoot())
  c.timeoutMs = 60000
  try {
    const all = await Promise.all(Array.from({ length: 5 }, (_, i) => c.check([math('x=' + i)])))
    assert.equal(all.length, 5)
    assert.equal(c.queue.length, 0)
  } finally {
    c.proc?.kill()
  }
})
