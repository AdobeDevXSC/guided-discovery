// Links to send a question file to. Like the links in ../downloads.js they are signed, because a browser has no token:
//   <mcp>/uploads/<assessment>/<id>/<owner>/<expires>/<signature>
// GET shows a page with a file picker, POST takes the bytes of the file. An upload changes no questions: the file is read
// and its cells are kept for its owner to preview (store.js). A link works for LIFETIME_S and for one readable file.
const crypto = require('crypto')
const access = require('../../lib/access')
const catalog = require('../../lib/assessment-catalog')
const { SETTINGS_COLLECTION } = require('../../lib/settings')
const { readOne } = require('../../lib/versions-util')
const { hostOf } = require('../../../environments')
const { ENDPOINT } = require('../endpoint')
const { ADMIN_ASSESSMENT_IDS, bankTitle, questionSetOf } = require('../content')
const { plural } = require('../text')
const { FileError } = require('./errors')
const { MAX_FILE_BYTES } = require('./limits')
const { readFile } = require('./table')
const { isGuidance } = require('./plan')
const store = require('./store')

const LIFETIME_S = 15 * 60
const TYPE = 'application/octet-stream'
const MAX_BASE64 = Math.ceil(MAX_FILE_BYTES / 3) * 4
const PATH_RE = /^\/uploads\/([a-z0-9-]{1,64})\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{43})\/(\d{1,12})\/([A-Za-z0-9_-]{43})$/

function signatureOf (params, namespace, parts) {
  if (!params.clientSecret || !namespace) throw new Error('no secret to sign uploads with')
  const key = Buffer.from(crypto.hkdfSync('sha256', params.clientSecret, namespace, 'guided-discovery mcp question uploads v1', 32))
  return crypto.createHmac('sha256', key).update([namespace, ...parts].join('\n')).digest('base64url')
}

