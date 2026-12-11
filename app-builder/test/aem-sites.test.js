// The AEM Sites facilitator-led assessment: its question file, its views, and signal scoring that
// matches the facilitator page's detectSignals() / roughSize().
const assert = require('assert')
const SCORING = require('../actions/lib/scoring-rules')
const { computeSummary } = require('../actions/lib/scoring')
const { labelResult } = require('../actions/lib/result')
const ai = require('../actions/lib/ai')
const { ASSESSMENT_IDS, ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')
const { validateView } = require('../actions/guided-discovery/schema')
const { plan, syncChanges } = require('../scripts/seed-questions')
const bank = require('../scripts/aem-sites-questions.json')

const RULES = SCORING['aem-sites']
const sectionOf = (q) => bank.questions.find((x) => x.questionId === q).section
// answers as { 'q2-1': ['heavily-customized'], ... } -> stored sections
const answer = (picks) => {
  const out = {}
  for (const [q, opts] of Object.entries(picks)) {
    const s = sectionOf(q)
    out[s] = out[s] || { answers: {} }
    out[s].answers[q] = opts
  }
  return out
}
const score = (picks) => computeSummary(RULES, {}, answer(picks))
const ids = (r) => r.matchedCapabilities.map((c) => c.id)

test('aem-sites can be started, with an executive or practitioner view', () => {
  assert.ok(ASSESSMENT_IDS.includes('aem-sites'))
  assert.ok(ADMIN_ASSESSMENT_IDS.includes('aem-sites'))
  assert.strictEqual(RULES.model, 'signals')
  assert.deepStrictEqual(validateView('aem-sites', 'executive'), { view: 'executive' })
  assert.ok(validateView('aem-sites', undefined).error)
})

test('the AEM Sites question file is valid, optional and keeps page order', () => {
  const docs = plan(bank, '2026-01-01T00:00:00.000Z')
  assert.strictEqual(docs.length, 118)
  assert.ok(docs.every((d) => d.required === false))
  assert.deepStrictEqual([...new Set(docs.map((d) => d.section))], RULES.sections)
  assert.deepStrictEqual(docs[0], {
    ...docs[0], assessment: 'aem-sites', questionId: 'q0-1', sectionOrder: 0, order: 0, display: 'text', sourceId: 'Q-0.1'
  })
  const key = (k) => docs.find((d) => d.questionId === k)
  assert.strictEqual(key('q0-9-name').order, key('q0-9').order + 1)
  assert.strictEqual(key('q8-1-name').order, key('q8-1').order + 1)
  assert.strictEqual(key('q1-version').order, 0)
  assert.deepStrictEqual(key('q1-version').options.map((o) => o.id),
    ['neutral', 'approved-but-stuck', 'cost-under-pressure', 'not-sold-yet', 'underused'])
  RULES.sections.forEach((s, n) => {
    const inSection = docs.filter((d) => d.section === s)
    const flags = inSection[inSection.length - 1]
    assert.strictEqual(flags.questionId, `flags-${n}`)
    const flaggable = inSection.filter((d) => !/^flags-|-name$|^q1-version$/.test(d.questionId)).map((d) => d.questionId)
    assert.deepStrictEqual(flags.options.map((o) => o.id), flaggable)
  })
  assert.ok(key('flags-1').options.some((o) => o.id === 'q1-v1'))
})

test('every signal answer is an option of the question file', () => {
  for (const s of RULES.capabilities) {
    for (const ref of s.any) {
      const q = bank.questions.find((x) => x.questionId === ref.question)
      assert.strictEqual(q.section, ref.section, `${s.id} ${ref.question}`)
      assert.ok(q.options.some((o) => o.key === ref.option), `${s.id} ${ref.question} ${ref.option}`)
    }
  }
})

test('the seed --sync only touches required, order and sectionOrder', () => {
  const docs = plan(bank, 'now')
  const saved = [{ ...docs[1], required: true, order: 7, title: 'edited in viewer' }, { questionId: 'not-in-file', required: true }]
  assert.deepStrictEqual(syncChanges(docs, saved), [{ questionId: docs[1].questionId, set: { required: false, order: 1 } }])
})

test('signals: none matched is the page default (small, no signals)', () => {
  const r = score({ 'q2-1': ['heavily-customized'] })
  assert.deepStrictEqual(ids(r), [])
  assert.strictEqual(r.engagement, 'small')
  assert.strictEqual(r.headline, 'no-signals')
})

test('signals: g1 makes it Large and blocks g2', () => {
  const r = score({
    'q2-1': ['heavily-customized'],
    'q2-2': ['a-large-amount'],
    'q2-9': ['no'],
    'q3-2': ['cleanly-separated'],
    'q3-9': ['current-cloud-archetype'],
    'q3-12': ['well-understood-and-documented']
  })
  assert.deepStrictEqual(ids(r), ['g1'])
  assert.strictEqual(r.engagement, 'large')
  assert.strictEqual(r.headline, 'custom-services')
  assert.deepStrictEqual(r.matchedCapabilities[0].reasons, [
    { section: 'current-platform', question: 'q2-1', option: 'heavily-customized' },
    { section: 'current-platform', question: 'q2-2', option: 'a-large-amount' }
  ])
  assert.deepStrictEqual(r.motions, ['g1'])
})

test('signals: g2 alone is Medium', () => {
  const r = score({ 'q2-9': ['no'], 'q3-2': ['cleanly-separated'], 'q3-9': ['current-cloud-archetype'] })
  assert.deepStrictEqual(ids(r), ['g2'])
  assert.strictEqual(r.engagement, 'medium')
})

test('signals: g5 needs all of its answers; medium to large is medium without an add-to-size', () => {
  assert.deepStrictEqual(ids(score({ 'q6-6': ['yes'] })), [])
  const r = score({ 'q6-6': ['yes'], 'q8-2': ['fewer-than-5-people'] })
  assert.deepStrictEqual(ids(r), ['g5'])
  assert.strictEqual(r.engagement, 'medium')
})

test('signals: an add-to-size signal turns medium to large into large; add-ons and checks are listed apart', () => {
  const r = score({
    'q6-6': ['yes'], 'q8-2': ['fewer-than-5-people'], // g5 medium to large
    'q5-8': ['yes'], // g4 add to size
    'q8-4': ['limited'], 'q8-5': ['mostly-manual'], // g9 add-on
    'q7-7': ['yes'] // g6 to be determined
  })
  assert.deepStrictEqual(ids(r), ['g4', 'g5', 'g6', 'g9'])
  assert.strictEqual(r.engagement, 'large')
  assert.deepStrictEqual(r.motions, ['g5'])
  assert.deepStrictEqual(r.adjustments, ['g4', 'g9'])
  assert.deepStrictEqual(r.checks, ['g6'])
})

test('signals: only adjustments matched is still small, as on the page', () => {
  const r = score({ 'q8-4': ['limited'], 'q8-6': ['no'] })
  assert.deepStrictEqual(ids(r), ['g9'])
  assert.strictEqual(r.engagement, 'small')
  assert.strictEqual(r.headline, 'scoped-assessment')
})

test('a signal result is labelled for the viewer and the AI input', () => {
  const r = score({ 'q6-6': ['yes'], 'q8-2': ['fewer-than-5-people'], 'q5-8': ['yes'] })
  const out = labelResult('aem-sites', r, null)
  assert.strictEqual(out.engagementDetail.label, 'Large')
  assert.strictEqual(out.headlineLabel, RULES.headlines.find((h) => h.id === 'custom-services').label)
  assert.strictEqual(out.matchedCapabilities[1].motion, 'Cloud migration with an Edge Delivery Services workstream')
  assert.deepStrictEqual(out.motionLabels, ['Cloud migration with an Edge Delivery Services workstream'])
  assert.strictEqual(out.adjustmentLabels.length, 1)
  const text = ai.buildInput({ assessment: 'aem-sites', response: { status: 'completed', view: 'executive', sections: {}, result: r }, sections: new Map() })
  assert.match(text, /^Likely Adobe Consulting Services category: Custom Services/m)
  assert.match(text, /^Recommended engagement: Large \(Full migration and modernization\)$/m)
  assert.match(text, /^Matched signals \(2\):/m)
  assert.match(text, /^Adjustments:\n- EDS carries migration/m)
})
