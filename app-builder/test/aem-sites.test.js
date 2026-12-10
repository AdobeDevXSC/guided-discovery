// AEM Sites is a draft assessment: its question bank is editable, but nobody can start it yet.
const assert = require('assert')
const SCORING = require('../actions/lib/scoring-rules')
const { ASSESSMENT_IDS, ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')
const { plan } = require('../scripts/seed-questions')
const bank = require('../scripts/aem-sites-questions.json')

test('aem-sites is editable by admins but cannot be started', () => {
  assert.ok(ADMIN_ASSESSMENT_IDS.includes('aem-sites'))
  assert.ok(!ASSESSMENT_IDS.includes('aem-sites'))
  assert.strictEqual(SCORING['aem-sites'], undefined)
})

test('the AEM Sites question file is valid and keeps page order', () => {
  const docs = plan(bank, '2026-01-01T00:00:00.000Z')
  assert.strictEqual(docs.length, 105)
  assert.strictEqual(new Set(docs.map((d) => d.section)).size, 10)
  assert.deepStrictEqual(docs[0], {
    ...docs[0], assessment: 'aem-sites', questionId: 'q0-1', sectionOrder: 0, order: 0, display: 'text', sourceId: 'Q-0.1'
  })
  const last = docs[docs.length - 1]
  assert.strictEqual(last.questionId, 'q9-9')
  assert.strictEqual(last.sectionOrder, 9)
})

test('the seed refuses an invalid question', () => {
  const broken = { assessment: 'aem-sites', questions: [{ questionId: 'Bad Key', section: 's', title: 't', type: 'single', options: [] }] }
  assert.throws(() => plan(broken, 'now'), /invalid questions/)
})
