// The built assessment pages on this app's static host, for the actions that serve them.
const features = require('./features')
const feedback = require('../../scripts/facilitator-feedback-questions.json')
const ownerRoles = require('../../scripts/owner-role-options.json')

// facilitator.html and facilitator-attendees.html share the question set `facilitator-led`. In orgs with the attendees
// page the bank also has that page's own questions and role options, added from these two files. The other page never
// had them, so it leaves them out by key ('section.question' or 'section.question.option'), whatever is edited about
// them. Everything else it doesn't know was added by people, and is shown.
const ATTENDEES_ONLY = new Set([
  ...feedback.questions.map((q) => `${q.section}.${q.questionId}`),
  ...ownerRoles.options.map((o) => `roles.${ownerRoles.questionId}.${o.id}`)
])

// assessment: the page's question set in the bank.
// views: the page opens as ?view=executive or practitioner. skip: keys of that set that belong to another page.
// asIs: deployed exactly as build-pages.js wrote it (scripts/check-built-pages.js), because the size the deploy's
// reformatting adds would leave no room for added questions in the 1 MB a web action can return.
// feature: the environments.json feature an org needs for the page (404 elsewhere).
// replacedBy: the page that is served instead in orgs that have it, for the page, the download and drafts. The plain
// facilitator page doesn't know all the questions those orgs have, so an old link to it opens the page that does.
// shared: what is different in orgs where the audiences of an assessment share one set of questions: the page that asks
// all of them, for this audience.
const PAGES = {
  'self-guided': { file: 'self-guided.html', name: 'aa-to-cja-self-guided.html', assessment: 'self-guided', shared: { file: 'self-guided-shared.html', asIs: true } },
  facilitator: { file: 'facilitator.html', name: 'aa-to-cja-facilitator.html', assessment: 'facilitator-led', views: true, skip: ATTENDEES_ONLY, replacedBy: 'facilitator-attendees' },
  'aem-facilitator': { file: 'aem-facilitator.html', name: 'aem-sites-facilitator.html', assessment: 'aem-sites', views: true },
  'facilitator-attendees': {
    file: 'facilitator-attendees.html',
    name: 'aa-to-cja-facilitator-attendees.html',
    assessment: 'facilitator-led',
   
    views: true,
    asIs: true,
    feature: features.ATTENDEES
  }
}

// The parameters the pages read from their address, with the values they know. Anything else is dropped, so nothing a
// visitor typed is ever put into a page. wrapupTest (an internal test link) takes a response id.
const PAGE_PARAMS = {
  view: ['executive', 'practitioner'],
  mode: ['expert'],
  version: ['neutral', 'approved-but-stuck', 'cost-under-pressure', 'not-sold-yet', 'underused'],
  ff_finishEarly: ['on', 'off'],
  wrapupTest: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
}
function pageParams (params) {
  const known = {}
  for (const [name, allowed] of Object.entries(PAGE_PARAMS)) {
    const value = params[name]
    if (typeof value === 'string' && (Array.isArray(allowed) ? allowed.includes(value) : allowed.test(value))) known[name] = value
  }
  return known
}

// With any spacing and quotes: the deploy reformats the page's scripts.
const VIEW_FROM_LINK = /new\s+URLSearchParams\(\s*location\.search\s*\)\s*\.get\(\s*(['"])view\1\s*\)\s*===\s*(['"])executive\2/
/** A facilitator page that opens in the executive view when its address names no view: a saved file has no address to say so. */
function executiveByDefault (html) {
  if ((html.match(new RegExp(VIEW_FROM_LINK, 'g')) || []).length !== 1) throw new Error('expected one place where the page reads its view')
  return html.replace(VIEW_FROM_LINK, "(new URLSearchParams(location.search).get('view') || 'executive') === 'executive'")
}

/** The page of a form in this environment, or null. `form` in it is another one where the page is replaced. */
function pageOf (form) {
  if (typeof form !== 'string' || !Object.hasOwn(PAGES, form)) return null
  const { shared, replacedBy, ...page } = PAGES[form]
  if (replacedBy && features.enabled(PAGES[replacedBy].feature)) return pageOf(replacedBy)
  return { form, ...page, ...(shared && features.enabled(features.SHARED_QUESTIONS) ? shared : {}) }
}

/** Every built page file, whichever environment uses it. */
const builtPages = () => Object.values(PAGES).flatMap(({ shared, ...page }) => (shared ? [page, { ...page, ...shared }] : [page]))

/** This app's own host, or '' when the runtime namespace is missing or malformed. */
function ownHost (namespace = process.env.__OW_NAMESPACE) {
  return namespace && /^[a-z0-9-]+$/.test(namespace) ? `https://${namespace}.adobeio-static.net` : ''
}

const FETCH_MS = 8000 // this app's own static host: slower than this means it is down

/** The built page, with its API host outside App Builder set to this environment's. */
async function loadPage (host, file) {
  const response = await fetch(`${host}/${file}`, { signal: AbortSignal.timeout(FETCH_MS) })
  if (!response.ok) throw new Error(`static page request returned ${response.status}`)
  return withApiHost(await response.text(), host, file)
}

/** The page with its API host outside App Builder set to `host`. */
function withApiHost (html, host, file) {
  if ((html.match(/const\s+API_HOST_OUTSIDE_APP_BUILDER\s*=/g) || []).length !== 1) {
    throw new Error(`expected one external API host setting in ${file}`)
  }
  return html.replace(/const\s+API_HOST_OUTSIDE_APP_BUILDER\s*=\s*(['"])[^'"]+\1\s*;/, `const API_HOST_OUTSIDE_APP_BUILDER='${host}';`)
}

module.exports = { PAGES, ATTENDEES_ONLY, PAGE_PARAMS, pageOf, builtPages, pageParams, executiveByDefault, ownHost, loadPage, withApiHost }
