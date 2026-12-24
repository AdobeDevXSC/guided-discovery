// Per-org features from environments.json (bundled into each action by webpack), checked against the
// namespace the action runs in, so Stage and Production of one org always agree.
const { featureEnabledForNamespace } = require('../../environments')

const ATTENDEES = 'facilitator-attendees'
const CONTENT_MCP = 'content-mcp'
const SHARED_QUESTIONS = 'shared-questions' // one set of questions per assessment, for all its audiences (question-sets.js)

/** Whether a feature is on for the org this action is deployed to. */
const enabled = (name, namespace = process.env.__OW_NAMESPACE) => featureEnabledForNamespace(namespace, name)

module.exports = { ATTENDEES, CONTENT_MCP, SHARED_QUESTIONS, enabled }
