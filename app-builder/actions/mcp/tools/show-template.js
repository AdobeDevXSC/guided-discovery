const settings = require('../../lib/settings')
const catalog = require('../../lib/assessment-catalog')
const { skeleton } = require('../../lib/template')
const { draftNote } = require('../drafts')
const { errorResult } = require('../messages')
const { nameOf, onlyHere, assessmentArgument, pageArgument, loadSetting, sharedNote, changedLine } = require('../content')
const { block, paragraphs, pick, plural, splitText } = require('../text')

// what Claude is asked to write for the template; the rest is filled in by the server
function fieldsOf (text, scored = true) {
  const notes = []
  let shape
  try { shape = skeleton(text, notes) } catch (e) { return 'The fields can\'t be listed, because this template has an error in it.' }
  if (!Object.keys(shape).length) return 'The template asks Claude for no fields.'
  return paragraphs(
    `These are the fields the template asks Claude to write. Facts such as the company name${scored ? ' and the result' : ' and the name of the assessment, {{computed.assessmentName}},'} are filled in automatically.`,
    block('fields', [JSON.stringify(shape, null, 2), ...(notes.length ? ['', 'Notes:', ...notes.map((n) => `- ${n}`)] : [])].join('\n'))
  )
}

module.exports = {
  name: 'show_template',
  title: 'Show the template of an assessment',
  description: 'Shows the template of one assessment: the HTML layout of the wrap-up guide, with the fields that Claude\'s text is placed in, and the list of those fields. Says when the template is shared with other assessments or when there is none. Changes nothing.',
  inputSchema: {
    type: 'object',
    properties: { assessment: assessmentArgument, page: pageArgument },
    required: ['assessment'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  async handler ({ client, user, args }) {
    const { doc, shared } = await loadSetting(client, settings.TEMPLATE_KEY, args.assessment)
    const added = catalog.addedOf(args.assessment)
    if (!doc && added) {
      const draft = await draftNote(client, 'template', args.assessment, user)
      return `The ${nameOf(args.assessment)} has no live template. ${added.guideOutput === 'plain' ? 'Its guide output is plain: Claude lays out each guide itself, so it doesn\'t need one.' : 'It needs one, or plain guide output, which update_assessment sets.'}${draft && ` ${draft}`}`
    }
    if (!doc) {
      return `The ${nameOf(args.assessment)} has no template. Without one, a wrap-up guide is Claude's reply as it is; it also needs a skill, which show_skill shows.`
    }
    const page = pick(splitText(doc.text), args.page)
    if (page.problem) return errorResult(page.problem)
    return paragraphs(
      `Template for the ${nameOf(args.assessment)}: ${plural(doc.text.length, 'character')}. ${page.label}`.trim(),
      [changedLine(doc), shared ? sharedNote('template') : `This template belongs to ${onlyHere(args.assessment)}.`].filter(Boolean).join('\n'),
      (args.page || 1) === 1 && fieldsOf(doc.text, !catalog.partsOf(args.assessment)),
      block('template', page.text),
      page.more
    )
  }
}
