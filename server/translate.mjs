// Translates a task statement (HTML from the YTL editor) between English and Finnish with the Claude API.
// Shared by the Worker (cloud/worker.js) and the local server (server/index.js).
// Every <img> (formula images: .../math.svg?latex=..., pasted images) is swapped for a
// placeholder before the text goes to the model and put back afterwards, so images pass through untouched.

const TERMS = 'derivative = derivaatta, slope = kulmakerroin, definite integral = määrätty integraali, indefinite integral / antiderivative = integraalifunktio, tangent line = tangentti, extreme value = ääriarvo, local maximum = paikallinen maksimi, zero of a function = nollakohta, domain = määrittelyjoukko, range = arvojoukko, equation = yhtälö, inequality = epäyhtälö, sequence = lukujono, series = sarja, vector = vektori, probability = todennäköisyys, expected value = odotusarvo, standard deviation = keskihajonta, function = funktio, graph = kuvaaja, area = pinta-ala, volume = tilavuus, exact value = tarkka arvo, justify = perustele'

const COMMON = `- Keep every HTML tag and attribute exactly as it is; translate only the human-readable text between tags.
- Placeholders of the form ⟦IMG0⟧, ⟦IMG1⟧ ... stand for formulas and images. Copy each one unchanged, exactly once, in the place it belongs in the translated sentence.
- Keep numbers, units, variable names and part labels such as a), b) unchanged.
- Output only the translated HTML: no comments, no code fences, no explanation.`

const SYSTEM_EN_FI = `You translate Finnish matriculation-exam style mathematics, physics and chemistry task statements from English into Finnish.

Rules:
- Use the standard Finnish terms of Finnish upper secondary school (lukio) and the matriculation exam, for example: ${TERMS}.
- Keep the instructions' register and imperative style as in Finnish exam tasks ("Määritä", "Laske", "Osoita", "Perustele vastauksesi").
- Use a decimal comma in numbers written as plain text (3.5 -> 3,5).
${COMMON}`

const SYSTEM_FI_EN = `You translate Finnish matriculation-exam style mathematics, physics and chemistry task statements from Finnish into English.

Rules:
- Use the standard English mathematical terms (for example ${TERMS.replace(/(\w[^=,]*?) = ([^,]+)/g, '$2 = $1')}), not word-for-word translations.
- Keep the style of exam instructions ("Determine", "Calculate", "Show that", "Justify your answer").
- Use a decimal point in numbers written as plain text (3,5 -> 3.5).
${COMMON}`

// from: 'en' (English -> Finnish, the default) or 'fi' (Finnish -> English)
export async function translateHtml(html, { from = 'en', apiKey, model, baseUrl, fetchImpl = fetch }) {
  const src = String(html || '')
  if (!src.trim()) return ''
  if (!apiKey) throw new Error('No ANTHROPIC_API_KEY: translation is off.')

  const imgs = []
  const masked = src.replace(/<img\b[^>]*>/gi, (tag) => {
    imgs.push(tag)
    return `⟦IMG${imgs.length - 1}⟧`
  })
  // only formulas or images, no words: nothing to translate
  if (!masked.replace(/⟦IMG\d+⟧|<[^>]*>|&nbsp;|\s/g, '').trim()) return src

  const res = await fetchImpl(`${baseUrl || 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: model || 'claude-sonnet-5-5',
      max_tokens: 8000,
      system: from === 'fi' ? SYSTEM_FI_EN : SYSTEM_EN_FI,
      messages: [{ role: 'user', content: masked }],
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`Translation failed (${res.status}): ${data?.error?.message || 'API error'}`)
  let out = (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim()
  out = out.replace(/^```(?:html)?\s*/i, '').replace(/\s*```$/, '')

  // every image must come back exactly once
  for (let i = 0; i < imgs.length; i++) {
    const n = out.split(`⟦IMG${i}⟧`).length - 1
    if (n !== 1) throw new Error('Translation dropped or repeated a formula; try again.')
  }
  if (/⟦IMG\d+⟧/.test(out.replace(/⟦IMG(\d+)⟧/g, (m, i) => (Number(i) < imgs.length ? '' : m)))) {
    throw new Error('Translation invented a formula placeholder; try again.')
  }
  return out.replace(/⟦IMG(\d+)⟧/g, (m, i) => imgs[Number(i)])
}

export const translateHtmlToFinnish = (html, opts) => translateHtml(html, { ...opts, from: 'en' })

// same hash in the browser (crypto.subtle) and here, stored as promptFiSourceHash
export async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s || '')))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
