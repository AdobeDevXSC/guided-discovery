#!/usr/bin/env node
// Checks whether a workspace is ready for the "shared-questions" feature (environments.json). With it, all audiences of an
// assessment use one stored set of questions (see actions/lib/question-sets.js). This compares what each audience's own set has
// with that shared set. Reads only.
//
//   node scripts/compare-question-sets.js --file <workspace>.json
//
// Problems are what would refuse an answer from a page that is still open, change a score for the same answers, mix up the
// sections, or leave an open draft behind. Different wording is only something to know: the shared wording wins.
// Exits with 1 when there is a problem.
const { fromWorkspaceFile, dbOf, all } = require('./lib/workspace-db')
const { ASSESSMENTS } = require('../actions/lib/question-sets')
const RULES = require('../actions/lib/scoring-rules')

const WORDS = ['title', 'help', 'sectionTitle', 'required']
const LISTS = [['options', 'options'], ['choices', 'answer choices']]
const FIELDS = { itemsFrom: 'takes its items from another question', upgradeFrom: 'is compared with another question', bucket: 'has another bucket' }
const same = (a, b) => JSON.stringify(a || '') === JSON.stringify(b || '')
const sameList = (a, b) => same([...(a || [])].sort(), [...(b || [])].sort())
const ids = (list) => (list || []).map((o) => o.id)

/**
 * { problems, wording }: lines about what `own` has that `shared` lacks or has differently. Both are stored questions; `rules`
 * are the scoring rules of the audience `own` belongs to.
 */
function compareSets (own, shared, rules = {}) {
  const byId = new Map(shared.map((q) => [q.questionId, q]))
  // the place of an option in the list counts for a question that is compared with another, and for that other one
  const compared = new Set([...own, ...shared].filter((q) => q.upgradeFrom).flatMap((q) => [`${q.section}.${q.questionId}`, `${q.section}.${q.upgradeFrom}`]))
  const problems = own.length ? [] : ['there are no questions stored for it, so nothing could be compared, and what an older page asked is not known']
  const wording = []
  for (const q of own) {
    const other = byId.get(q.questionId)
    const problem = (text) => problems.push(`${q.questionId}: ${text}`)
    if (!other) {
      problem(`${q.retired ? 'retired, but still needed for the answers it has: ' : ''}missing from the shared set`)
      continue
    }
    if (Boolean(q.retired) !== Boolean(other.retired)) problem(q.retired ? 'retired, but still asked in the shared set' : 'retired in the shared set')
    if (other.section !== q.section) problem(`in the section ${q.section}, but in ${other.section} in the shared set`)
    if (!same(q.display, other.display)) problem('another answer type in the shared set')
    for (const [field, text] of Object.entries(FIELDS)) if (!same(q[field], other[field])) problem(`${text} in the shared set (${field}: ${other[field] || 'none'}, not ${q[field] || 'none'})`)
    if (!sameList(q.upgradeCapabilities, other.upgradeCapabilities)) problem('other upgradeCapabilities in the shared set, so it counts differently in the score')

    const different = WORDS.filter((f) => !same(q[f], other[f]))
    for (const [list, name] of LISTS) {
      const there = new Map((other[list] || []).map((o) => [o.id, o]))
      const elsewhere = ids(other[list === 'options' ? 'choices' : 'options'])
      const lost = ids(q[list]).filter((id) => !there.has(id))
      const moved = lost.filter((id) => elsewhere.includes(id))
      const missing = lost.filter((id) => !moved.includes(id))
      if (missing.length) problem(`${name} missing from the shared set: ${missing.join(', ')}`)
      if (moved.length) problem(`${name} that are ${list === 'options' ? 'answer choices' : 'options'} in the shared set: ${moved.join(', ')}`)
      const both = (q[list] || []).filter((o) => there.has(o.id))
      const scored = both.filter((o) => !sameList(o.capabilities, there.get(o.id).capabilities)).map((o) => o.id)
      if (scored.length) problem(`${name} with other capabilities in the shared set, so they count differently in the score: ${scored.join(', ')}`)
      const bucket = both.filter((o) => !same(o.bucket, there.get(o.id).bucket)).map((o) => o.id)
      if (bucket.length) problem(`${name} with another bucket in the shared set: ${bucket.join(', ')}`)
      different.push(...both.filter((o) => !same(o.label, there.get(o.id).label)).map((o) => `option ${o.id}`))
    }
    const extra = ids(other.options).filter((id) => !ids(q.options).includes(id))
    const ref = `${q.section}.${q.questionId}`
    if (extra.length && rules.readinessFrom === ref) problem(`${extra.length} more options in the shared set (${(other.options || []).length}, not ${(q.options || []).length}). Readiness is the share of all options that were picked, so the same answers score lower: ${extra.join(', ')}`)
    if (compared.has(ref) && ids(q.options).some((id, i) => ids(other.options).includes(id) && ids(other.options)[i] !== id)) problem('its options are in another order in the shared set, and their order counts in the score')
    if (different.length) wording.push(`${q.questionId}: ${different.join(', ')}`)
  }
  return { problems, wording }
}

/**
 * Lines about sections whose questions have different section numbers. The questions that were added must have the number their
 * section already had (seed-questions.js gives them that), or a later import or reorder moves sections nobody touched.
 */
function sectionProblems (shared) {
  const numbers = new Map()
  for (const q of shared.filter((x) => !x.retired)) numbers.set(q.section, (numbers.get(q.section) || new Set()).add(q.sectionOrder))
  return [...numbers].filter(([, found]) => found.size > 1)
    .map(([section, found]) => `the section ${section} has questions with different section numbers (sectionOrder ${[...found].join(', ')}). Give them all the same one`)
}

/** A line about a draft of these questions that is still open, or nothing. Nobody can publish it after the switch. */
const draftProblems = (records, key) => records
  .filter((r) => r.assessment === key && r.kind === 'questions' && r.status === 'draft')
  .map((r) => `an open draft of these questions, last changed by ${r.editor || 'someone'} at ${r.updatedAt || 'an unknown time'}. It can't be shown or published after the switch: publish or discard it first`)

async function main () {
  const i = process.argv.indexOf('--file')
  if (i < 0 || !process.argv[i + 1]) throw new Error('usage: --file <workspace>.json')
  const ws = fromWorkspaceFile(process.argv[i + 1])
  const client = await (await dbOf(ws)).connect()
  try {
    const docs = await all(client.collection('assessment_questions'))
    const records = await all(client.collection('content_versions'))
    const set = (key) => docs.filter((q) => q.assessment === key)
    for (const { name, questions, audiences } of ASSESSMENTS) {
      for (const { id } of audiences.filter((a) => a.id !== questions)) {
        const { problems, wording } = compareSets(set(id), set(questions), RULES[id])
        problems.push(...sectionProblems(set(questions)), ...draftProblems(records, id))
        console.log(`${ws.label}, ${name}: ${id} has ${set(id).length} questions, the shared set (${questions}) has ${set(questions).length}`)
        console.log(problems.length ? `  Problems:\n${problems.map((p) => `    ${p}`).join('\n')}` : '  No problems: the same answers are accepted and score the same with the shared set.')
        if (wording.length) console.log(`  Worded differently (the shared wording will show):\n${wording.map((w) => `    ${w}`).join('\n')}`)
        if (problems.length) process.exitCode = 1
      }
    }
  } finally {
    await client.close()
  }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1) })
module.exports = { compareSets, sectionProblems, draftProblems, main }
