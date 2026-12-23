const { who, refusal } = require('../messages')

module.exports = {
  name: 'who_am_i',
  title: 'Who am I signed in as?',
  description: 'Returns the name and email of the Adobe account signed in to Guided Discovery, and whether it has access to manage content. Changes no content.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
  open: true,
  async handler ({ user, checkAccess }) {
    let access
    try {
      access = await checkAccess()
    } catch (e) {
      console.error('mcp who_am_i could not check access:', e.name, e.httpStatusCode || e.code || '')
      return refusal(user)
    }
    if (access.allowed !== true) return refusal(user, access.reason)
    return `You're signed in as ${who(user)}. You have access to manage Guided Discovery content.`
  }
}
