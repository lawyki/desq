// Task HTML (statements, answers, snapshots) is shown as HTML, and it can come from outside this app: an import, a
// Markdown file edited in Drive, a notebook handed over from another browser. sanitizeHtml keeps the small set of
// tags and attributes Desq's own content uses and drops everything else, so nothing in a task can run script.
//
// An allowlist on a parsed copy, rebuilt node by node: no element that changes how its content is parsed (script,
// style, noscript, svg, math, template, textarea ...) and no comment survives, so the result means the same when the
// page parses it again.

const KEEP = new Set([
  'div', 'p', 'br', 'span', 'img', 'b', 'strong', 'i', 'em', 'u', 's', 'sub', 'sup', 'small', 'mark', 'code', 'pre', 'blockquote', 'hr',
  'ul', 'ol', 'li', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'a',
])
// dropped with everything inside them; any other unknown element is unwrapped (its text stays)
const DROP = new Set([
  'script', 'style', 'noscript', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'svg', 'math', 'textarea', 'title', 'xmp',
  'noembed', 'noframes', 'plaintext', 'select', 'option', 'head', 'audio', 'video', 'canvas', 'form', 'button', 'input', 'link', 'meta', 'base',
])
const MAX_DEPTH = 60
const MAX_NODES = 20000
const RASTER_DATA = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i

// a URL an <img> or <a> may point at: http(s) (also relative ones), for images also a pasted raster picture
function safeUrl(value, base, { image = false } = {}) {
  const v = String(value || '').trim()
  if (!v) return ''
  if (image && RASTER_DATA.test(v)) return v
  let u
  try {
    u = new URL(v, base)
  } catch {
    return ''
  }
  if (u.protocol === 'http:' || u.protocol === 'https:') return v
  if (!image && u.protocol === 'mailto:') return v
  return ''
}
const digits = (v) => (/^\d{1,4}$/.test(String(v || '').trim()) ? String(v).trim() : '')

// html: any string. Returns HTML made only of the tags and attributes above.
// DOMParserClass and base are for tests and non-browser callers; a browser needs neither.
export function sanitizeHtml(html, { DOMParserClass = globalThis.DOMParser, base = globalThis.document?.baseURI || 'https://desqlab.com/' } = {}) {
  const text = String(html ?? '')
  if (!text || !/[<&]/.test(text)) return text.replace(/</g, '&lt;') // plain text: nothing to parse
  const doc = new DOMParserClass().parseFromString(`<!doctype html><body>${text}`, 'text/html')
  const out = doc.createElement('div')
  let nodes = 0
  const copy = (from, to, depth) => {
    for (const node of from.childNodes) {
      if (++nodes > MAX_NODES) return
      if (node.nodeType === 3) {
        to.appendChild(doc.createTextNode(node.nodeValue))
        continue
      }
      if (node.nodeType !== 1) continue // comments, processing instructions
      const tag = node.localName
      if (DROP.has(tag) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || depth >= MAX_DEPTH) continue
      if (!KEEP.has(tag)) {
        copy(node, to, depth + 1)
        continue
      }
      const el = doc.createElement(tag)
      // the allowed attributes, in the order they were written (content of Desq's own stays byte for byte)
      let drop = false
      for (const { name, value } of [...node.attributes]) {
        if (tag === 'img' && name === 'src') {
          const src = safeUrl(value, base, { image: true })
          if (src) el.setAttribute('src', src)
          else drop = true
        } else if (tag === 'img' && name === 'alt') el.setAttribute('alt', value)
        else if (tag === 'img' && (name === 'width' || name === 'height')) digits(value) && el.setAttribute(name, digits(value))
        else if (tag === 'a' && name === 'href') {
          const href = safeUrl(value, base)
          if (href) {
            el.setAttribute('href', href)
            el.setAttribute('target', '_blank')
            el.setAttribute('rel', 'noopener noreferrer')
          }
        } else if ((tag === 'td' || tag === 'th') && (name === 'colspan' || name === 'rowspan')) digits(value) && el.setAttribute(name, digits(value))
        else if (name === 'lang' && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(value)) el.setAttribute('lang', value)
      }
      if (tag === 'img' && (drop || !el.hasAttribute('src'))) continue
      to.appendChild(el)
      if (tag !== 'img' && tag !== 'br' && tag !== 'hr') copy(node, el, depth + 1)
    }
  }
  copy(doc.body, out, 0)
  return out.innerHTML
}
