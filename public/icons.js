// The line icons that app.js draws: 16px, 1.6px stroke, round caps, currentColor (style.css .ic). The icons of the
// fixed markup (header, sidebar, ribbon, tab bar) are inline in index.html, in the same style. Every status icon sits
// next to a word; an icon alone is only for the sidebar, theme and close buttons, which have an aria-label.
export const ICONS = {
  plus: '<path d="M8 3v10M3 8h10"/>',
  info: '<circle cx="8" cy="8" r="5.5"/><path d="M8 7.2v3.5M8 5.2v.1"/>',
  back: '<path d="M10 3.5 5.5 8 10 12.5"/>',
  next: '<path d="M6 3.5 10.5 8 6 12.5"/>',
  grade: '<path d="M2.5 12a5.5 5.5 0 0 1 11 0M8 12l2.5-3.5"/>',
  lock: '<rect x="4" y="7" width="8" height="6" rx="1"/><path d="M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
  timer: '<circle cx="8" cy="8.5" r="5"/><path d="M8 6v2.5l1.8 1.2M6.5 2h3"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M3.5 10.5h-1v-8h8v1"/>',
  ok: '<path d="M3 8.5 6.5 12 13 4.5"/>',
  list: '<path d="M2.5 4h11M2.5 8h11M2.5 12h7"/>',
  warn: '<path d="M8 3 14 13H2zM8 7v2.5M8 11.2v.1"/>',
  exam: '<rect x="3" y="2.5" width="10" height="11" rx="1.5"/><path d="M5.5 6h5M5.5 8.5h5M5.5 11h3"/>',
}

// an icon as markup: decorative (aria-hidden), the word next to it says what it is
export const ic = (name, cls = '') => `<svg class="ic${cls ? ' ' + cls : ''}" viewBox="0 0 16 16" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`

// areas: a lobby's colour and glyph (style.css .a-alg, .a-trig, .a-proof; .a-none for everything else). Status
// colours (ok, warn, err) are never area colours.
export const AREA_OF_LOBBY = { 'algebra-1': 'alg', 'algebra-2': 'alg', 'trig-1': 'trig', 'trig-2': 'trig', proof: 'proof' }
export const AREA_GLYPH = { alg: 'x²', trig: 'θ', proof: '∴', none: '≡' }
export const areaOf = (lobbyId) => AREA_OF_LOBBY[lobbyId] || 'none'
export const glyphOf = (lobbyId) => AREA_GLYPH[areaOf(lobbyId)]
