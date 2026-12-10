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
  grid: '<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/>',
  review: '<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5"/>',
  bars: '<path d="M3 13V8M8 13V3M13 13V6"/>',
  sheet: '<path d="M4 2.5h6l2.5 2.5v8.5H4zM6.5 7h3M6.5 9.5h3"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>',
  plug: '<path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0zM8 11v2.5"/>',
  gear: '<circle cx="8" cy="8" r="2"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6 5 5M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4"/>',
  compass: '<circle cx="8" cy="8" r="5.5"/><path d="m10.3 5.7-1.4 3.2-3.2 1.4 1.4-3.2z"/>',
}

// an icon as markup: decorative (aria-hidden), the word next to it says what it is
export const ic = (name, cls = '') => `<svg class="ic${cls ? ' ' + cls : ''}" viewBox="0 0 16 16" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`

// areas: a lobby's colour and glyph (style.css .a-alg, .a-trig, .a-proof; .a-none for everything else). Status
// colours (ok, warn, err) are never area colours.
export const AREA_OF_LOBBY = { 'algebra-1': 'alg', 'algebra-2': 'alg', 'trig-1': 'trig', 'trig-2': 'trig', proof: 'proof' }
export const AREA_GLYPH = { alg: 'x²', trig: 'θ', proof: '∴', none: '≡' }
export const areaOf = (lobbyId) => AREA_OF_LOBBY[lobbyId] || 'none'
export const glyphOf = (lobbyId) => AREA_GLYPH[areaOf(lobbyId)]
