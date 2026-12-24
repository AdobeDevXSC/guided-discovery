const settings = require('../../lib/settings')
const { errorResult } = require('../messages')
const { nameOf, onlyHere, assessmentArgument, pageArgument, loadSetting, sharedNote, changedLine } = require('../content')
const catalog = require('../../lib/assessment-catalog')
const { draftNote } = require('../drafts')
const { block, inline, paragraphs, pick, plural, splitText } = require('../text')

const sizeOf = (text) => plural(text.length, 'character')

module.exports = {
  name: 'show_skill',
  title: 'Show the skill of an assessment',
  description: 'Shows the skill of one assessment: the instructions Claude follows when it writes the wrap-up guide. Lists the skill\'s resource files with their sizes; give `file` to read one of them. Says when the skill is shared with other assessments. Changes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      assessment: assessmentArgument,
      file: { type: 'string', maxLength: 200, description: 'Path of a resource file, to show that file instead of the skill text.' },
      page: pageArgument
    },
    required: ['assessment'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  async handler ({ client, user, args }) {
    const { doc, shared } = await loadSetting(client, settings.SKILL_KEY, args.assessment)
    if (!doc && catalog.addedOf(args.assessment)) return `The ${nameOf(args.assessment)} has no live skill. ${await draftNote(client, 'skill', args.assessment, user) || 'It needs one before it can be published: update_skill saves one.'}`
    if (!doc) return `The ${nameOf(args.assessment)} has no skill, so no wrap-up guide can be written for it.`
    const files = doc.files || []

    let text = doc.text
    if (args.file) {
      const file = files.find((f) => f.path === args.file)
      if (!file) {
        return errorResult(`The skill has no file "${inline(args.file)}". ${files.length ? `Its files are:\n${block('files', files.map((f) => f.path).join('\n'))}` : 'It has no resource files.'}`)
      }
      text = file.text
    }
    const page = pick(splitText(text), args.page)
    if (page.problem) return errorResult(page.problem)
    return paragraphs(
      `${args.file ? 'A resource file of the skill' : 'Skill'} for the ${nameOf(args.assessment)}: ${sizeOf(text)}. ${page.label}`.trim(),
      block('names', [`Skill name: ${inline(doc.name) || 'none'}`, args.file && `File: ${args.file}`].filter(Boolean).join('\n')),
      [changedLine(doc), shared ? sharedNote('skill') : `This skill belongs to ${onlyHere(args.assessment)}.`].filter(Boolean).join('\n'),
      !args.file && (files.length
        ? `It has ${plural(files.length, 'resource file')}, sent to Claude with it:\n${block('files', files.map((f) => `- ${f.path}: ${sizeOf(f.text)}`).join('\n'))}`
        : 'It has no resource files.'),
      block(args.file ? 'file' : 'skill', page.text),
      page.more
    )
  }
}
