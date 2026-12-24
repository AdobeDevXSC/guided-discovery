// What the MCP server tells people about their access, and the shape of a tool's reply.
const { REASONS } = require('../lib/access')

const textResult = (text) => ({ content: [{ type: 'text', text }] })
const errorResult = (text) => ({ ...textResult(text), isError: true })

const who = (user) => `${user.name || 'an Adobe user'} (${user.email || 'email not shared'})`

const NO_ACCESS = 'you don\'t have access to manage Guided Discovery content.'
const WHY = {
  [REASONS.NOT_LISTED]: `${NO_ACCESS} Ask someone who can use the admin viewer to add you there, under Settings.`,
  [REASONS.NO_EMAIL]: `${NO_ACCESS} Adobe didn't share a usable email address for this account. Sign in again and allow your email address to be shared.`,
  [REASONS.UNVERIFIED]: `${NO_ACCESS} The email address of this Adobe account isn't verified. Verify it with Adobe, then sign in again.`,
  [REASONS.OTHER_ACCOUNT]: `${NO_ACCESS} This email address was first used with a different Adobe account. Sign in with that account, or ask someone who can use the admin viewer to remove you and add you again there, under Settings.`
}
const CANNOT_CHECK = 'your access to manage Guided Discovery content can\'t be checked right now. Try again in a few minutes.'

/** Why this person can't manage content. Without a reason, their access couldn't be checked. */
const refusal = (user, reason) => `You're signed in as ${who(user)}, but ${Object.hasOwn(WHY, String(reason)) ? WHY[reason] : CANNOT_CHECK}`

module.exports = { textResult, errorResult, who, refusal }
