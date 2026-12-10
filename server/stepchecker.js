// Persistent SymPy worker, one JSON request per line.
const path = require('path')
const fs = require('fs')
const { spawn } = require('child_process')
const readline = require('readline')

class StepChecker {
  constructor(root) {
    this.root = root
    this.queue = []
    this.proc = null
    // the checker ends a stuck step itself (6 s) and a whole answer at 30 s (stepcheck.py); this is the last line of
    // defence, for a worker that does not answer at all
    this.timeoutMs = 45000
    this.maxWaiting = 12
  }

  pythonPath() {
    const venv = path.join(this.root, '.venv', 'bin', 'python')
    return fs.existsSync(venv) ? venv : 'python3'
  }

  start() {
    const proc = spawn(this.pythonPath(), [path.join(this.root, 'checker', 'stepcheck.py')], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    this.proc = proc
    const rl = readline.createInterface({ input: proc.stdout })
    rl.on('line', (line) => {
      const job = this.queue.shift()
      if (!job) return
      clearTimeout(job.timer)
      try {
        job.resolve(JSON.parse(line))
      } catch (e) {
        job.reject(e)
      }
      this.arm()
    })
    proc.stdin.on('error', () => {}) // a worker that died: its exit handler deals with the queue
    proc.on('exit', () => {
      if (this.proc !== proc) return
      this.proc = null
      // the request that was being worked on fails; the ones waiting behind it had nothing to do with it, so they
      // go to a fresh worker (once)
      const waiting = this.queue.splice(0)
      const head = waiting.shift()
      if (head) {
        clearTimeout(head.timer)
        head.reject(new Error(head.timedOut ? 'Step checker timed out' : 'Step checker stopped'))
      }
      for (const job of waiting) {
        if (job.retried) job.reject(new Error('Step checker stopped'))
        else {
          job.retried = true
          this.send(job)
        }
      }
    })
  }

  // the clock runs for the request the worker is on, not for the ones still waiting their turn
  arm() {
    const head = this.queue[0]
    if (!head || head.timer) return
    head.timer = setTimeout(() => {
      head.timedOut = true
      if (this.proc) this.proc.kill('SIGKILL') // a stuck SymPy computation: the exit handler restarts the worker
    }, this.timeoutMs)
  }

  send(job) {
    if (!this.proc) this.start()
    this.queue.push(job)
    this.proc.stdin.write(job.line)
    this.arm()
  }

  // mode 'physics': lines with numbers are read as quantities with units (checker/physics.py)
  check(items, mode) {
    // one worker checks one answer at a time: a long line of waiting requests is turned away instead of timing out
    if (this.queue.length >= this.maxWaiting) return Promise.reject(new Error('The step checker is busy. Try again in a moment.'))
    return new Promise((resolve, reject) => {
      this.send({ resolve, reject, line: JSON.stringify({ id: Date.now(), items, ...(mode ? { mode } : {}) }) + '\n' })
    })
  }
}

module.exports = { StepChecker }
