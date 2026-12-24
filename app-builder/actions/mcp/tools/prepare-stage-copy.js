// Stage's half of bringing content to Production: makes the code that Production's tools (stage.js) need to read what is
// published here. It exists only on Stage's server (see registryNow in index.js).
const { environmentOf, environments } = require('../../../environments')
const { ENDPOINT } = require('../endpoint')
const { LIFETIME_S, newCode } = require('../stage/code')
const { paragraphs } = require('../text')

const here = () => environmentOf(process.env.__OW_NAMESPACE)
const production = () => environments().find((e) => e.org === here().org && e.target === 'production')

module.exports = {
  name: 'prepare_stage_copy',
  title: 'Get a code to copy from Stage to Production',
  description: 'The first step of bringing published content from Stage to Production. Gives a Stage copy code that works for 15 minutes. Pass it as stage_code to show_stage_comparison and then copy_from_stage on Production\'s server, a second MCP server that has to be connected in Copilot too. The code only lets Production read what is published on Stage. Changes and copies nothing itself.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  noAccess: () => `This is about ${here().name}. Its list of people is separate from the one of ${production().name}: to copy from one to the other you have to be on both.`,
  async handler ({ user, params }) {
    const [stage, prod] = [here().name, production()]
    return paragraphs(
      `The Stage copy code is ready. It works for ${LIFETIME_S / 60} minutes and only lets ${prod.name} read what is published on ${stage}. Nothing was copied or changed.`,
      `Drafts on ${stage} are not included. If the person wants one of them on ${prod.name}, it has to be published on ${stage} first.`,
      `Next: on the server of ${prod.name}, call show_stage_comparison with this code as stage_code, and show the person the differences. The person has to be signed in there with the same Adobe account and be on the list of people with access there, which is a separate list.`,
      `If the server of ${prod.name} isn't connected in this chat, ask the person to add it in Copilot as another MCP server. Its address is ${prod.host}${ENDPOINT}`,
      `Stage copy code (for stage_code; pass it on yourself and don't show it, unless the person has to paste it into another chat): ${newCode(params, user)}`
    )
  }
}
