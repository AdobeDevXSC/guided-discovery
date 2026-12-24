// A database with the real questions and template, as the environments have them, and private data that no MCP tool may
// return: every private value contains SECRET.
const fs = require('fs')
const path = require('path')
const { plan } = require('../../scripts/seed-questions')
const AEM = require('../../scripts/aem-sites-questions.json')
const FEEDBACK = require('../../scripts/facilitator-feedback-questions.json')
const CJA = require('./self-guided-questions.json')

const SECRET = 'PRIVATE-MARKER'
const TEMPLATE = fs.readFileSync(path.join(__dirname, '../../templates/analytics-modernization-deck.html'), 'utf8')
const saved = (updatedAt, updatedBy = 'grace@example.com') => ({ updatedAt, updatedBy })

const cjaQuestions = (assessment) => Object.values(CJA).flatMap((s, sectionOrder) => s.questions.map(({ id, ...q }, order) => ({
  assessment, questionId: id, section: s.sectionId, sectionTitle: s.eyebrow, sectionOrder, order, ...q, ...saved('2026-02-01T10:00:00.000Z', 'seed-questions')
})))

// The facilitator-only questions, in the sections there are, as seed-questions.js places them.
const feedbackQuestions = (now = '2026-03-01T10:00:00.000Z') => {
  const at = new Map(cjaQuestions('facilitator-led').map((q) => [q.section, q.sectionOrder]))
  return plan(FEEDBACK, now).map((q) => ({ ...q, sectionOrder: at.get(q.section) }))
}

const contentData = (email) => ({
  assessment_questions: [
    ...plan(AEM, '2026-03-01T10:00:00.000Z').reverse(), // the database promises no order
    ...cjaQuestions('self-guided'),
    ...cjaQuestions('facilitator-led')
  ],
  app_settings: [
    { key: 'mcp-access', people: [{ email }, { email: `${SECRET}@example.com` }], revision: 'r1' },
    { key: 'ai', provider: 'bedrock', apiKey: { data: SECRET }, apiKeyHint: SECRET, updatedBy: SECRET },
    { key: 'skill', name: 'Wrap-up', text: 'Shared skill text', files: [{ path: 'resources/tone.md', text: 'Be kind.' }], ...saved('2026-03-05T09:30:00.000Z') },
    { key: 'skill:aem-sites', name: 'AEM wrap-up', text: 'AEM skill text', files: [], ...saved('2026-03-06T09:30:00.000Z') },
    { key: 'template', text: TEMPLATE, ...saved('2026-03-04T09:30:00.000Z') }
  ],
  ai_prompts: [
    { promptId: 'p2', name: 'Older prompt', text: 'Unused prompt text', ...saved('2026-01-02T00:00:00.000Z') },
    { promptId: 'p1', name: 'Main prompt', text: 'Used prompt text', ...saved('2026-01-01T00:00:00.000Z') }
  ],
  ...Object.fromEntries(['assessment_responses', 'cja_assessments', 'cja_users', 'ai_analyses', 'answer_errors'].map((name) => [name, [{ assessment: 'aem-sites', email: SECRET, text: SECRET }]]))
})

module.exports = { SECRET, TEMPLATE, contentData, feedbackQuestions }
