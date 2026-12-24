const { createStore } = require('../../lib/versions')
const settings = require('../../lib/settings')
const catalog = require('../../lib/assessment-catalog')
const ready = require('../../lib/assessment-ready')
const { isScored } = require('../../lib/scoring-explain')
const { ADMIN_ASSESSMENT_IDS, ASSESSMENTS, enabled, entryOf, typeOf, nameOf, isDraft, showQuestions, sectionsOf, loadSetting, changed } = require('../content')
const { pageLinks } = require('../rebuild')
const { block, paragraphs, plural } = require('../text')

const used = ({ doc, shared }) => (doc ? (shared ? 'the shared one' : 'its own') : 'none')
const draftNote = (assessment) => (isDraft(assessment) ? ' [draft: nobody can start it yet]' : '')

function countLine (docs) {
  const asked = docs.filter((q) => q.retired !== true)
  const retired = docs.length - asked.length
  return `- Questions: ${asked.length} in ${plural(sectionsOf(asked).length, 'section')}${retired ? `, plus ${retired} retired` : ''}`
}

const asChanges = (docs) => docs.map((doc) => ({ what: 'a question', doc }))
function lastLine (changes) {
  const [last] = changes.filter((x) => changed(x.doc)).sort((a, b) => new Date(b.doc.updatedAt) - new Date(a.doc.updatedAt))
  return `- Last changed: ${last ? `${changed(last.doc)} (${last.what})` : 'not recorded'}`
}

/** What is kept per audience, and its pages: { lines, changes, links }. */
async function ownContent (client, assessment) {
  const links = pageLinks(assessment)
  const skill = await loadSetting(client, settings.SKILL_KEY, assessment)
  const template = await loadSetting(client, settings.TEMPLATE_KEY, assessment)
  return {
    lines: [`- Skill: ${used(skill)}`, `- Template: ${used(template)}`, `- Scored: ${isScored(assessment) ? 'yes' : 'no'}`],
    changes: [
      { what: skill.shared ? 'the shared skill' : 'its skill', doc: skill.doc },
      { what: template.shared ? 'the shared template' : 'its template', doc: template.doc }
    ],
    links: links.length ? links.map(([label, url]) => `- ${label}: ${url}`) : ['- Page: none yet']
  }
}

async function describe (client, assessment) {
  const docs = await showQuestions(client, assessment)
  const own = await ownContent(client, assessment)
  return [
    nameOf(assessment) + draftNote(assessment),
    `- Type: ${entryOf(assessment).type}`,
    countLine(docs),
    ...own.lines,
    lastLine([...asChanges(docs), ...own.changes]),
    ...own.links
  ].join('\n')
}

const TYPES = [...new Set(ASSESSMENTS.flatMap((a) => a.audiences.map((x) => x.type)))]
const missingTypes = (entry) => TYPES.filter((type) => !entry.audiences.some((x) => x.type === type))

// "AEM Sites: 1 assessment (…). AEM Sites has no self-guided assessment in this app yet."
function heading (product) {
  const missing = missingTypes(product).map((type) => ` ${product.name} has no ${type} assessment in this app yet.`).join('')
  return `${product.name}: ${plural(product.audiences.length, 'assessment')} (${product.fullName}).${missing}`
}

// One assessment with its one question list, and below it what each audience has of its own.
async function describeWhole (client, entry) {
  const docs = await showQuestions(client, entry.questions)
  const parts = []
  for (const { id } of entry.audiences) parts.push({ id, ...await ownContent(client, id) })
  const missing = missingTypes(entry).map((type) => ` It has no ${type} audience in this app yet.`).join('')
  const both = entry.audiences.length > 1
  return [
    [
      `${entry.name} assessment (${entry.fullName}), key: ${entry.id}`,
      `${countLine(docs)}${both ? ', the same for both audiences' : ''}`,
      `- Audiences: ${entry.audiences.map((x) => x.type).join(' and ')}.${missing}`,
      lastLine([...asChanges(docs), ...parts.flatMap((p) => p.changes.map((c) => ({ ...c, what: both && !c.what.startsWith('the shared') ? `${c.what}, ${typeOf(p.id)}` : c.what })))])
    ].join('\n'),
    ...parts.map((p) => [`For the ${typeOf(p.id)} audience:${draftNote(p.id)}`, ...p.lines, ...p.links].join('\n'))
  ].join('\n')
}

