// sanitizeHtml: Desq's own content passes unchanged, anything that could run script does not, and the result
// means the same when it is parsed again with scripting on (as the page does).
import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { sanitizeHtml } from '../public/sanitize.js'

const { window } = new JSDOM('')
const opts = { DOMParserClass: window.DOMParser, base: 'https://desqlab.com/' }
const clean = (html) => sanitizeHtml(html, opts)
// the page's view of the result: parsed with scripts enabled, as innerHTML in a live document would be
const live = (html) => {
  const dom = new JSDOM(`<!doctype html><body><div id="x"></div>`, { runScripts: 'dangerously' })
  dom.window.document.getElementById('x').innerHTML = html
  return dom.window.document
}
const dangerous = (doc) => {
  const bad = []
  for (const el of doc.querySelectorAll('*')) {
    if (['script', 'iframe', 'object', 'embed', 'svg', 'math', 'style', 'base', 'form', 'link', 'meta'].includes(el.localName)) bad.push(el.localName)
    for (const a of el.attributes) {
      if (a.name.startsWith('on') || a.name === 'style' || a.name === 'srcdoc') bad.push(`${el.localName}[${a.name}]`)
      if (['href', 'src', 'xlink:href', 'action', 'formaction'].includes(a.name) && /^\s*(javascript|vbscript|data:text)/i.test(a.value.replace(/[\u0000- ]/g, ''))) bad.push(`${el.localName}[${a.name}=${a.value}]`)
    }
  }
  return bad
}

test('what the editor and the lobbies write passes unchanged', () => {
  for (const html of [
    'Solve <img src="/math.svg?latex=x%5E2-5x%2B6%3C0" alt="x^2-5x+6<0">.',
    '<div>First line</div><div><br></div><p>x = 2 <img alt="x=2" src="/math.svg?latex=x%3D2"></p>',
    '<img src="data:image/png;base64,iVBORw0KGgo=" alt="">',
    '<img src="images/abc123.png">',
    'plain text, 2 &lt; 3 &amp; 4 &gt; 1',
    '<span lang="fi">Ratkaise</span> <b>a)</b> <i>x</i><sub>1</sub><sup>2</sup>',
    '<ul><li>one</li><li>two</li></ul><table><tbody><tr><td colspan="2">a</td></tr></tbody></table>',
  ]) assert.equal(clean(html), html)
})

test('plain text with a stray < stays text', () => {
  assert.equal(clean('a < b'), 'a &lt; b')
  assert.equal(clean(''), '')
  assert.equal(clean(null), '')
})

test('script never survives, whatever carries it', () => {
  const attacks = [
    '<img src=x onerror=alert(1)>',
    '<script>alert(1)</script>after',
    '<noscript><!-- </noscript><img src=x onerror=alert(1)> --></noscript>',
    '<a href="java&#9;script:alert(1)">x</a>',
    '<a href=" javascript:alert(1)">x</a>',
    '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
    '<svg onload=alert(1)>',
    '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">',
    '<base href="https://evil.example/">',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
    '<form action="https://evil.example"><input name=q><button>go</button></form>',
    '<div style="background:url(javascript:alert(1))" onclick="alert(1)">x</div>',
    '<img src="javascript:alert(1)">',
    '<img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">',
    '<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">',
    '<object data="x"></object><embed src="x"><link rel=stylesheet href=x><meta http-equiv=refresh content="0;url=x">',
    '<template><img src=x onerror=alert(1)></template>',
    '<textarea><img src=x onerror=alert(1)></textarea>',
    '<p id="x" class="y" data-id="z" contenteditable>text</p>',
    '<style>*{display:none}</style><title>x</title>',
    '<details open ontoggle=alert(1)>x</details>',
  ]
  for (const html of attacks) {
    const once = clean(html)
    assert.deepEqual(dangerous(live(once)), [], `${html} -> ${once}`)
    assert.equal(clean(once), once, `not stable: ${html}`)
    assert.ok(!/ (id|class|style|on\w+|data-\w+|contenteditable)=/.test(once), once)
  }
})

test('links open outside and cannot reach back', () => {
  assert.equal(clean('<a href="https://example.com/x" onclick="x()">site</a>'), '<a href="https://example.com/x" target="_blank" rel="noopener noreferrer">site</a>')
  assert.equal(clean('<a href="javascript:x()">site</a>'), '<a>site</a>')
})

test('unknown wrappers are unwrapped, their text stays', () => {
  assert.equal(clean('<article><section>Hello <custom-x>there</custom-x></section></article>'), 'Hello there')
})

test('very deep or very large input ends without hanging', () => {
  const deep = '<div>'.repeat(5000) + 'x'
  assert.ok(clean(deep).length < 2000)
})
