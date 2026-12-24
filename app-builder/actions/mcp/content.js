// What the tools read from the database, and how they name it. Read only what a tool needs, and never the `ai` document
// of app_settings: it holds the Claude key.
const { ADMIN_ASSESSMENT_IDS, ASSESSMENT_IDS } = require('../assessments/schema')
const { currentQuestions, shownQuestions } = require('../lib/versions-current')
const { inPageOrder } = require('../lib/versions-diff')
const { createStore } = require('../lib/versions')
const settings = require('../lib/settings')
const guide = require('../lib/guide')
const catalog = require('../lib/assessment-catalog')
const { ASSESSMENTS, enabled, assessmentOf, questionSetOf, audiencesOf } = require('../lib/question-sets')
const { sectionTitlesOf } = require('../lib/question-csv')
const { inline } = require('./text')

// Two ways of speaking, by the "shared-questions" feature. With it, an assessment is a product (CJA) with one set of questions
// and up to two audiences, and audiences.js translates what the tools are asked into the stored keys. Without it, each stored
// key is an assessment of its own. Handlers get stored keys in both cases, and take every name from here.
// Assessments people added have one skill and one template for both audiences, so their name never mentions an audience.
const entryOf = (key) => catalog.all().flatMap((a) => a.audiences).find((a) => a.id === key)
const inCatalog = (key) => (entryOf(key) || { title: key }).title
/** "CJA self-guided assessment"; with the feature "CJA assessment (self-guided audience)", or "AEM Sites assessment" when it has one audience. */
function titleOf (key) {
  const entry = enabled() && assessmentOf(key)
  if (!entry) return inCatalog(key)
  if (entry.added) return entry.called
  return `${entry.name} assessment${entry.audiences.length > 1 && entryOf(key) ? ` (${typeOf(key)} audience)` : ''}`
}
/** The same with what to call it in a tool call: "CJA self-guided assessment (self-guided)". */
const nameOf = (key) => (entryOf(key) && !enabled() ? `${titleOf(key)} (${key})` : titleOf(key))
/** What the questions stored under this key belong to: "CJA assessment". */
const bankName = (key) => {
  const entry = enabled() && assessmentOf(key)
  return entry ? entry.called || `${entry.name} assessment` : nameOf(key)
}
const bankTitle = (key) => (enabled() ? bankName(key) : titleOf(key))
/** The keys questions are stored under, each once. */
const questionSets = () => [...new Set(ADMIN_ASSESSMENT_IDS.map((id) => questionSetOf(id))), ...catalog.added().map((a) => a.questions)]
const typeOf = (key) => (entryOf(key) || {}).type
/** "self-guided and facilitator-led", or '' when only one audience uses this set of questions. */
const bothAudiences = (set) => (audiencesOf(set).length > 1 ? audiencesOf(set).map(typeOf).join(' and ') : '')

/** The arguments that name this content in a tool call: "assessment: cja, audience: self-guided". */
function argumentsFor (kind, key) {
  const entry = enabled() && assessmentOf(key)
  if (!entry) return `assessment: ${key}`
  return `assessment: ${entry.id}${kind !== 'questions' && !entry.added && entry.audiences.length > 1 ? `, audience: ${typeOf(key)}` : ''}`
}
/** The keys an `assessment` argument stands for: every audience's for "cja" (only with the feature), otherwise the key itself. */
function keysOf (assessment) {
  const entry = enabled() && catalog.all().find((a) => a.id === assessment)
  return entry ? entry.audiences.map((a) => a.id) : [assessment]
}
/** What a skill or template that isn't shared belongs to. */
const thisOne = (key) => (enabled() && !catalog.addedOf(key) && (assessmentOf(key) || { audiences: [] }).audiences.length > 1 ? 'this audience' : 'this assessment')
const onlyHere = (key) => `${thisOne(key)} only`
const isDraft = (assessment) => {
  const entry = catalog.addedOf(assessment)
  return entry ? !entry.published : !ASSESSMENT_IDS.includes(assessment)
}
/** Whether this is an assessment people added that isn't live yet: it goes live as a whole, with publish_assessment. */
const isUnpublished = (assessment) => Boolean(catalog.addedOf(assessment)) && isDraft(assessment)

