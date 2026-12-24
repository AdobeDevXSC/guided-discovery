// How the tools are asked for content in orgs with the "shared-questions" feature: an assessment is a product (cja, aem) with
// one set of questions, and up to two audiences (self-guided, facilitator-led) with their own page, skill, template and scoring.
// adapt() gives a tool those arguments and turns them into the stored key its handler works with. Tools about questions never
// ask for an audience; the others ask only when the assessment has more than one and it makes a difference.
// The keys from before (self-guided, facilitator-led, aem-sites) are still accepted as `assessment`: each also says the audience.
const { SHARED_SETTING_ASSESSMENTS } = require('../lib/settings')
const { isScored, sameRules } = require('../lib/scoring-explain')
const { ADMIN_ASSESSMENT_IDS, ASSESSMENTS, assessmentOf, entryOf, questionSetOf } = require('./content')
const { SHARED } = require('./drafts')
const { errorResult } = require('./messages')

const TYPES = ['self-guided', 'facilitator-led']
const KEYS = [...new Set([...ASSESSMENTS.map((a) => a.id), ...ADMIN_ASSESSMENT_IDS])]
const NAMES = ASSESSMENTS.map((a) => `${a.id} (${a.fullName})`).join(' or ')
const OLD = `The older names ${ADMIN_ASSESSMENT_IDS.join(', ')} still work.`

const assessmentArgument = { type: 'string', enum: KEYS, description: `Which assessment: ${NAMES}. ${OLD}` }
const questionsArgument = { ...assessmentArgument, description: `Which assessment: ${NAMES}. All its audiences get the same questions, so don't ask which audience is meant. ${OLD}` }
const audienceArgument = {
  type: 'string',
  enum: TYPES,
  description: 'Which audience of the assessment. Needed only when the assessment has both: if the person hasn\'t said which, ask them, and call this once for each when they mean both.'
}

class Unclear extends Error {}

/** The audience that was asked for, as its entry in the catalog, or undefined when that isn't clear. */
function audienceOf ({ assessment, audience }) {
  const { name, audiences } = assessmentOf(assessment)
  const byKey = !ASSESSMENTS.some((a) => a.id === assessment) && entryOf(assessment)
  if (byKey && audience && byKey.type !== audience) {
    throw new Unclear(`"${assessment}" is the ${byKey.type} audience of ${name}, but the audience given is ${audience}. Use assessment: ${assessmentOf(assessment).id} with the audience the person means. Nothing was done.`)
  }
  if (byKey) return byKey
  if (!audience) return audiences.length === 1 ? audiences[0] : undefined
  const found = audiences.find((a) => a.type === audience)
  if (!found) throw new Unclear(`${name} has no ${audience} audience yet, only ${audiences.map((a) => a.type).join(' and ')}. Nothing was done.`)
  return found
}

function oneAudience (args) {
  const found = audienceOf(args)
  if (found) return found.id
  const { id, name, audiences } = assessmentOf(args.assessment)
  throw new Unclear(`${name} has ${audiences.length} audiences: ${audiences.map((a) => a.type).join(' and ')}. Ask the person which one they mean, or both, and call this again with assessment: ${id} and the audience. Nothing was done.`)
}

const shared = (args) => args.applies_to === SHARED
// for what every audience has in common: whichever can use the shared skill and template
const anyAudience = (args) => {
  const { audiences } = assessmentOf(args.assessment)
  return (audienceOf(args) || audiences.find((a) => SHARED_SETTING_ASSESSMENTS.includes(a.id)) || audiences[0]).id
}
const scoredAlike = ({ assessment }) => {
  const [first, ...others] = assessmentOf(assessment).audiences.map((a) => a.id)
  return others.every((id) => sameRules(first).includes(id) || (!isScored(first) && !isScored(id)))
}

const ofQuestions = (args) => questionSetOf(args.assessment)
const ofSetting = (args) => (shared(args) ? anyAudience(args) : oneAudience(args))
const ofHistory = (args) => (args.what === 'questions' ? ofQuestions(args) : args.what === 'prompt' ? anyAudience(args) : ofSetting(args))
// one audience, or the assessment itself for all of them: these handlers take both (keysOf in content.js)
const ofAny = (args) => (audienceOf(args) || assessmentOf(args.assessment)).id

// What each tool's `assessment` stands for. A tool that isn't here is about questions, or takes no assessment.
const BY_AUDIENCE = {
  show_skill: oneAudience,
  show_template: oneAudience,
  update_skill: ofSetting,
  update_template: ofSetting,
  show_template_preview: oneAudience,
  start_test_guide: oneAudience,
  explain_scoring: (args) => (scoredAlike(args) ? anyAudience(args) : oneAudience(args)),
  show_history: ofHistory,
  show_version: ofHistory,
  show_draft: ofAny,
  show_page_preview: ofAny
}
const AUDIENCE_NOTES = {
  explain_scoring: 'Only needed when the audiences of the assessment are scored differently.',
  show_history: 'For a skill or template that isn\'t shared, when the assessment has both audiences. Never needed for questions.',
  show_version: 'For a skill or template that isn\'t shared, when the assessment has both audiences. Never needed for questions.',
  show_draft: 'To see only what is of one audience. Leave it out for the whole assessment.',
  show_page_preview: 'To see only the page of one audience. Leave it out for the pages of all audiences: they show the same questions.'
}

const DESCRIPTIONS = {
  list_assessments: 'Lists every Guided Discovery assessment (CJA, AEM Sites) with its key, its number of questions and sections, and its audiences (self-guided, facilitator-led). For each audience it says whether it uses its own or the shared skill and template and whether it is scored, and links to its pages. Also says when the content last changed and by whom. Changes nothing.'
}
// the tools' own words for one stored key
const reworded = (text) => text
  .replace(/for this assessment only/g, 'for this audience only')
  .replace(/only for this assessment/g, 'only for this audience')
  .replace(/used by every assessment without its own/g, 'used by every audience without its own')
  .replace(/Some assessments share/g, 'Some audiences share')
  .replace(/shared with other assessments/g, 'shared with other audiences')
  .replace(/the assessment's own or/g, 'the audience\'s own or')
  .replace(/the one the assessment uses/g, 'the one the audience uses')

function schemaOf (tool, byAudience) {
  const { assessment, from, applies_to: appliesTo, ...others } = tool.inputSchema.properties
  return {
    ...tool.inputSchema,
    properties: {
      assessment: byAudience ? assessmentArgument : questionsArgument,
      ...(byAudience && { audience: { ...audienceArgument, description: AUDIENCE_NOTES[tool.name] || audienceArgument.description } }),
      ...(from && { from: { ...questionsArgument, description: `Assessment to copy from: ${NAMES}.` } }),
      ...(appliesTo && { applies_to: { ...appliesTo, description: reworded(appliesTo.description) } }),
      ...others
    }
  }
}

/** The same tool, asked by assessment and audience. */
function adapt (tool) {
  const description = DESCRIPTIONS[tool.name] || reworded(tool.description)
  if (!tool.inputSchema.properties.assessment) return { ...tool, description }
  const byAudience = BY_AUDIENCE[tool.name]
  return {
    ...tool,
    description,
    inputSchema: schemaOf(tool, byAudience),
    handler (context) {
      const { audience, ...args } = context.args
      try {
        if (args.assessment) args.assessment = (byAudience || ofQuestions)(context.args)
        if (args.from) args.from = questionSetOf(args.from)
      } catch (error) {
        if (error instanceof Unclear) return errorResult(error.message)
        throw error
      }
      return tool.handler({ ...context, args })
    }
  }
}

module.exports = { adapt }
