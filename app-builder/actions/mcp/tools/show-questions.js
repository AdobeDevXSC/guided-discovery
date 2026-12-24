const { TYPE_LABELS } = require('../../lib/question-csv')
const { NEW_TYPES } = require('../../lib/questions')
const catalog = require('../../lib/assessment-catalog')
const { draftNote } = require('../drafts')
const { errorResult } = require('../messages')
const { bankName, enabled, assessmentArgument, pageArgument, showQuestions, sectionsOf } = require('../content')
const { PAGE_CHARS, block, inline, paragraphs, pick, plural, splitText } = require('../text')

const PLAIN = Object.values(NEW_TYPES).map((display) => TYPE_LABELS[display])
const typeOf = (q) => TYPE_LABELS[q.display] || q.display
// answer types an editor can't create: the page draws them in its own way
const isCustom = (q) => !PLAIN.includes(typeOf(q))

// wording a question can have besides its title and help text, and an option besides its label
const QUESTION_EXTRA = [
  ['groupHeading', 'Heading above the question'], ['guidedTitle', 'Short title'], ['noteLabel', 'Label before each note'],
  ['outsideTitle', 'Title of the extra options'], ['outsideMessage', 'Message about the extra options']
]
const OPTION_EXTRA = [
  ['subLabel', 'Small label'], ['tag', 'Tag'], ['category', 'Category'], ['tier', 'Tier'], ['complexity', 'Complexity'],
  ['description', 'Description'], ['caption', 'Caption'], ['note', 'Note']
]
const MAPPING = [['target', 'Mapping target'], ['field', 'Mapping field'], ['why', 'Mapping reason'], ['prereqs', 'Mapping prerequisites']]
// shown in another way, or not wording: who saved it and when
const QUESTION_SHOWN = ['_id', 'assessment', 'questionId', 'section', 'sectionTitle', 'title', 'help', 'display', 'options', 'choices', 'itemsFrom', 'condition', 'createdAt', 'updatedAt', 'updatedBy']
const OPTION_SHOWN = ['id', 'label', 'mapping', 'fields']

