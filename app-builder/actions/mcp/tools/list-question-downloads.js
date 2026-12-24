const { bankName, questionSets, sheetQuestions } = require('../content')
const { TEMPLATE, linkTo } = require('../downloads')
const { paragraphs, plural } = require('../text')

module.exports = {
  name: 'list_question_downloads',
  title: 'Get question spreadsheet links',
  description: 'Gives a download link for each assessment\'s questions as a spreadsheet file (CSV), and one for the blank template to write a new assessment in. The links work for 15 minutes; call this again for new ones. Changes nothing.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
  async handler ({ client, params }) {
    const lines = []
    for (const id of questionSets()) {
      const { docs, draft, unpublished } = await sheetQuestions(client, id)
      const retired = docs.filter((q) => q.retired === true).length
      const counts = `${plural(docs.length - retired, 'question')}${retired ? ` in use, plus ${retired} retired` : ''}${draft ? ', in a draft that isn\'t live' : unpublished ? ', saved but not live' : ''}`
      lines.push(docs.length ? `- [${bankName(id)}, ${counts}](${linkTo(id, params)})` : `- ${bankName(id)}: no questions yet`)
    }
    return paragraphs(
      'Question spreadsheets (CSV, open in Excel). Give the person the full links exactly as they are:',
      [...lines, `- [Blank template for a new assessment](${linkTo(TEMPLATE, params)})`].join('\n'),
      'The links work for 15 minutes and need no sign-in. They hold question wording only, never people\'s answers.'
    )
  }
}
