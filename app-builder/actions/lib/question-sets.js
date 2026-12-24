// Which stored questions an assessment uses. An assessment (CJA, AEM Sites) has one set of questions and up to two audiences,
// self-guided and facilitator-led; assessments/catalog.json lists them. Everything else is stored per audience under the
// audience's key: responses, skill, template and pages. In orgs with the "shared-questions" feature all audiences of an
// assessment use the set the catalog names, so whatever reads or writes questions asks questionSetOf(key) for the key they
// are stored under. Without the feature each key has its own questions, as before.
//
// Assessments people added themselves are in the database (lib/assessment-catalog.js) and are found here in the same way.
//
// The catalog is all the question code needs for an assessment in code or a second audience. The rest of the app also names each
// audience's key in: assessments/schema.js, VIEWS in guided-discovery/schema.js, scoring-config.json and SAME_AS in
// scoring-rules.js, ASSESSMENT_LABELS in ai.js, SHARED_SETTING_ASSESSMENTS in settings.js, assessment-pages.js, FORM_NAMES in
// mcp/page-preview.js, mcp/instructions.js, and in the viewer ASSESSMENTS in datasets.js (a missing entry breaks its
// tabs) and WRAPUP_SCOPES and SHARED_FALLBACK in SettingsPage.js.
const { assessments: ASSESSMENTS } = require('../assessments/catalog.json')
const features = require('./features')
const catalog = require('./assessment-catalog')

// namespace: for scripts, which don't run in one
const enabled = (namespace) => features.enabled(features.SHARED_QUESTIONS, namespace)

/** The catalog entry an audience's key (or the assessment's own id, such as "cja") belongs to, or undefined. */
const assessmentOf = (key) => catalog.find(key)

/** The key the questions of this audience are stored under. */
const questionSetOf = (key, namespace) => (enabled(namespace) && (assessmentOf(key) || {}).questions) || catalog.contentKeyOf(key)

/** The keys of the audiences that use this set of questions. */
function audiencesOf (set) {
  const entry = enabled() && ASSESSMENTS.find((a) => a.questions === set)
  const added = catalog.partsOf(set)
  if (added) return catalog.TYPES.map((type) => `${added.id}-${type}`)
  return entry ? entry.audiences.map((x) => x.id) : [set]
}

module.exports = { ASSESSMENTS, enabled, assessmentOf, questionSetOf, audiencesOf }
