// A made-up assessment response for test guides, worked out from the questions alone: the same questions always give the
// same answers. Nothing in it comes from a real person, and nothing here reads the database.
const SCORING = require('./scoring-rules')
const { computeSummary } = require('./scoring')
const { asQuestion } = require('./questions')
const { VIEWS } = require('../guided-discovery/schema')

// The attendees have no emails: a guide never uses them.
const PROFILE = Object.freeze({
  firstName: 'Sam',
  lastName: 'Sample',
  email: 'sam.sample@example.com',
  jobTitle: 'Director of Analytics',
  department: 'Marketing',
  organization: 'Example Company (made up for a test)',
  country: 'United States',
  primaryProduct: 'Adobe Analytics',
  industry: 'Retail'
})
const ATTENDEES = [
  { firstName: 'Alex', lastName: 'Example', role: 'Project sponsor' },
  { firstName: 'Robin', lastName: 'Invented', role: 'Data engineer' }
]
const OWNERS = ['Sam Sample', 'Alex Example', 'Robin Invented']

const MAX_PICKS = 100 // values one answer can have
const UNSURE = /^(not?|none|neither|nothing|unsure|unknown|dont|don-t)(-|$)/
const single = (q) => /-single$/.test(q.display || '') || q.display === 'slider'
const ids = (list) => (list || []).map((o) => o.id)

/** The answers that make the first few signals of a signal-scored assessment apply, as "section.question.option". */
function signalAnswers (rules) {
  const signals = rules && rules.model === 'signals' ? rules.capabilities : []
  return new Set(signals.filter((s) => !s.notIf).slice(0, 3)
    .flatMap((s) => (s.all ? s.any : s.any.slice(0, s.min)))
    .map((a) => `${a.section}.${a.question}.${a.option}`))
}

/** Answers for one section: { questionId: [values] }, as the assessment pages send them. */
function answerSection (section, questions, wanted, allIds) {
  const picked = new Map()
  const optionsPicked = (id) => (picked.has(id) ? picked.get(id) : pick(questions.find((q) => q.id === id)))

  // option ids for the questions that are answered with options
  function pick (q) {
    if (!q) return []
    picked.set(q.id, []) // questions that refer to each other end here
    const all = ids(q.options)
    const sure = all.filter((id) => !UNSURE.test(id))
    const from = sure.length ? sure : all
    const useful = all.filter((id) => wanted.has(`${section}.${q.id}.${id}`))
    let result
    if (single(q)) {
      // a goal is further along than where they are now
      const start = q.upgradeFrom ? Math.max(...optionsPicked(q.upgradeFrom).map((id) => all.indexOf(id)), -1) : -1
      const further = start >= 0 ? from.filter((id) => all.indexOf(id) > start) : []
      result = [useful[0] || further[further.length - 1] || from[Math.floor((from.length - 1) / 2)]].filter(Boolean)
    } else {
      result = [...new Set([...useful, ...from.slice(0, Math.ceil(from.length / 2))])].slice(0, MAX_PICKS)
    }
    picked.set(q.id, result)
    return result
  }

  const oneEach = (items, choices) => (choices.length ? items.slice(0, MAX_PICKS).map((id, i) => `${id}:${choices[i % choices.length]}`) : [])
  const answer = (q) => {
    if (q.display === 'text') return [`Made-up answer for a test: ${q.title || q.id}`.slice(0, 500)]
    if (q.display === 'sort') return oneEach(ids(q.options), ids(q.choices))
    if (q.display === 'per-item') return oneEach(optionsPicked(q.itemsFrom), ids(q.choices))
    if (q.display === 'owner-cards') {
      const cards = ids(q.options).slice(0, MAX_PICKS)
      return cards.map((id, i) => (i && i === cards.length - 1 ? `${id}:follow-up` : `${id}=${OWNERS[i % OWNERS.length]}`))
    }
    // a list of other questions is for the facilitator's own notes
    if ((q.options || []).length && q.options.every((o) => allIds.has(o.id))) return []
    return optionsPicked(q.id)
  }

  const answers = {}
  const add = (q) => { const values = answer(q); if (values.length) answers[q.id] = values }
  const always = questions.filter((q) => !q.condition)
  always.forEach(add)
  // a question with a condition is only asked after the option it names was picked
  const labels = new Set(always.flatMap((q) => (q.options || []).filter((o) => (answers[q.id] || []).includes(o.id)).map((o) => o.label)))
  questions.filter((q) => q.condition && labels.has(q.condition)).forEach(add)
  return answers
}

/** Question documents as the scoring and the guide use them: a Map of section id to { data }. Retired ones are left out. */
function sectionsFrom (docs) {
  const sections = new Map()
  const inOrder = docs.filter((d) => d.retired !== true).sort((a, b) => (a.sectionOrder - b.sectionOrder) || (a.order - b.order))
  for (const d of inOrder) {
    if (!sections.has(d.section)) sections.set(d.section, { data: { sectionId: d.section, eyebrow: d.sectionTitle, questions: [] } })
    sections.get(d.section).data.questions.push(asQuestion(d))
  }
  return sections
}

/** A completed, scored, made-up response to these question documents: { profile, response, sections }. */
function sampleResponse (assessment, docs, completedAt) {
  const rules = SCORING[assessment]
  const sections = sectionsFrom(docs)
  const wanted = signalAnswers(rules)
  const allIds = new Set(docs.map((d) => d.questionId))
  const answers = Object.fromEntries([...sections].map(([id, { data }]) => [id, { answers: answerSection(id, data.questions, wanted, allIds) }]))
  const scored = rules && Object.fromEntries(rules.sections.map((id) => [id, sections.has(id) ? sections.get(id).data : {}]))
  const withFacilitator = Boolean(VIEWS[assessment])
  return {
    profile: { ...PROFILE },
    sections,
    response: {
      assessment,
      ...(withFacilitator ? { view: VIEWS[assessment][0], attendees: ATTENDEES.map((a) => ({ ...a })) } : {}),
      status: 'completed',
      completedAt,
      sections: answers,
      result: rules ? computeSummary(rules, scored, answers) : null
    }
  }
}

module.exports = { PROFILE, sampleResponse }