/** The `assessment` argument every tool about one assessment takes. */
const assessmentArgument = {
  type: 'string',
  enum: ADMIN_ASSESSMENT_IDS,
  description: `Which assessment: ${ADMIN_ASSESSMENT_IDS.map((id) => `${id} (${inCatalog(id)})`).join(', ')}. An assessment is a product plus a type. If the person says only "CJA", ask which one they mean, or both. "AEM" means aem-sites.`
}
const pageArgument = { type: 'integer', minimum: 1, maximum: 1000, description: 'Page of a long result. Leave out for the first page.' }

/**
 * An assessment's saved questions in page order, retired ones included. loadQuestions is for a tool that saves what it reads,
 * and fails when they can't be read exactly. showQuestions is for showing them.
 */
const loadQuestions = currentQuestions
const showQuestions = shownQuestions
/**
 * The questions for a spreadsheet, as { docs, draft, unpublished }: of an assessment that isn't live yet, those in its draft.
 * It has none when publishing it stopped halfway; the questions are saved then, but still not live.
 */
async function sheetQuestions (client, set) {
  const unpublished = isUnpublished(set)
  const { draft } = unpublished ? await createStore(client).getState(set, 'questions') : {}
  return draft ? { docs: inPageOrder(draft.content.questions), draft: true, unpublished } : { docs: await showQuestions(client, set), draft: false, unpublished }
}

/** The questions as [{ key, title, questions }], in page order, with the titles that visitors see. */
function sectionsOf (docs) {
  const titles = sectionTitlesOf(docs)
  const sections = new Map()
  for (const q of docs) {
    if (!sections.has(q.section)) sections.set(q.section, { key: q.section, title: inline(titles.get(q.section)) || q.section, questions: [] })
    sections.get(q.section).questions.push(q)
  }
  return [...sections.values()]
}

/** The skill or template an assessment uses: { doc, shared }, doc null when there is none. */
async function loadSetting (client, base, assessment) {
  const doc = await guide.findSetting(client.collection(settings.SETTINGS_COLLECTION), base, assessment)
  return { doc, shared: Boolean(doc && doc.key === base) }
}

/** What a skill or template belongs to: 'shared' for the shared one, 'fallback' when the shared one is used without it. */
async function ownerOf (store, kind, assessment) {
  if (kind !== 'skill' && kind !== 'template') return undefined
  if (!assessment) return 'shared'
  return settings.SHARED_SETTING_ASSESSMENTS.includes(assessment) && !(await store.getState('', kind)).live.none ? 'fallback' : undefined
}

const sharedNote = (what) => `This is the shared ${what}. It is used by each of these ${enabled() ? 'audiences' : 'assessments'} that doesn't have its own: ${settings.SHARED_SETTING_ASSESSMENTS.map(nameOf).join(', ')}.`

const SETUP = 'an automatic script'

/** Who saved something: their email, SETUP for a script or a technical account, or '' when it wasn't recorded. */
function editorOf (name) {
  const by = inline(name)
  return by && (!by.includes('@') || /@techacct\.adobe\.com$/i.test(by)) ? SETUP : by
}

/** "3 March 2026, 14:05 UTC by ada@example.com", or '' when it was never recorded. */
function changed (doc) {
  const at = new Date((doc && doc.updatedAt) || NaN)
  if (isNaN(at)) return ''
  const date = at.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).replace(' at ', ', ')
  const by = editorOf(doc.updatedBy)
  return `${date} UTC${by ? ` by ${by}` : ''}`
}
const changedLine = (doc) => (changed(doc) ? `Last changed: ${changed(doc)}.` : '')

module.exports = {
  ADMIN_ASSESSMENT_IDS, ASSESSMENTS, enabled, assessmentOf, questionSetOf, audiencesOf, entryOf, typeOf, titleOf, nameOf, bankName, bankTitle, questionSets, bothAudiences,
  argumentsFor, keysOf, thisOne, onlyHere, isDraft, isUnpublished, SETUP, editorOf, ownerOf,
  assessmentArgument, pageArgument, loadQuestions, showQuestions, sheetQuestions, sectionsOf, loadSetting, sharedNote, changed, changedLine
}