const indent = (text, by) => String(text).replace(/\r?\n/g, `\n${by}`)
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const isText = (v) => (typeof v === 'string' && v !== '') || (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string'))
const hasText = (v) => (typeof v === 'string' ? v !== '' : Boolean(v) && typeof v === 'object' && Object.values(v).some(hasText))

const extraLines = (from, extra, by) => extra.filter(([k]) => isText(from[k])).map(([k, label]) => `${by}${label}: ${indent([].concat(from[k]).join('; '), by)}`)
// names of the stored text fields that nothing above prints
const unshown = (from, shown, extra, prefix = '') => Object.keys(from)
  .filter((k) => hasText(from[k]) && !shown.includes(k) && !(isText(from[k]) && extra.some(([e]) => e === k)))
  .map((k) => prefix + k)

function unshownInOption (o) {
  return [
    ...unshown(o, OPTION_SHOWN, OPTION_EXTRA),
    ...(isObject(o.mapping) ? unshown(o.mapping, [], MAPPING, 'mapping.') : hasText(o.mapping) ? ['mapping'] : []),
    ...(Array.isArray(o.fields) ? o.fields.flatMap((f) => (isObject(f) ? unshown(f, [], [['label'], ['text']], 'fields.') : hasText(f) ? ['fields'] : [])) : hasText(o.fields) ? ['fields'] : [])
  ]
}

// not wording, and nobody can change them here: a question that has one says so, without these names
const SETTINGS = ['bucket', 'capabilities', 'differentFrom', 'filterByQuestion', 'firstForFocus', 'gauge', 'sourceId', 'upgradeCapabilities', 'upgradeFrom']

// So that nothing is left out silently, for example wording a later layout adds.
function unshownLine (q) {
  const [own, inOptions] = [unshown(q, QUESTION_SHOWN, QUESTION_EXTRA), [...new Set([...(q.options || []), ...(q.choices || [])].flatMap(unshownInOption))]]
    .map((names) => names.filter((name) => !SETTINGS.includes(name)))
  const parts = [own.join(', '), inOptions.length && `${inOptions.join(', ')} (on options)`].filter(Boolean)
  return parts.length ? [`   Also has text that can't be shown or changed here (for support: ${parts.join('; ')})`] : []
}

const isSet = (v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== '' && v !== false)
const hasSettings = (q) => [q, ...(q.options || []), ...(q.choices || [])].some((x) => SETTINGS.some((k) => k !== 'sourceId' && isSet(x[k]))) // that one is only where the question came from
const SETTINGS_LINE = '   Extra settings: this question has some that the page or the scoring uses. They can\'t be changed here.'

function optionLines (options) {
  return options.flatMap((o) => [
    `   - ${indent(o.label || '', '     ')} (key: ${o.id})`,
    ...extraLines(o, OPTION_EXTRA, '     '),
    ...(isObject(o.mapping) ? extraLines(o.mapping, MAPPING, '     ') : []),
    ...(Array.isArray(o.fields) ? o.fields : []).filter((f) => isObject(f) && hasText(f)).map((f) => `     ${inline(f.label)}: ${indent(f.text || '', '     ')}`)
  ])
}

function questionText (q, number) {
  const options = q.options || []
  const choices = q.choices || []
  return [
    `${number ? `${number}.` : '-'} ${indent(q.title || '', '   ')}`,
    `   Key: ${q.questionId}`,
    ...(q.retired === true ? ['   RETIRED: no longer asked. Kept so that saved answers stay readable.'] : []),
    `   Help text: ${q.help ? indent(q.help, '   ') : 'none'}`,
    ...extraLines(q, QUESTION_EXTRA, '   '),
    `   Answer type: ${typeOf(q)}`,
    ...(isCustom(q) ? ['   Custom layout: its design is fixed, but its wording can change.'] : []),
    `   Required: ${q.required ? 'yes' : 'no'}`,
    ...(q.condition ? [`   Only for: ${inline(q.condition)}`] : []),
    ...(q.itemsFrom ? [`   Asked about each option picked in question ${q.itemsFrom}`] : []),
    ...(options.length ? ['   Options:', ...optionLines(options)] : []),
    ...(choices.length ? [`   Choices for each ${q.itemsFrom ? 'of those' : 'option'}:`, ...optionLines(choices)] : []),
    ...(hasSettings(q) ? [SETTINGS_LINE] : []),
    ...unshownLine(q)
  ].join('\n')
}

// Whole questions on each page where they fit; a section that continues on the next page is named there again.
function pagesOf (sections) {
  const pages = []
  let page = ''
  for (const s of sections) {
    const heading = `SECTION: ${s.title} (key: ${s.key}), ${plural(s.questions.length, 'question')}`
    s.questions.forEach((q, i) => {
      const text = questionText(q, q.position)
      const first = i === 0 ? `${page && '\n\n'}${heading}\n\n` : '\n\n'
      if (page && page.length + first.length + text.length > PAGE_CHARS) {
        pages.push(page)
        page = `${heading}${i ? ', continued' : ''}\n\n${text}`
      } else {
        page += first + text
      }
    })
  }
  return [...pages, page].flatMap((p) => splitText(p, PAGE_CHARS * 2))
}

const known = (items) => items.map((s) => `${s.key} (${s.title})`).join(', ')

// Places count the questions in use, as moving them does, so a retired one has none.
function numbered (docs) {
  return sectionsOf(docs).map((s) => {
    let place = 0
    return { ...s, questions: s.questions.map((q) => ({ ...q, position: q.retired === true ? undefined : (place += 1) })) }
  })
}

module.exports = {
  name: 'show_questions',
  title: 'Show the questions of an assessment',
  description: 'Shows the questions of one assessment in page order, grouped by section, with their keys, wording, help text, answer type, whether they are required, and their options with keys. Can be limited to one section or one question. Changes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      assessment: assessmentArgument,
      section: { type: 'string', maxLength: 100, description: 'Key of a section, to show only that section.' },
      question: { type: 'string', maxLength: 100, description: 'Key of a question, to show only that question.' },
      page: pageArgument
    },
    required: ['assessment'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  async handler ({ client, user, args }) {
    const docs = await showQuestions(client, args.assessment)
    if (!docs.length && catalog.addedOf(args.assessment)) return `The ${bankName(args.assessment)} has no live questions. ${await draftNote(client, 'questions', args.assessment, user) || 'It needs at least one before it can be published: add_questions, copy_questions or a spreadsheet.'}`
    if (!docs.length) return `The ${bankName(args.assessment)} has no questions yet.`
    const all = numbered(docs)
    const here = enabled() ? `the ${bankName(args.assessment)}` : args.assessment

    let sections = all
    if (args.section) {
      sections = all.filter((s) => s.key === args.section)
      if (!sections.length) return errorResult(`There is no section "${inline(args.section)}" in ${here}. The sections are:\n${block('sections', known(all))}`)
    }
    if (args.question) {
      const from = sections
      sections = from.map((s) => ({ ...s, questions: s.questions.filter((q) => q.questionId === args.question) })).filter((s) => s.questions.length)
      if (!sections.length) {
        const keys = from.flatMap((s) => s.questions.map((q) => q.questionId))
        return errorResult(`There is no question "${inline(args.question)}" in ${args.section ? `section ${args.section} of ` : ''}${here}. The question keys are:\n${block('keys', keys.join(', '))}`)
      }
    }

    const page = pick(pagesOf(sections), args.page)
    if (page.problem) return errorResult(page.problem)
    const retired = docs.filter((q) => q.retired === true).length
    return paragraphs(
      `Questions of the ${bankName(args.assessment)}: ${docs.length - retired} in use${retired ? ` and ${retired} retired` : ''}, in ${plural(all.length, 'section')}. ${page.label}`.trim(),
      block('questions', page.text),
      page.more,
      'The contact form (name, email and so on) is separate and isn\'t listed here.'
    )
  }
}

/** Questions in page order as pages of text, for the tools that show a draft or an older version. */
module.exports.questionPages = (docs) => pagesOf(numbered(docs))
