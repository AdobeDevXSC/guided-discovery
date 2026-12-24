// Pages that show a template filled with sample text, a finished test guide, or the assessment page with draft
// questions. Like downloads.js, the links are signed instead of needing a sign-in:
// GET <mcp>/previews/<kind>/<ref>/<expires>/<signature>.
//   template   <assessment>.<own|shared>.live, or <assessment>.<own|shared>.<versionId>.<revision> for a draft
//   guide      the id of a test (lib/guide-tests.js)
//   page       <form>.<versionId>.<revision>, optionally opened with ?view= (page-preview.js)
// None holds anything about a real person. The HTML of a template or guide is written by an editor or by Claude, so it
// is not trusted: it is shown in a sandboxed frame without an origin, under our own banner, and can't connect, load
// scripts, send forms or leave the frame. It may open the print dialog (allow-modals), because templates have a Save as
// PDF button. Images, fonts and styles may come from other sites, because templates use them.
const crypto = require('crypto')
const catalog = require('../lib/assessment-catalog')
const { createStore } = require('../lib/versions')
const { deckDocument } = require('../lib/ai')
const guideTests = require('../lib/guide-tests')
const { hostOf } = require('../../environments')
const { ENDPOINT } = require('./endpoint')
const { ADMIN_ASSESSMENT_IDS, titleOf } = require('./content')
const { fillWithSamples } = require('./sample-template')
const pagePreview = require('./page-preview')

const LIFETIME_S = 15 * 60
const MAX_BYTES = 950000 // of the reply as JSON, which is how an action returns it; it can have 1 MB
const PATH_RE = /^\/previews\/(template|guide|page)\/([A-Za-z0-9._-]{1,200})\/(\d{1,12})\/([A-Za-z0-9_-]{43})$/

const CSP = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline' https:", 'img-src data: https:', 'font-src data: https:',
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
].join('; ')

// Page previews have a key of their own. Changing a label ends the links that were given out.
const KEY_LABEL = { template: 'guided-discovery mcp previews v1', guide: 'guided-discovery mcp previews v1', page: 'guided-discovery mcp page previews v1' }

function signatureOf (params, namespace, kind, ref, expires) {
  if (!params.clientSecret || !namespace) throw new Error('no secret to sign previews with')
  const key = Buffer.from(crypto.hkdfSync('sha256', params.clientSecret, namespace, KEY_LABEL[kind], 32))
  return crypto.createHmac('sha256', key).update(`${namespace}\n${kind}\n${ref}\n${expires}`).digest('base64url')
}

function linkTo (kind, ref, params, namespace = process.env.__OW_NAMESPACE) {
  const expires = Math.floor(Date.now() / 1000) + LIFETIME_S
  return `${hostOf(namespace)}${ENDPOINT}/previews/${kind}/${ref}/${expires}/${signatureOf(params, namespace, kind, ref, expires)}`
}

/** A link to a template as usedContent() found it. */
const templateLink = (assessment, { shared, draft }, params) =>
  linkTo('template', [assessment, shared ? 'shared' : 'own', ...(draft ? [draft.versionId, draft.revision] : ['live'])].join('.'), params)
const guideLink = (id, params) => linkTo('guide', id, params)
/** A link to an assessment page with a draft of its questions. The page reads the view from its address. */
const pageLink = (form, view, { versionId, revision }, params) => linkTo('page', [form, versionId, revision].join('.'), params) + (view ? `?view=${view}` : '')

const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer'
}
const say = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...HEADERS }, body })
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const attribute = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

// In a srcdoc frame even a "#" link loads another page, which the CSP blocks, leaving the frame empty. So "#" links scroll
// and other links do nothing. The listener is the first to see a click, so that the template's own code can't keep it
// away with stopPropagation, but that code may still handle the click itself, which is only known afterwards. Until then
// the link is pointed at a new window, which the frame may not open (no allow-popups). A middle click never does anything,
// nor does one with Ctrl, Cmd or Shift, which the browser would open in a new tab or window in spite of the sandbox.
// The script takes itself out of the page.
const LINKS = `<script>(function () {
  document.currentScript.remove()
  var waiting = new Set()
  var linkOf = function (event) {
    var link = event.target.closest && event.target.closest('a, area')
    return link && (link.hasAttribute('href') || link.hasAttribute('xlink:href')) ? link : null
  }
  window.addEventListener('auxclick', function (event) { if (linkOf(event)) event.preventDefault() }, true)
  window.addEventListener('click', function (event) {
    var link = linkOf(event)
    if (link && (event.ctrlKey || event.metaKey || event.shiftKey)) return event.preventDefault()
    if (!link || waiting.has(link)) return
    var href = (link.getAttribute('href') || link.getAttribute('xlink:href') || '').trim()
    var opensIn = link.getAttribute('target')
    waiting.add(link)
    link.setAttribute('target', '_blank')
    setTimeout(function () {
      waiting.delete(link)
      if (opensIn === null) link.removeAttribute('target')
      else link.setAttribute('target', opensIn)
      if (event.defaultPrevented || href[0] !== '#') return
      var name = href.slice(1)
      try { name = decodeURIComponent(name) } catch (e) {}
      var target = name ? document.getElementById(name) || document.getElementsByName(name)[0] : null
      if (!target && (!name || name === 'top')) target = document.documentElement
      if (target) target.scrollIntoView()
    })
  }, true)
})()</script>`

