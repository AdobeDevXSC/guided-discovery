// Content management MCP server (Streamable HTTP, stateless, JSON responses). For now only the sign-in check:
// one read-only tool that returns the caller's own Adobe identity. It reads and writes no app data.
// Before any tool touches content, add the access list: a valid Adobe token alone is not permission.
const features = require('../lib/features')
const { hostOf } = require('../../environments')

const IMS = 'https://ims-na1.adobelogin.com'
const ENDPOINT = '/api/v1/web/marketingprototype/mcp'
const METADATA = '/.well-known/oauth-protected-resource'
const SCOPES = ['openid', 'email', 'profile']
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26']

const WHO_AM_I = {
  name: 'who_am_i',
  title: 'Who am I signed in as?',
  description: 'Returns the name and email of the Adobe account signed in to Guided Discovery. Changes nothing.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true }
}

// Sent to the assistant when it connects. Without this it answers "what can this do?" from the open repository.
// Keep the abilities listed here in step with the tools.
const INSTRUCTIONS = [
  'Guided Discovery is a set of Adobe assessments. The people using this server manage its content and are usually not developers.',
  'What it can do now: confirm which Adobe account is signed in. It cannot yet see or change questions, prompts, templates, assessments or responses.',
  'Answer questions about Guided Discovery and this server only from these instructions and the results of its tools.',
  'Do not look up or mention GitHub, pull requests, branches, source code, scripts or deployments unless the person asks about them.',
  'If something is not possible yet, say so in a sentence. Do not suggest developer workarounds.',
  'Reply briefly, in plain language.'
].join('\n')

const json = (statusCode, body, headers = {}) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  body
})
const empty = (statusCode, headers = {}) => ({ statusCode, headers: { 'Cache-Control': 'no-store', ...headers }, body: '' })
const result = (id, value) => json(200, { jsonrpc: '2.0', id, result: value })
const failure = (statusCode, id, code, message) => json(statusCode, { jsonrpc: '2.0', id, error: { code, message } })

// the action is raw-http, so JSON bodies arrive base64 encoded
function parseBody (raw) {
  const text = String(raw || '')
  try {
    return JSON.parse(/^\s*[[{]/.test(text) ? text : Buffer.from(text, 'base64').toString('utf8'))
  } catch (e) {
    return undefined
  }
}

// The caller's Adobe profile, or null when Adobe rejects the token. Throws when Adobe can't be reached.
async function adobeUser (headers) {
  const [, token] = /^Bearer\s+(\S+)$/i.exec(headers.authorization || '') || []
  if (!token) return null
  const response = await fetch(`${IMS}/ims/userinfo/v2`, { headers: { Authorization: `Bearer ${token}` } })
  if (response.status === 400 || response.status === 401 || response.status === 403) return null
  if (!response.ok) throw new Error(`Adobe sign-in service returned ${response.status}`)
  const user = await response.json()
  return user && user.sub ? user : null
}

function call (message, user) {
  const { id, method, params = {} } = message
  switch (method) {
    case 'initialize':
      return result(id, {
        protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'guided-discovery', title: 'Guided Discovery', version: '0.1.0' },
        instructions: INSTRUCTIONS
      })
    case 'ping':
      return result(id, {})
    case 'tools/list':
      return result(id, { tools: [WHO_AM_I] })
    case 'tools/call':
      if (params.name !== WHO_AM_I.name) return failure(200, id, -32602, 'Unknown tool')
      return result(id, {
        content: [{ type: 'text', text: `Signed in to Guided Discovery as ${user.name || 'an Adobe user'} (${user.email || 'email not shared'}).` }]
      })
    default:
      return failure(200, id, -32601, 'Method not found')
  }
}

async function main (params) {
  const namespace = process.env.__OW_NAMESPACE
  if (!features.enabled(features.CONTENT_MCP, namespace)) return json(404, { error: 'not found' })

  const method = (params.__ow_method || 'get').toLowerCase()
  const resource = hostOf(namespace) + ENDPOINT

  if (method === 'get' && params.__ow_path === METADATA) {
    return json(200, {
      resource,
      resource_name: 'Guided Discovery',
      authorization_servers: [IMS],
      scopes_supported: SCOPES,
      bearer_methods_supported: ['header']
    })
  }
  if (params.__ow_path && params.__ow_path !== '/') return json(404, { error: 'not found' })

  let user
  try {
    user = await adobeUser(params.__ow_headers || {})
  } catch (error) {
    console.error('Adobe sign-in check failed:', error.message)
    return failure(502, null, -32603, 'Adobe sign-in is unavailable. Try again shortly.')
  }
  if (!user) {
    return json(401, { error: 'invalid_token', error_description: 'Sign in with your Adobe account' }, {
      'WWW-Authenticate': `Bearer resource_metadata="${resource}${METADATA}", scope="${SCOPES.join(' ')}"`
    })
  }

  // no server-sent stream or sessions
  if (method !== 'post') return empty(405, { Allow: 'POST' })

  const message = parseBody(params.__ow_body)
  if (message === undefined) return failure(400, null, -32700, 'Invalid JSON')
  if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return failure(400, null, -32600, 'Invalid request')
  }
  if (message.id === undefined) return empty(202)
  return call(message, user)
}

exports.main = main
