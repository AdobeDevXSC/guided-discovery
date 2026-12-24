// The one place tools are called from, so that access, arguments and errors are handled the same way for all of them.
//
// A tool is { name, title, description, inputSchema, annotations, open?, handler }:
//   inputSchema  see validate.js for what it can use
//   open: true   any signed-in Adobe user may call it. Leave it out and only people on the access list can.
//   noAccess     optional: () => a sentence added to the refusal of someone who isn't on the access list
//   handler      async ({ client, user, args, params, checkAccess }) => a string, or an MCP result { content, isError? }
//     client       the open database; null for an open tool (the database may be down)
//     user         the profile Adobe returned for the token: { sub, name, email }
//     args         the arguments, already checked against inputSchema
//     params       the action's inputs. They hold credentials and the caller's token: never log or return them.
//     checkAccess  open tools only: () => { allowed, reason? }; throws when the access list can't be read
//   For a problem the person can fix, return errorResult('…') from messages.js. Anything thrown is logged by name only
//   and reported as a general error.
const { withDb } = require('../lib/db')
const catalog = require('../lib/assessment-catalog')
const access = require('../lib/access')
const { checkSchema, validate } = require('./validate')
const { textResult, errorResult, refusal } = require('./messages')

const FAILED = 'Something went wrong, and the request may not have been completed. Try again in a few minutes.'
const FAILED_READING = 'Something went wrong and I couldn\'t read that. Nothing was changed. Try again in a few minutes.'

// Error messages can quote content or credentials, so only the kind of error is logged.
const logError = (what, error) => {
  const e = error || {}
  console.error('mcp', what, 'failed:', e.name || 'Error', e.httpStatusCode || e.code || '')
}

function check (tool) {
  for (const k of ['name', 'title', 'description']) {
    if (typeof tool[k] !== 'string' || !tool[k]) throw new Error(`MCP tool ${tool.name || '?'}: ${k} is required`)
  }
  if (typeof tool.handler !== 'function') throw new Error(`MCP tool ${tool.name}: handler is required`)
  if (!tool.annotations || typeof tool.annotations.readOnlyHint !== 'boolean') throw new Error(`MCP tool ${tool.name}: annotations.readOnlyHint is required`)
  try { checkSchema(tool.inputSchema) } catch (e) { throw new Error(`MCP tool ${tool.name}: ${e.message}`) }
  if (tool.inputSchema.type !== 'object') throw new Error(`MCP tool ${tool.name}: inputSchema must be an object`)
}

// A safety net: tools page what is long, and stay far below this. The end is kept because codes are there.
const MAX_REPLY = 150000
const KEPT_END = 2000
const cut = (text) => (text.length <= MAX_REPLY
  ? text
  : `${text.slice(0, MAX_REPLY - KEPT_END)}\n\n[This reply was too long, so a part of it was left out here.]\n\n${text.slice(-KEPT_END)}`)
const fitting = (reply) => ({ ...reply, content: reply.content.map((c) => (typeof c.text === 'string' ? { ...c, text: cut(c.text) } : c)) })

async function run (tool, context) {
  const problems = validate(tool.inputSchema, context.args)
  if (problems.length) return fitting(errorResult([...new Set(problems)].slice(0, 10).concat('Nothing was changed.').join('\n')))
  try {
    const reply = await tool.handler(context)
    if (typeof reply === 'string') return fitting(textResult(reply))
    if (reply && Array.isArray(reply.content)) return fitting(reply)
    throw new TypeError('the handler returned no result')
  } catch (error) {
    logError(tool.name, error)
    return errorResult(tool.annotations.readOnlyHint ? FAILED_READING : FAILED)
  }
}

function createRegistry (tools) {
  const byName = new Map()
  for (const tool of tools) {
    check(tool)
    if (byName.has(tool.name)) throw new Error(`MCP tool ${tool.name} is declared twice`)
    byName.set(tool.name, tool)
  }

  /** The tools as tools/list returns them. */
  const list = () => tools.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }))

  /** Calls a tool for a signed-in user. Resolves to an MCP tool result, or null when there is no such tool. */
  async function call (name, { args = {}, user, params }) {
    const tool = byName.get(name)
    if (!tool) return null
    if (tool.open === true) {
      const checkAccess = () => withDb(params, (client) => access.check(client, user))
      return run(tool, { client: null, user, args, params, checkAccess })
    }
    let outcome
    try {
      await catalog.withAssessments(params, async (client) => {
        const { allowed, reason } = await access.check(client, user)
        outcome = allowed === true ? await run(tool, { client, user, args, params }) : errorResult([refusal(user, reason), tool.noAccess && tool.noAccess()].filter(Boolean).join(' '))
      }, { all: true })
    } catch (error) {
      logError(`${tool.name} access check or database`, error)
    }
    // no outcome: the access list couldn't be read, so nothing was run
    return outcome || errorResult(refusal(user))
  }

  return { list, call }
}

module.exports = { createRegistry }
