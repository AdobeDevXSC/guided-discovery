// Question files people can open from a chat. The admin viewer makes the same files in the browser, but only after
// signing in, so the links here are signed instead: GET <mcp>/downloads/<file>/<expires>/<signature>.
//   file       an assessment id, or TEMPLATE for the blank file
//   expires    Unix time in seconds, LIFETIME_S after the link was made
//   signature  HMAC-SHA256 of the namespace, file and expiry
// The signing key is derived from the action's client secret for this use only. No sign-in is needed to open a link,
// and it gives nothing but that file: the question wording the public pages show, plus questions no longer asked. For an
// assessment that people added and that isn't live yet it gives the questions in its draft.
const crypto = require('crypto')
const catalog = require('../lib/assessment-catalog')
const { questionTable, templateTable } = require('../lib/question-csv')
const { toCsv, fileText } = require('../lib/csv')
const { hostOf } = require('../../environments')
const { ENDPOINT } = require('./endpoint')
const { ADMIN_ASSESSMENT_IDS, sheetQuestions } = require('./content')

const TEMPLATE = 'new-assessment-template'
const LIFETIME_S = 15 * 60
const PATH_RE = /^\/downloads\/([a-z0-9-]{1,64})\/(\d{1,12})\/([A-Za-z0-9_-]{43})$/

function signatureOf (params, namespace, file, expires) {
  if (!params.clientSecret || !namespace) throw new Error('no secret to sign downloads with')
  const key = Buffer.from(crypto.hkdfSync('sha256', params.clientSecret, namespace, 'guided-discovery mcp question downloads v1', 32))
  return crypto.createHmac('sha256', key).update(`${namespace}\n${file}\n${expires}`).digest('base64url')
}

/** A link to one file that works for LIFETIME_S. */
function linkTo (file, params, namespace = process.env.__OW_NAMESPACE) {
  const expires = Math.floor(Date.now() / 1000) + LIFETIME_S
  return `${hostOf(namespace)}${ENDPOINT}/downloads/${file}/${expires}/${signatureOf(params, namespace, file, expires)}`
}

const reply = (statusCode, body, headers = {}) => ({
  statusCode,
  headers: {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers
  },
  body
})
const csv = (name, { columns, rows }) => reply(200, fileText(toCsv(columns, rows)), {
  'Content-Type': 'text/csv; charset=utf-8',
  'Content-Disposition': `attachment; filename="${name}"`
})

/** Answers a download request, or null when the path isn't one. A 403 can't be used: the CDN replaces it. */
async function serve (params, namespace = process.env.__OW_NAMESPACE) {
  const [, file, expires, signature] = PATH_RE.exec(params.__ow_path || '') || []
  if (!file) return null
  try {
    const expected = signatureOf(params, namespace, file, expires)
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      return reply(404, 'This download link is not valid. Ask Copilot for a new one.')
    }
    if (Date.now() / 1000 >= Number(expires)) {
      return reply(400, 'This download link has expired. Links work for 15 minutes. Ask Copilot for a new one.')
    }
    if (file === TEMPLATE) return csv(`${TEMPLATE}.csv`, templateTable())
    const added = catalog.partsOf(file)
    if (!ADMIN_ASSESSMENT_IDS.includes(file) && !added) return reply(404, 'This assessment no longer exists.')
    let docs
    await catalog.withAssessments(params, async (client) => {
      if (!added || await catalog.ensure(client, file, { drafts: true })) docs = (await sheetQuestions(client, file)).docs
    })
    if (!docs) return reply(404, 'This assessment no longer exists.')
    return csv(`${added ? added.id : file}-questions-${new Date().toISOString().slice(0, 10)}.csv`, questionTable(docs))
  } catch (error) {
    console.error('mcp download failed:', error.name, error.httpStatusCode || error.code || '')
    return reply(502, 'The file could not be made. Try again in a few minutes.')
  }
}

module.exports = { TEMPLATE, linkTo, serve }
