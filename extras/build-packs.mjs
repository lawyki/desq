// Builds public/packs/<id>.json from packs-src/<id>/: pack.json (title, description, the sets in order) and one
// Desq task file (.md, the Inbox format with set:, course:, gradingMode:) per task, in file-name order.
// The JSON carries both the Markdown (for the public pack page, typeset with KaTeX) and the editor HTML (for
// "Add to my notebook"). Run: node extras/build-packs.mjs   (npm test checks the JSON is up to date)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseTaskMd, mdToHtml } from '../public/mdconv.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'packs-src')

export function buildPack(id) {
  const dir = path.join(SRC, id)
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8'))
  const sets = meta.sets.map((s) => ({ ...s, subject: s.subject || 'Mathematics (long)', tasks: [] }))
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
    const p = parseTaskMd(fs.readFileSync(path.join(dir, f), 'utf8'))
    if (!p.ok) throw new Error(`${id}/${f}: ${p.error}`)
    const x = p.fields
    const set = sets.find((s) => s.title === x.inbox?.set)
    if (!set) throw new Error(`${id}/${f}: set "${x.inbox?.set}" is not in pack.json`)
    const lines = String(x.guidelines || '').split('\n').map((s) => s.trim()).filter(Boolean)
    set.tasks.push({
      title: x.title, subject: x.subject || set.subject, source: x.source || set.title, maxPoints: x.maxPoints ?? 12,
      gradingMode: x.inbox?.gradingMode || 'drill',
      promptMd: x.promptMd, promptFiMd: x.promptFiMd,
      promptHtml: mdToHtml(x.promptMd), promptHtmlFi: mdToHtml(x.promptFiMd || ''),
      guidelines: x.guidelines || '', answer: (lines[0] || '').replace(/^Answer( \(.*?\))?:\s*/, ''), marking: lines.slice(1),
    })
  }
  for (const s of sets) if (!s.tasks.length) throw new Error(`${id}: set "${s.title}" has no tasks`)
  return { id: meta.id || id, title: meta.title, description: meta.description, sets }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  for (const id of fs.readdirSync(SRC)) {
    const pack = buildPack(id)
    fs.writeFileSync(path.join(ROOT, 'public', 'packs', `${id}.json`), JSON.stringify(pack) + '\n')
    console.log(`${id}: ${pack.sets.length} sets, ${pack.sets.reduce((a, s) => a + s.tasks.length, 0)} tasks`)
  }
}
