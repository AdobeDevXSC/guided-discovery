const settings = require('../../lib/settings')
const guide = require('../../lib/guide')
const { WRAPUP_PROMPT } = require('../../lib/ai')
const { errorResult } = require('../messages')
const { pageArgument, changedLine } = require('../content')
const { block, inline, paragraphs, pick, splitText } = require('../text')

const label = (p) => `${inline(p.name) || 'Untitled'} (key: ${p.promptId})`

module.exports = {
  name: 'show_prompt',
  title: 'Show the prompt',
  description: 'Shows the prompt sent to Claude with every finished assessment, next to that assessment\'s skill. One prompt is used for all assessments. If several are saved, says which one is used and names the others. Changes nothing.',
  inputSchema: { type: 'object', properties: { page: pageArgument }, additionalProperties: false },
  annotations: { readOnlyHint: true },
  async handler ({ client, args }) {
    const prompts = await client.collection(settings.PROMPTS_COLLECTION).find({}).limit(500).toArray()
    const used = guide.sharedPrompt(prompts)
    const others = prompts.filter((p) => p !== used).sort(guide.comparePrompts)
    const page = pick(splitText((used && used.text) || WRAPUP_PROMPT), args.page)
    if (page.problem) return errorResult(page.problem)
    return paragraphs(
      `This prompt is shared by every assessment. ${page.label}`.trim(),
      used
        ? [block('name', `Prompt in use: ${label(used)}`), changedLine(used)].filter(Boolean).join('\n')
        : 'No prompt is saved, so the built-in one is used.',
      others.length > 0 && `${block('other prompts', `Also saved, but not used: ${others.map(label).join(', ')}`)}\nThe first prompt by name is the one used.`,
      block('prompt', page.text),
      page.more
    )
  }
}
