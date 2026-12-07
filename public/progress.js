// The progress page (docs/roadmap-sets-polish-lean.md, B5): per course and per set, tasks done, average %, the
// trend over time and the most frequent issues in the graders' comments. Shared by the Worker and the local server
// (progressDoc: what the page needs of a task) and the app (progressModel: the numbers).
//
// The score of a task is its official score when it has one (scored tasks), otherwise its latest grading.
// "Scored average" counts official scores only; "Drill average" the latest gradings of the other tasks. Tasks of
// purple (university-level) sets are counted apart ("Purple"). An exam that is not submitted yet shows nothing.

const ISSUE_LABELS = {
  calculation: 'Calculation', reasoning: 'Reasoning', justification: 'Justification', notation: 'Notation',
  units: 'Units', missing_step: 'Missing steps', final_answer: 'Final answer', other: 'Other',
}
export const issueLabel = (type) => ISSUE_LABELS[type] || ISSUE_LABELS.other

export function progressDoc(task) {
  const og = task.officialGrade
  return {
    id: task.id,
    title: task.title || 'Untitled task',
    subject: task.subject || '',
    setId: task.setId || undefined,
    maxPoints: Number(task.maxPoints) || 12,
    copyOf: task.copyOf || undefined,
    official: og && Number.isFinite(Number(og.points)) ? { points: Number(og.points), max: Number(og.max_points) || Number(task.maxPoints) || 12, at: og.at || '', gradingId: og.gradingId || '' } : null,
    gradings: (task.gradings || []).slice(-30).map((g) => ({
      id: g.id || '',
      at: g.at || '',
      points: Number(g.result?.points) || 0,
      max: Number(g.result?.max_points) || Number(task.maxPoints) || 12,
      issues: (g.result?.issues || []).slice(0, 12).map((i) => ({ type: ISSUE_LABELS[i.type] ? i.type : 'other', severity: i.severity === 'major' ? 'major' : 'minor', text: String(i.explanation || '').slice(0, 240) })),
    })),
  }
}

const avg = (xs) => (xs.length ? Math.round((100 * xs.reduce((a, b) => a + b, 0)) / xs.length) : null)

// docs: progressDoc of every task; sets: the sets. Returns the overview, the trend, the issues and the groups.
export function progressModel(docs, sets) {
  const setById = new Map(sets.map((s) => [s.id, s]))
  const hidden = (set) => Boolean(set && set.mode === 'exam' && !set.exam?.submittedAt)
  const rows = docs.map((d) => {
    const set = d.setId ? setById.get(d.setId) || null : null
    const hide = hidden(set)
    const last = d.gradings.at(-1) || null
    const score = hide ? null : d.official ? d.official.points / (d.official.max || d.maxPoints) : last ? last.points / (last.max || d.maxPoints) : null
    return { d, set, hide, purple: set?.tier === 'purple', score, official: !hide && d.official ? d.official.points / (d.official.max || d.maxPoints) : null, last: hide ? null : last }
  })
  const stats = (list) => {
    const main = list.filter((r) => !r.purple)
    const purple = list.filter((r) => r.purple)
    const done = list.filter((r) => r.score != null)
    const trend = list
      .flatMap((r) => (r.hide ? [] : r.d.gradings.map((g) => ({ at: g.at, pct: Math.round((100 * g.points) / (g.max || r.d.maxPoints)), id: r.d.id, title: r.d.title }))))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)))
    return {
      total: list.length,
      done: done.length,
      avg: avg(main.filter((r) => r.score != null).map((r) => r.score)),
      scoredAvg: avg(main.filter((r) => r.official != null).map((r) => r.official)),
      scoredCount: main.filter((r) => r.official != null).length,
      drillAvg: avg(main.filter((r) => r.official == null && r.score != null).map((r) => r.score)),
      purpleAvg: avg(purple.filter((r) => r.score != null).map((r) => r.score)),
      purpleCount: purple.length,
      purpleDone: purple.filter((r) => r.score != null).length,
      trend,
    }
  }
  // courses: the course of a task is the course of its set
  const courses = new Map()
  const setRows = new Map()
  for (const r of rows) {
    const course = r.set ? (r.set.course || '').trim() || 'No course' : 'Not in a set'
    if (!courses.has(course)) courses.set(course, [])
    courses.get(course).push(r)
    if (r.set) {
      if (!setRows.has(r.set.id)) setRows.set(r.set.id, [])
      setRows.get(r.set.id).push(r)
    }
  }
  const groups = [...courses.entries()]
    .map(([course, list]) => ({
      course,
      ...stats(list),
      sets: [...new Set(list.filter((r) => r.set).map((r) => r.set.id))]
        .map((id) => ({ id, title: setById.get(id).title || 'Untitled set', tier: setById.get(id).tier || '', mode: setById.get(id).mode || 'practice', hidden: hidden(setById.get(id)), ...stats(setRows.get(id)) }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    }))
    .sort((a, b) => (a.course === 'Not in a set') - (b.course === 'Not in a set') || (a.course === 'No course') - (b.course === 'No course') || a.course.localeCompare(b.course))
  // the issues of each task's latest grading (what its answer still gets wrong)
  const issues = []
  for (const r of rows) {
    if (!r.last) continue
    for (const i of r.last.issues) issues.push({ id: r.d.id, title: r.d.title, ...i })
  }
  const kinds = {}
  for (const i of issues) {
    kinds[i.type] ||= { type: i.type, label: issueLabel(i.type), major: 0, minor: 0, tasks: new Set() }
    kinds[i.type][i.severity]++
    kinds[i.type].tasks.add(i.id)
  }
  const byType = Object.values(kinds)
    .map((k) => ({ ...k, tasks: [...k.tasks] }))
    .sort((a, b) => 2 * b.major + b.minor - (2 * a.major + a.minor))
  return { overall: stats(rows), groups, issues, byType }
}

// the comments for the one Claude call that groups them by topic: numbered, short, at most 80
export function topicItems(issues) {
  return issues.slice(0, 80).map((i, n) => ({ n: n + 1, id: i.id, task: i.title.slice(0, 80), type: i.type, severity: i.severity, text: i.text }))
}
