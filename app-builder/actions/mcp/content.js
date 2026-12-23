// What the tools read from the database, and how they name it. Read only what a tool needs, and never the `ai` document
// of app_settings: it holds the Claude key.
const { ADMIN_ASSESSMENT_IDS, ASSESSMENT_IDS } = require('../assessments/schema')
const TITLES = require('../assessments/titles.json')
const questions = require('../lib/questions')
const settings = require('../lib/settings')
const guide = require('../lib/guide')
const { inline } = require('./text')

const titleOf = (assessment) => TITLES[assessment] || assessment
const nameOf = (assessment) => (TITLES[assessment] ? `${TITLES[assessment]} (${assessment})` : assessment)
const isDraft = (assessment) => !ASSESSMENT_IDS.includes(assessment)

/** The `assessment` argument every tool about one assessment takes. */
const assessmentArgument = {
  type: 'string',
  enum: ADMIN_ASSESSMENT_IDS,
  description: `Which assessment: ${ADMIN_ASSESSMENT_IDS.map((id) => `${id} (${titleOf(id)})`).join(', ')}.`
}
const pageArgument = { type: 'integer', minimum: 1, maximum: 1000, description: 'Page of a long result. Leave out for the first page.' }

/** An assessment's saved questions in page order, retired ones included. */
async function loadQuestions (client, assessment) {
  const docs = await client.collection(questions.COLLECTION).find({ assessment }).limit(1000).toArray()
  return docs.sort((a, b) => (a.sectionOrder - b.sectionOrder) || (a.order - b.order))
}

/** The questions as [{ key, title, questions }], in page order. */
function sectionsOf (docs) {
  const sections = new Map()
  for (const q of docs) {
    if (!sections.has(q.section)) sections.set(q.section, { key: q.section, title: inline(q.sectionTitle) || q.section, questions: [] })
    sections.get(q.section).questions.push(q)
  }
  return [...sections.values()]
}

/** The skill or template an assessment uses: { doc, shared }, doc null when there is none. */
async function loadSetting (client, base, assessment) {
  const doc = await guide.findSetting(client.collection(settings.SETTINGS_COLLECTION), base, assessment)
  return { doc, shared: Boolean(doc && doc.key === base) }
}

const sharedNote = (what) => `This is the shared ${what}. It is used by each of these assessments that doesn't have its own: ${settings.SHARED_SETTING_ASSESSMENTS.join(', ')}.`

// who saved something, when that wasn't a person
const SCRIPTS = ['seed-questions', 'add-question-options', 'copy-settings']

/** "3 March 2026, 14:05 UTC by ada@example.com", or '' when it was never recorded. */
function changed (doc) {
  const at = new Date((doc && doc.updatedAt) || NaN)
  if (isNaN(at)) return ''
  const date = at.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).replace(' at ', ', ')
  const by = inline(doc.updatedBy)
  return `${date} UTC${by ? ` by ${SCRIPTS.includes(by) ? 'a setup script' : by}` : ''}`
}
const changedLine = (doc) => (changed(doc) ? `Last changed: ${changed(doc)}.` : '')

module.exports = {
  ADMIN_ASSESSMENT_IDS, titleOf, nameOf, isDraft, assessmentArgument, pageArgument, loadQuestions, sectionsOf, loadSetting, sharedNote, changed, changedLine
}
