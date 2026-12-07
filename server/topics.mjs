// Groups the graders' comments on a student's answers by topic, for the progress page (B5): one call to the
// Claude API. Shared by the Worker (cloud/worker.js) and the local server (server/index.js); both cache the result
// until the comments change. items: [{ n, id, task, type, severity, text }] (public/progress.js topicItems).

const TOOL = {
  name: 'submit_topics',
  description: 'The topics the comments fall into, the most frequent first.',
  input_schema: {
    type: 'object',
    properties: {
      topics: {
        type: 'array',
        maxItems: 6,
        items: {
          type: 'object',
          properties: {
            topic: { type: 'string', description: 'A short name, 2 to 5 words, e.g. "Justifying extreme values".' },
            advice: { type: 'string', description: 'One sentence: what to practise or do differently.' },
            items: { type: 'array', items: { type: 'integer' }, description: 'The numbers of the comments in this topic.' },
          },
          required: ['topic', 'advice', 'items'],
        },
      },
    },
    required: ['topics'],
  },
}

const system = (lang) => `You read the comments graders wrote about a Finnish upper secondary school student's answers to mathematics and physics tasks (matriculation exam style). Group the comments into at most 6 topics: recurring mathematical skills or habits, such as "Sign errors in derivatives", "Justifying extreme values", "Units in the final answer". Put each comment in the one topic it fits best; leave out comments that fit no recurring topic. Order the topics by how many comments they hold. Write the topic names and the advice in ${lang === 'fi' ? 'Finnish, with the standard Finnish mathematical terms of lukio and the matriculation exam' : 'English'}. Answer by calling submit_topics exactly once.`

export async function groupIssues(items, { lang = 'en', apiKey, model, baseUrl, fetchImpl = fetch }) {
  if (!items.length) return []
  if (!apiKey) throw new Error('No ANTHROPIC_API_KEY: topics are off.')
  const res = await fetchImpl(`${baseUrl || 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: model || 'claude-sonnet-5-5',
      max_tokens: 4000,
      system: system(lang),
      tools: [TOOL],
      tool_choice: { type: 'tool', name: TOOL.name },
      messages: [{ role: 'user', content: items.map((i) => `${i.n}. [${i.task}] (${i.type}, ${i.severity}) ${i.text}`).join('\n') }],
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`Grouping the comments failed (${res.status}): ${data?.error?.message || 'API error'}`)
  const call = (data.content || []).find((b) => b.type === 'tool_use' && b.name === TOOL.name)
  if (!call) throw new Error('Grouping the comments failed: no answer.')
  return cleanTopics(call.input?.topics, items)
}

// keep only real comment numbers, each in one topic; the biggest topics first
export function cleanTopics(topics, items) {
  const known = new Map(items.map((i) => [i.n, i]))
  const used = new Set()
  return (Array.isArray(topics) ? topics : [])
    .slice(0, 6)
    .map((t) => {
      const ns = (Array.isArray(t?.items) ? t.items : []).map(Number).filter((n) => known.has(n) && !used.has(n))
      ns.forEach((n) => used.add(n))
      return { topic: String(t?.topic || '').slice(0, 80), advice: String(t?.advice || '').slice(0, 300), count: ns.length, tasks: [...new Set(ns.map((n) => known.get(n).id))] }
    })
    .filter((t) => t.topic && t.count)
    .sort((a, b) => b.count - a.count)
}

// GRADER_MOCK=1 on the local server: topics from the kinds of mistakes, no API call
export function mockTopics(items, lang = 'en') {
  const by = {}
  for (const i of items) (by[i.type] ||= []).push(i.n)
  const topics = Object.entries(by).map(([type, ns]) => ({ topic: `${lang === 'fi' ? 'Testiaihe' : 'Mock topic'}: ${type}`, advice: lang === 'fi' ? 'Harjoittele tätä.' : 'Practise this.', items: ns }))
  return cleanTopics(topics, items)
}

// the cache key: the comments and the language
export async function topicsKey(items, lang) {
  const bytes = new TextEncoder().encode(JSON.stringify([lang, items.map((i) => [i.id, i.type, i.severity, i.text])]))
  const d = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
}