function page ({ title, note, html, text }) {
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escape(title)}</title>
<style>
html, body { height: 100%; margin: 0 }
body { display: flex; flex-direction: column; font: 16px/1.5 system-ui, sans-serif; color: #1a1a1a; background: #fff }
header { padding: 10px 20px; background: #ffe08a; border-bottom: 2px solid #8a5a00 }
h1 { display: inline; margin: 0 8px 0 0; font-size: 1em }
p { display: inline; margin: 0 }
iframe { flex: 1; width: 100%; border: 0 }
pre { flex: 1; margin: 0; padding: 20px; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit }
</style>
</head>
<body>
<header><h1>${escape(title)}</h1><p>${escape(note)}</p></header>
${html ? `<iframe title="${escape(title)}" sandbox="allow-scripts allow-modals" srcdoc="${attribute(html + LINKS)}"></iframe>` : `<pre>${escape(text)}</pre>`}
</body>
</html>
`
  const reply = { statusCode: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP, ...HEADERS }, body }
  if (Buffer.byteLength(JSON.stringify(reply)) > MAX_BYTES) return say(400, 'This is too large to show here. Large pictures inside the template are the usual reason.')
  return reply
}

// As the assessment pages do: only a complete HTML document is shown as a page, anything else as text.
const shown = (output) => {
  const html = deckDocument(output)
  return html ? { html } : { text: output }
}

async function templatePage (client, ref) {
  const [assessment, whose, versionId, revision] = ref.split('.')
  if (!ADMIN_ASSESSMENT_IDS.includes(assessment) && !catalog.addedOf(assessment)) {
    return catalog.unreadable() ? say(502, 'This assessment can\'t be read right now. Try again in a few minutes.') : say(404, 'This assessment no longer exists.')
  }
  const { live, draft } = await createStore(client).getState(whose === 'shared' ? '' : assessment, 'template')
  const isLive = versionId === 'live'
  if (!isLive && !(draft && draft.versionId === versionId && String(draft.revision) === revision)) {
    return say(400, 'This draft was changed, published or discarded after the link was made. Ask Copilot for a new preview.')
  }
  const content = isLive ? live.content : draft.content
  if (!content || !content.text) return say(404, 'This template no longer exists.')
  let filled
  try {
    filled = fillWithSamples(content.text, assessment)
  } catch (error) {
    return say(400, 'This template can\'t be filled. Ask Copilot to check it.')
  }
  return page({
    title: `${isLive ? 'Sample' : 'Draft, with sample text'}: wrap-up template for the ${titleOf(assessment)}`,
    note: `${isLive ? 'This is the live template.' : 'This template is a draft and may not be live.'} All text and names filled in are made up. Claude was not used.`,
    ...shown(filled)
  })
}

async function guidePage (client, id) {
  const doc = await guideTests.load(client, id)
  if (!doc || doc.status !== 'done') return say(404, 'This test guide no longer exists. Test guides are kept for 24 hours.')
  return page({
    title: `Test, not a real guide: ${titleOf(doc.assessment)}`,
    note: 'Claude wrote this from made-up answers of a made-up company. Don\'t send it to anyone as a real guide.',
    ...shown(doc.output)
  })
}

async function questionsPage (client, ref) {
  const { html, problem } = await pagePreview.draftPage(client, ref)
  if (problem) return say(400, problem)
  const reply = { statusCode: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': `${CSP}; ${pagePreview.SANDBOX}`, ...HEADERS }, body: html }
  if (Buffer.byteLength(JSON.stringify(reply)) > MAX_BYTES) return say(400, 'The page with these draft questions is too large to show here.')
  return reply
}

const PAGE_OF = { template: templatePage, guide: guidePage, page: questionsPage }

/** Whether an address was given parameters that open another mode of the assessment page, such as a saved response. */
const opensOtherMode = (params) => {
  const query = new URLSearchParams(params.__ow_query || '')
  return ['wrapupTest', 'mode'].some((name) => query.has(name) || params[name] !== undefined)
}

/** Answers a request for a preview, or null when the path isn't one. A 403 can't be used: the CDN replaces it. */
async function serve (params, namespace = process.env.__OW_NAMESPACE) {
  const [, kind, ref, expires, signature] = PATH_RE.exec(params.__ow_path || '') || []
  if (!kind) return null
  try {
    const expected = signatureOf(params, namespace, kind, ref, expires)
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return say(404, 'This link is not valid. Ask Copilot for a new one.')
    if (kind === 'page' && opensOtherMode(params)) return say(404, 'This link is not valid. Ask Copilot for a new one.')
    if (Date.now() / 1000 >= Number(expires)) return say(400, 'This link has expired. Links work for 15 minutes. Ask Copilot for a new one.')
    let reply
    await catalog.withAssessments(params, async (client) => { reply = await PAGE_OF[kind](client, ref) }, { all: true })
    return reply
  } catch (error) {
    console.error('mcp preview failed:', error.name, error.httpStatusCode || error.code || '')
    return say(502, 'The preview could not be shown. Try again in a few minutes.')
  }
}

module.exports = { templateLink, guideLink, pageLink, serve }
