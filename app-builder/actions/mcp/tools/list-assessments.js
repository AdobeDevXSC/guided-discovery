const features = require('../../lib/features')
const settings = require('../../lib/settings')
const { isScored } = require('../../lib/scoring-explain')
const { hostOf } = require('../../../environments')
const { ADMIN_ASSESSMENT_IDS, nameOf, isDraft, loadQuestions, sectionsOf, loadSetting, changed } = require('../content')
const { block, paragraphs, plural } = require('../text')

// the pages of each assessment, as the landing page (scripts/build-pages.js) links to them
const views = (page) => [['Practitioner view', `${page}?view=practitioner`], ['Executive view', `${page}?view=executive`]]
const PAGES = {
  'self-guided': () => [['Page', 'self-guided.html']],
  'facilitator-led': () => views(features.enabled(features.ATTENDEES) ? 'facilitator-attendees.html' : 'facilitator.html'),
  'aem-sites': () => views('aem-facilitator.html')
}

const used = ({ doc, shared }) => (doc ? (shared ? 'the shared one' : 'its own') : 'none')

async function describe (client, assessment) {
  const docs = await loadQuestions(client, assessment)
  const asked = docs.filter((q) => q.retired !== true)
  const skill = await loadSetting(client, settings.SKILL_KEY, assessment)
  const template = await loadSetting(client, settings.TEMPLATE_KEY, assessment)
  const [last] = [
    ...docs.map((doc) => ({ what: 'a question', doc })),
    { what: skill.shared ? 'the shared skill' : 'its skill', doc: skill.doc },
    { what: template.shared ? 'the shared template' : 'its template', doc: template.doc }
  ].filter((x) => changed(x.doc)).sort((a, b) => new Date(b.doc.updatedAt) - new Date(a.doc.updatedAt))
  const retired = docs.length - asked.length
  return [
    nameOf(assessment) + (isDraft(assessment) ? ' [draft: nobody can start it yet]' : ''),
    `- Questions: ${asked.length} in ${plural(sectionsOf(asked).length, 'section')}${retired ? `, plus ${retired} retired` : ''}`,
    `- Skill: ${used(skill)}`,
    `- Template: ${used(template)}`,
    `- Scored: ${isScored(assessment) ? 'yes' : 'no'}`,
    `- Last changed: ${last ? `${changed(last.doc)} (${last.what})` : 'not recorded'}`,
    ...(PAGES[assessment] ? PAGES[assessment]().map(([label, page]) => `- ${label}: ${hostOf(process.env.__OW_NAMESPACE)}/${page}`) : ['- Page: none yet'])
  ].join('\n')
}

module.exports = {
  name: 'list_assessments',
  title: 'List the assessments',
  description: 'Lists every Guided Discovery assessment with its key (which the other tools take), number of questions and sections, whether it uses its own or the shared skill and template, whether it is scored, when its content last changed and by whom, and links to its pages. Changes nothing.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
  async handler ({ client }) {
    const all = []
    for (const id of ADMIN_ASSESSMENT_IDS) all.push(await describe(client, id))
    return paragraphs(
      `There are ${plural(all.length, 'assessment')}. The key of each one is in brackets after its name.`,
      block('assessments', all.join('\n\n')),
      'The question counts leave out the contact form (name, email and so on). The page links open this environment\'s copy of the page, and answers finished there are saved. Customers may use a copy hosted elsewhere.'
    )
  }
}