/** A new link for one file: { id, link }. */
function newLink (params, assessment, owner, namespace = process.env.__OW_NAMESPACE) {
  const id = store.newId()
  const parts = [assessment, id, owner, String(Math.floor(Date.now() / 1000) + LIFETIME_S)]
  return { id, link: `${hostOf(namespace)}${ENDPOINT}/uploads/${parts.join('/')}/${signatureOf(params, namespace, parts)}` }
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

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const SIZE = `${MAX_FILE_BYTES / 1000} KB`
const TOO_LARGE = `This file is too large. It can be at most ${SIZE}. Keep only the sheet with the questions and remove pictures, then try again.`

function page (assessment) {
  const nonce = crypto.randomBytes(16).toString('base64')
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Upload questions</title>
<style nonce="${nonce}">
body{font:16px/1.5 system-ui,sans-serif;color:#222;background:#f5f5f5;margin:0;padding:24px}
main{max-width:560px;margin:5vh auto;background:#fff;border-radius:12px;padding:32px}
h1{font-size:24px;line-height:1.3;margin:0 0 8px}
label{display:block;font-weight:600;margin:24px 0 8px}
input{font:inherit;width:100%;box-sizing:border-box;padding:16px;border:2px dashed #767676;border-radius:8px}
button{font:inherit;font-weight:600;color:#fff;background:#0265dc;border:0;border-radius:20px;padding:10px 24px;margin-top:24px;cursor:pointer}
button:disabled{background:#767676;cursor:default}
:focus-visible{outline:3px solid #0265dc;outline-offset:2px}
#answer{white-space:pre-wrap;overflow-wrap:anywhere;margin:24px 0 0}
.good{color:#05662f}.bad{color:#b40000}
</style>
</head>
<body>
<main>
<h1>Upload questions for ${escape(bankTitle(assessment))}</h1>
<p>Choose the CSV or Excel (.xlsx) file with your questions. Uploading changes nothing yet: Copilot first shows you what the file would change.</p>
<div id="form">
<label for="file">Your file (at most ${SIZE})</label>
<input id="file" type="file" accept=".csv,.xlsx">
<button id="send" type="button">Upload</button>
</div>
<p id="answer" role="status"></p>
<noscript><p>This page needs JavaScript. Turn it on, or open the link in another browser.</p></noscript>
</main>
<script nonce="${nonce}">
const $ = (id) => document.getElementById(id)
const say = (text, look) => { $('answer').textContent = text; $('answer').className = look || '' }
$('send').addEventListener('click', async () => {
  const file = $('file').files[0]
  if (!file) return say('Choose a file first.', 'bad')
  if (file.size > ${MAX_FILE_BYTES}) return say(${JSON.stringify(TOO_LARGE)}, 'bad')
  $('send').disabled = true
  say('Uploading...')
  try {
    const answer = await fetch(location.href, { method: 'POST', headers: { 'Content-Type': '${TYPE}' }, body: file })
    const plain = (answer.headers.get('Content-Type') || '').startsWith('text/plain')
    const text = plain ? await answer.text() : 'The file could not be uploaded. Try again in a few minutes.'
    say(text, answer.ok ? 'good' : 'bad')
    if (answer.ok) $('form').hidden = true
  } catch (error) {
    say('The file could not be read or sent. If you changed it after choosing it, choose it again. Otherwise check your connection and try again.', 'bad')
  }
  $('send').disabled = false
})
</script>
</body>
</html>`
  return reply(200, html, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
  })
}

/** The bytes in a raw request, or a message about what is wrong with it. Binary bodies arrive as base64. */
function bodyOf (params) {
  const headers = params.__ow_headers || {}
  if (String(headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== TYPE) return { problem: `Send the file itself, with the content type ${TYPE}.` }
  const raw = params.__ow_body
  if (typeof raw !== 'string' || !raw) return { problem: 'The file is empty.' }
  if (raw.length > MAX_BASE64) return { problem: TOO_LARGE }
  if (raw.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return { problem: 'The file didn\'t arrive in one piece. Try again.' }
  const bytes = Buffer.from(raw, 'base64')
  return bytes.length > MAX_FILE_BYTES ? { problem: TOO_LARGE } : { bytes }
}

/**
 * Whether the person who made a link is still on the access list. A link has only a hash of their Adobe user id, which
 * the list has for everyone who used a tool. Throws when the list can't be read; callers must treat that as no access.
 */
async function isOnList (client, owner) {
  const doc = await readOne(client.collection(SETTINGS_COLLECTION), { key: access.KEY })
  return ((doc && doc.people) || []).some((p) => p && p.userId && store.ownerOf({ sub: p.userId }) === owner)
}

/** Answers a request for an upload link, or null when the path isn't one. A 403 can't be used: the CDN replaces it. */
async function serve (params, namespace = process.env.__OW_NAMESPACE) {
  const [, assessment, id, owner, expires, signature] = PATH_RE.exec(params.__ow_path || '') || []
  if (!assessment) return null
  try {
    const expected = signatureOf(params, namespace, [assessment, id, owner, expires])
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) || (!ADMIN_ASSESSMENT_IDS.includes(assessment) && !catalog.partsOf(assessment))) {
      return reply(404, 'This upload link is not valid. Ask Copilot for a new one.')
    }
    if (Date.now() / 1000 >= Number(expires)) {
      return reply(400, 'This upload link has expired. Links work for 15 minutes. Ask Copilot for a new one.')
    }
    if (String(params.__ow_method).toLowerCase() !== 'post') {
      if (!catalog.partsOf(assessment)) return page(assessment)
      return await catalog.withAssessments(params, async (client) => (
        await catalog.ensure(client, assessment, { drafts: true }) ? page(assessment) : reply(404, 'This upload link is not valid. Ask Copilot for a new one.')
      ))
    }

    const { bytes, problem } = bodyOf(params)
    if (problem) return reply(400, problem)
    const table = readFile(bytes)
    const refusal = await catalog.withAssessments(params, async (client) => {
      if (!await isOnList(client, owner)) return 'This upload link no longer works, because the access of the person who asked for it was changed or removed. Nothing was uploaded. Ask Copilot for a new link. If that is refused, someone who can use the admin viewer can give access again, under Settings.'
      if (catalog.partsOf(assessment) && !await catalog.ensure(client, assessment, { drafts: true })) return 'This assessment doesn\'t exist any more. Nothing was uploaded.'
      await store.sweep(client)
      return await store.addUpload(client, { id, owner, assessment: questionSetOf(assessment), table }) ? null : 'This upload link was already used. Each link takes one file. Ask Copilot for a new one.'
    })
    if (refusal) return reply(400, refusal)
    return reply(200, `Your file is uploaded: ${plural(table.rows.filter((r) => !isGuidance(r)).length, 'question')}. Nothing has changed yet.\nGo back to Copilot and write: "I uploaded the file".`)
  } catch (error) {
    if (error instanceof FileError) return reply(400, `${error.message}\n\nNothing was uploaded. You can use this page again with the corrected file.`)
    console.error('mcp upload failed:', error.name, error.httpStatusCode || error.code || '')
    return reply(502, 'The file could not be saved. Try again in a few minutes.')
  }
}

module.exports = { LIFETIME_S, newLink, isOnList, serve }
