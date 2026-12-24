// Production's side of the export (export.js): asks the Stage of the same org for its published content, with the code
// that Stage made (code.js). The person's Adobe sign-in is never sent, because it would open this server too. The address
// comes only from environments.json. Whatever comes back is treated as untrusted: its size, form and hashes are checked before
// anything is used.
const { ENDPOINT } = require('../endpoint')
const { Refusal } = require('../drafts')
const { enabled } = require('../content')
const { ownerOf } = require('../import/store')
const { findCode } = require('./code')
const { FORMAT, PATH, isObject, isOverview, isWholeItem, parse } = require('./format')

const TIMEOUT_MS = 15000
const MAX_BYTES = 1024 * 1024
const NOTHING = 'Nothing was changed, on Stage or on Production.'

class StageProblem extends Error {
  constructor (kind) { super(kind); this.name = 'StageProblem'; this.kind = kind }
}

async function readText (response) {
  if (Number(response.headers.get('content-length')) > MAX_BYTES) throw new StageProblem('too_large')
  const chunks = []
  let size = 0
  const reader = response.body && response.body.getReader()
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {})
      throw new StageProblem('too_large')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function request (stage, code, body) {
  const response = await fetch(`${stage.host}${ENDPOINT}${PATH}`, {
    method: 'POST',
    redirect: 'manual', // the code must not travel on to another address
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ format: FORMAT, code, ...body })
  })
  const { status } = response
  if (status === 404 || status === 401) throw new StageProblem('missing') // 401: a version that still asked for a sign-in
  if (status !== 200 && status !== 400) throw new StageProblem('unavailable')
  if (!/^application\/json\b/i.test(response.headers.get('content-type') || '')) throw new StageProblem('unavailable')
  const text = await readText(response)
  let reply
  try { reply = parse(text) } catch (e) { throw new StageProblem('malformed') }
  if (!isObject(reply)) throw new StageProblem('malformed')
  return { status, reply }
}

/** How to get a code, for the assistant. */
const getCode = (stage) => `Call prepare_stage_copy on the server of ${stage.name}, and pass the code it gives as stage_code. That is a separate MCP server, with its own list of people, and the person has to sign in there with the same Adobe account as here. If it isn't connected in Copilot, ask the person to add it. Its address is ${stage.host}${ENDPOINT}`

function wordsFor (kind, stage) {
  const where = stage.name
  switch (kind) {
    case 'missing': return `${where} can't hand over its content yet, because it runs an older version of this app. ${NOTHING} Someone who looks after the app has to update ${where} first.`
    case 'format': return `${where} and this server run different versions of the app that don't understand each other. ${NOTHING} Someone who looks after the app has to update both. Until then, nothing can be compared or copied.`
    case 'sharing': return `${where} and Production keep their questions in different ways, because one of them runs another version of the app. ${NOTHING} Someone who looks after the app has to update both first.`
    case 'no_code': return `This needs a Stage copy code first. ${NOTHING} ${getCode(stage)}`
    case 'invalid_code': return `This Stage copy code isn't complete, or it isn't a code from ${where}. ${NOTHING} Pass the code exactly as it was given, or get a new one. ${getCode(stage)}`
    case 'expired_code': return `This Stage copy code has expired: a code works for 15 minutes. ${NOTHING} Get a new one, then do the same again with it. A comparison code you already have can still be used. ${getCode(stage)}`
    case 'other_person': return `This Stage copy code was made by another person or with another Adobe account. ${NOTHING} Everyone needs a code of their own, because copying needs access on both ${where} and Production. ${getCode(stage)}`
    case 'no_access': return `You don't have access on ${where} any more, so what is published there can't be read. The people with access there are a separate list from the one here. ${NOTHING} Ask someone who can use the admin viewer of ${where} to add you there, under Settings. Then get a new Stage copy code.`
    case 'timeout': return `${where} didn't answer in time. ${NOTHING} Try again in a few minutes.`
    case 'too_large': return `What ${where} has here is too large to copy in one go. ${NOTHING} Make the change on Production with the usual tools.`
    case 'not_published': return `This was just taken away on ${where}, or it was never published there. ${NOTHING} Compare again.`
    case 'malformed': return `The answer from ${where} wasn't complete or wasn't in the expected form, so none of it was used. ${NOTHING} Try again. If it happens again, tell someone who looks after the app.`
    default: return `${where} can't be reached right now. ${NOTHING} Try again in a few minutes.`
  }
}

/** Asks Stage, and turns whatever goes wrong into words for the person. */
async function ask ({ stage, code }, body, isRight) {
  let kind
  try {
    const { status, reply } = await request(stage, code, body)
    if (status === 400) kind = ['invalid_code', 'expired_code', 'no_access', 'format', 'too_large', 'not_published'].includes(reply.error) ? reply.error : 'malformed'
    else if (reply.format !== FORMAT) kind = 'format'
    else if (!isRight(reply)) kind = 'malformed'
    else if (reply.sharing !== enabled()) kind = 'sharing'
    else return reply
  } catch (error) {
    kind = error instanceof StageProblem ? error.kind : error.name === 'TimeoutError' || error.name === 'AbortError' ? 'timeout' : 'unavailable'
  }
  console.error('mcp could not read from Stage:', kind)
  throw new Refusal(wordsFor(kind, stage))
}

/** The code in what was passed as stage_code. Refuses when there is none, or when somebody else made it. Stage checks the rest. */
function codeFrom (given, { stage, user }) {
  const found = findCode(given || '')
  if (!found) throw new Refusal(wordsFor(String(given || '').trim() ? 'invalid_code' : 'no_code', stage))
  if (found.owner !== ownerOf(user)) throw new Refusal(wordsFor('other_person', stage))
  return found.code
}

/** What is published on Stage, without the content. */
const overview = (context) => ask(context, {}, isOverview)
/** One published item with its content (null when Stage has none of its own). */
const item = async (context, { kind, key }) => (await ask(context, { item: { kind, key } }, (r) => isWholeItem(r, { kind, key }))).item

module.exports = { codeFrom, overview, item, NOTHING }
