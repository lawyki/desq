// The command palette (Ctrl/Cmd+K) and the keyboard shortcuts sheet (?). Plain DOM and no app state: app.js hands
// over a function that lists the commands that make sense right now, and the shortcuts to show.
//
// A command: { label, hint?, group: 'Actions' | 'Tasks' | 'Sets', keys?, words?, run() }

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '')
export const modKey = () => (isMac() ? '⌘' : 'Ctrl')

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

// how well the query matches a text: every query character in order, with extra points for word starts and runs;
// null when it does not match. Returns the matched positions for highlighting.
export function fuzzy(query, text) {
  const q = fold(query).replace(/\s+/g, ' ').trim()
  if (!q) return { score: 0, at: [] }
  const t = fold(text)
  // a plain substring wins
  const sub = t.indexOf(q)
  if (sub >= 0) {
    const start = sub === 0 || /[\s·(\-_/]/.test(t[sub - 1])
    return { score: 100 + (start ? 50 : 0) - sub * 0.5 - t.length * 0.05, at: [...q].map((_, i) => sub + i) }
  }
  let score = 0
  let ti = 0
  let run = 0
  const at = []
  for (const ch of q) {
    if (ch === ' ') continue
    const found = t.indexOf(ch, ti)
    if (found < 0) return null
    const start = found === 0 || /[\s·(\-_/]/.test(t[found - 1])
    run = found === ti ? run + 1 : 0
    score += 1 + (start ? 6 : 0) + run * 2 - Math.min(found - ti, 8) * 0.3
    at.push(found)
    ti = found + 1
  }
  return { score: score - t.length * 0.05, at }
}

const highlight = (text, at) => {
  if (!at.length) return escHtml(text)
  const marks = new Set(at)
  let out = ''
  let open = false
  ;[...String(text)].forEach((ch, i) => {
    const m = marks.has(i)
    if (m && !open) out += '<mark>'
    if (!m && open) out += '</mark>'
    open = m
    out += escHtml(ch)
  })
  return out + (open ? '</mark>' : '')
}

export function createPalette({ commands, shortcuts }) {
  const root = document.createElement('div')
  root.className = 'palette hidden'
  root.innerHTML = `
    <div class="palette-card" role="dialog" aria-modal="true" aria-label="Commands">
      <input class="palette-input" type="text" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list"
        placeholder="Open a task or set, or run a command" autocomplete="off" spellcheck="false" />
      <button type="button" class="palette-close" data-cancel>Cancel</button>
      <ul class="palette-list" id="palette-list" role="listbox" aria-label="Results"></ul>
      <div class="palette-foot">↑↓ choose · Enter run · Esc close · <a href="#" data-keys>Shortcuts (?)</a></div>
    </div>`
  const sheet = document.createElement('div')
  sheet.className = 'palette hidden'
  sheet.innerHTML = `<div class="palette-card sheet" role="dialog" aria-modal="true" aria-labelledby="keys-title" tabindex="-1">
      <div class="modal-head"><h2 id="keys-title">Keyboard shortcuts</h2><button type="button" class="btn ghost" data-close aria-label="Close">✕</button></div>
      <dl class="keys"></dl></div>`
  document.body.append(root, sheet)
  const input = root.querySelector('.palette-input')
  const list = root.querySelector('.palette-list')
  let items = []
  let active = 0
  let returnFocus = null

  function render() {
    const q = input.value
    const all = commands()
    let shown
    if (!q.trim()) {
      // nothing typed: the actions, then the tasks and sets as listed
      shown = [...all.filter((c) => c.group === 'Actions'), ...all.filter((c) => c.group !== 'Actions').slice(0, 30)].map((c) => ({ c, at: [] }))
    } else {
      shown = []
      for (const c of all) {
        const m = fuzzy(q, c.label)
        // the extra words only count as a whole piece of text, never as scattered letters
        const w = m ? null : c.words && fuzzy(q, c.words)
        if (!m && !(w && w.score >= 100)) continue
        shown.push({ c, at: m ? m.at : [], score: (m ? m.score : w.score - 20) + (c.group === 'Actions' ? 5 : 0) })
      }
      shown.sort((a, b) => b.score - a.score)
      shown = shown.slice(0, 60)
    }
    items = shown
    active = Math.min(active, Math.max(0, items.length - 1))
    let group = null
    list.innerHTML = items.length
      ? items
          .map(({ c, at }, i) => {
            const head = !q.trim() && c.group !== group ? `<li class="palette-group" role="presentation">${escHtml((group = c.group))}</li>` : ''
            return `${head}<li role="option" id="pal-${i}" data-i="${i}" class="palette-item${i === active ? ' active' : ''}" aria-selected="${i === active}">
              <span class="palette-label">${highlight(c.label, at)}</span>${c.hint ? `<span class="palette-hint">${escHtml(c.hint)}</span>` : ''}${c.keys ? `<kbd>${escHtml(c.keys)}</kbd>` : ''}</li>`
          })
          .join('')
      : '<li class="palette-empty" role="presentation">Nothing matches. Try another word, or Esc to close.</li>'
    input.setAttribute('aria-activedescendant', items.length ? `pal-${active}` : '')
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }

  function move(d) {
    if (!items.length) return
    active = (active + d + items.length) % items.length
    list.querySelectorAll('.palette-item').forEach((li) => {
      const on = Number(li.dataset.i) === active
      li.classList.toggle('active', on)
      li.setAttribute('aria-selected', on)
    })
    input.setAttribute('aria-activedescendant', `pal-${active}`)
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }

  function run(i) {
    const it = items[i]
    if (!it) return
    close(false)
    // in a task of its own, after timers that are already due: an editor that was typed in a moment ago reports its
    // change in such a timer, and a command that leaves the task (Back, another task) must see that change
    setTimeout(() => Promise.resolve().then(() => it.c.run()).catch((e) => console.error(e)), 0)
  }

  function open() {
    if (!sheet.classList.contains('hidden')) closeSheet(false)
    if (!root.classList.contains('hidden')) return input.select()
    returnFocus = document.activeElement
    input.value = ''
    active = 0
    root.classList.remove('hidden')
    document.body.classList.add('palette-open')
    render()
    input.focus()
  }
  function close(restore = true) {
    root.classList.add('hidden')
    document.body.classList.remove('palette-open')
    if (restore && returnFocus?.focus) returnFocus.focus()
  }

  function openSheet() {
    if (!root.classList.contains('hidden')) close(false)
    returnFocus = returnFocus && !root.classList.contains('hidden') ? returnFocus : document.activeElement
    sheet.querySelector('.keys').innerHTML = shortcuts()
      .map(([k, what]) => `<dt>${k.split(' / ').map((x) => `<kbd>${escHtml(x)}</kbd>`).join(' or ')}</dt><dd>${escHtml(what)}</dd>`)
      .join('')
    sheet.classList.remove('hidden')
    document.body.classList.add('palette-open')
    sheet.querySelector('.sheet').focus()
  }
  function closeSheet(restore = true) {
    sheet.classList.add('hidden')
    document.body.classList.remove('palette-open')
    if (restore && returnFocus?.focus) returnFocus.focus()
  }

  input.addEventListener('input', () => {
    active = 0
    render()
  })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(active)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      close()
    } else if (e.key === 'Tab') e.preventDefault() // the focus stays in the palette
  })
  list.addEventListener('mousedown', (e) => e.preventDefault()) // keep the focus in the input
  list.addEventListener('click', (e) => {
    const li = e.target.closest('.palette-item')
    if (li) run(Number(li.dataset.i))
  })
  // touch screens have no Esc: a Cancel button in the input row (shown on touch and narrow screens only)
  root.querySelector('[data-cancel]').addEventListener('click', () => close())
  root.addEventListener('mousedown', (e) => {
    if (e.target === root) close()
  })
  root.querySelector('[data-keys]').addEventListener('click', (e) => {
    e.preventDefault()
    openSheet()
  })
  sheet.addEventListener('mousedown', (e) => {
    if (e.target === sheet) closeSheet()
  })
  sheet.querySelector('[data-close]').addEventListener('click', () => closeSheet())
  sheet.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === '?') {
      e.preventDefault()
      closeSheet()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      sheet.querySelector('[data-close]').focus()
    }
  })

  return { open, close, openSheet, closeSheet, isOpen: () => !root.classList.contains('hidden') || !sheet.classList.contains('hidden') }
}
