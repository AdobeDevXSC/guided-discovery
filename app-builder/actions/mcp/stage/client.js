// Production's side of the export (export.js): asks the Stage of the same org for its published content, as the person who is
// signed in. The address comes only from environments.json. Whatever comes back is treated as untrusted: its size, form and
// hashes are checked before anything is used. The token is only ever put in the request header.
const { ENDPOINT } = require('../endpoint')
const { Refusal } = require('../drafts')
const { refusal } = require('../messages')
const { enabled } = require('../content')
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

async function request (stage, authorization, body) {
  const response = await fetch(`${stage.host}${ENDPOINT}${PATH}`, {
    method: 'POST',
    redirect: 'manual', // the token must not travel on to another address
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { authorization, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ format: FORMAT, ...body })
  })
  const { status } = response
  if (status === 404) throw new StageProblem('missing')
  if (status === 401) throw new StageProblem('sign_in')
  if (status !== 200 && status !== 400) throw new StageProblem('unavailable')
  if (!/^application\/json\b/i.test(response.headers.get('content-type') || '')) throw new StageProblem('unavailable')
  const text = await readText(response)
  let reply
  try { reply = parse(text) } catch (e) { throw new StageProblem('malformed') }
  if (!isObject(reply)) throw new StageProblem('malformed')
  return { status, reply }
}

function wordsFor (kind, stage) {
  const where = stage.name
  switch (kind) {
    case 'missing': return `${where} can't hand over its content yet, because it runs an older version of this app. ${NOTHING} Someone who looks after the app has to update ${where} first.`
    case 'format': return `${where} and this server run different versions of the app that don't understand each other. ${NOTHING} Someone who looks after the app has to update both. Until then, nothing can be compared or copied.`
    case 'sharing': return `${where} and Production keep their questions in different ways, because one of them runs another version of the app. ${NOTHING} Someone who looks after the app has to update both first.`
    case 'sign_in': return `${where} didn't accept your Adobe sign-in. ${NOTHING} Sign in to this server again, then try once more.`
    case 'timeout': return `${where} didn't answer in time. ${NOTHING} Try again in a few minutes.`
    case 'too_large': return `What ${where} has here is too large to copy in one go. ${NOTHING} Make the change on Production with the usual tools.`
    case 'not_published': return `This was just taken away on ${where}, or it was never published there. ${NOTHING} Compare again.`
    case 'malformed': return `The answer from ${where} wasn't complete or wasn't in the expected form, so none of it was used. ${NOTHING} Try again. If it happens again, tell someone who looks after the app.`
    default: return `${where} can't be reached right now. ${NOTHING} Try again in a few minutes.`
  }
}

/** Asks Stage, and turns whatever goes wrong into words for the person. */
async function ask ({ stage, user, params }, body, isRight) {
  const { authorization } = (params && params.__ow_headers) || {}
  let kind
  try {
    const { status, reply } = await request(stage, authorization, body)
    if (status === 400 && reply.error === 'no_access') {
      throw new Refusal(`Comparing with ${stage.name}, or copying from it, needs access there too, and that is a separate list of people. On ${stage.name}: ${refusal(user, String(reply.reason))} ${NOTHING}`)
    }
    if (status === 400) kind = ['format', 'too_large', 'not_published'].includes(reply.error) ? reply.error : 'malformed'
    else if (reply.format !== FORMAT) kind = 'format'
    else if (!isRight(reply)) kind = 'malformed'
    else if (reply.sharing !== enabled()) kind = 'sharing'
    else return reply
  } catch (error) {
    if (error instanceof Refusal) throw error
    kind = error instanceof StageProblem ? error.kind : error.name === 'TimeoutError' || error.name === 'AbortError' ? 'timeout' : 'unavailable'
  }
  console.error('mcp could not read from Stage:', kind)
  throw new Refusal(wordsFor(kind, stage))
}

/** What is published on Stage, without the content. */
const overview = (context) => ask(context, {}, isOverview)
/** One published item with its content (null when Stage has none of its own). */
const item = async (context, { kind, key }) => (await ask(context, { item: { kind, key } }, (r) => isWholeItem(r, { kind, key }))).item

module.exports = { overview, item, NOTHING }
