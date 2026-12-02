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
    this.timeoutMs = 60000
  }

  pythonPath() {
    const venv = path.join(this.root, '.venv', 'bin', 'python')
    return fs.existsSync(venv) ? venv : 'python3'
  }

  start() {
    this.proc = spawn(this.pythonPath(), [path.join(this.root, 'checker', 'stepcheck.py')], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const rl = readline.createInterface({ input: this.proc.stdout })
    rl.on('line', (line) => {
      const job = this.queue.shift()
      if (!job) return
      clearTimeout(job.timer)
      try {
        job.resolve(JSON.parse(line))
      } catch (e) {
        job.reject(e)
      }
    })
    this.proc.on('exit', () => {
      this.proc = null
      while (this.queue.length) this.queue.shift().reject(new Error('Step checker stopped'))
    })
  }

  check(items) {
    if (!this.proc) this.start()
    return new Promise((resolve, reject) => {
      const job = { resolve, reject }
      job.timer = setTimeout(() => {
        // a stuck SymPy computation: restart the worker
        reject(new Error('Step checker timed out'))
        if (this.proc) this.proc.kill()
      }, this.timeoutMs)
      this.queue.push(job)
      this.proc.stdin.write(JSON.stringify({ id: Date.now(), items }) + '\n')
    })
  }
}

module.exports = { StepChecker }