// The changes in the drafts of an assessment that isn't live yet.
async function draftChanges (client, id) {
  const store = createStore(client)
  const drafts = await Promise.all(ready.ORDER.map(async (kind) => (await store.getState(ready.keyFor(kind, id), kind)).draft))
  return drafts.flatMap((d, i) => (d ? [{ what: `its ${ready.ORDER[i] === 'assessment' ? 'name or texts' : ready.ORDER[i]}`, doc: { updatedAt: d.updatedAt, updatedBy: d.editor } }] : []))
}

// An assessment that people added: one skill and one template for both audiences.
async function describeAdded (client, entry) {
  const docs = await showQuestions(client, entry.questions)
  const skill = await loadSetting(client, settings.SKILL_KEY, entry.questions)
  const template = await loadSetting(client, settings.TEMPLATE_KEY, entry.questions)
  const status = !entry.published ? 'draft: not live yet, nobody can start it' : entry.offline ? 'offline: nobody can start it' : 'live'
  return [
    `${entry.called}${entry.fullName === entry.name ? '' : ` (${entry.fullName})`}, key: ${entry.id}`,
    `- Status: ${status}`,
    entry.published ? `${countLine(docs)}, the same for both audiences` : '- Its drafts: show_assessment_status shows what is ready and what is missing',
    `- Audiences: ${entry.audiences.map((x) => x.type).join(' and ')}, with the same skill and guide output`,
    ...(entry.published ? [`- Skill: ${used(skill)}`, `- Guide output: ${entry.guideOutput === 'plain' ? 'plain, laid out by Claude' : 'its template'}`] : []),
    '- Scored: no',
    lastLine([...asChanges(docs), { what: 'its skill', doc: skill.doc }, { what: 'its template', doc: template.doc }, ...(entry.published ? [] : await draftChanges(client, entry.id))]),
    ...(entry.published ? entry.audiences.flatMap((x) => pageLinks(x.id).map(([, url]) => `- Page, ${x.type}: ${url}`)) : [])
  ].join('\n')
}

const LINKS = 'The question counts leave out the contact form (name, email and so on). The page links open this environment\'s copy of the page, and answers finished there are saved. Customers may use a copy hosted elsewhere.'

module.exports = {
  name: 'list_assessments',
  title: 'List the assessments',
  description: 'Lists every Guided Discovery assessment by product (CJA, AEM Sites), with its type (self-guided or facilitator-led), key (which the other tools take), number of questions and sections, whether it uses its own or the shared skill and template, whether it is scored, when its content last changed and by whom, and links to its pages. Changes nothing.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
  async handler ({ client }) {
    const all = []
    if (enabled()) {
      for (const entry of ASSESSMENTS) all.push(await describeWhole(client, entry))
      const added = catalog.added()
      for (const entry of added) all.push(await describeAdded(client, entry))
      return paragraphs(
        `There are ${plural(all.length, 'assessment')}. Each has one list of questions, which all its audiences get. ${added.length ? 'For CJA and AEM Sites, skill, template and pages are per audience. The assessments that people added have one skill and one template for both.' : 'Skill, template and pages are per audience.'}`,
        catalog.unreadable() && 'The assessments that people added can\'t be read right now, so they may be missing here. Tell the person, and try again in a few minutes.',
        block('assessments', all.join('\n\n')),
        LINKS
      )
    }
    for (const product of ASSESSMENTS) {
      all.push(heading(product))
      for (const { id } of product.audiences) all.push(await describe(client, id))
    }
    return paragraphs(
      `There are ${plural(ADMIN_ASSESSMENT_IDS.length, 'assessment')}. An assessment is a product plus a type, and each has its own questions. The key of each one is in brackets after its name.`,
      block('assessments', all.join('\n\n')),
      LINKS
    )
  }
}
