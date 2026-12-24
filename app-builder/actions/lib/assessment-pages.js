// The built assessment pages on this app's static host, for the actions that serve them.
const features = require('./features')
const catalog = require('./assessment-catalog')
const feedback = require('../../scripts/facilitator-feedback-questions.json')
const { READ_MS, scriptJson, insertLive, liveData, within } = require('./live-questions')
const { sectionsOf } = require('./questions')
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

// Every assessment that people added has this page, for both audiences. The form is the audience's key.
const STANDARD_FILE = 'standard-assessment.html'

/** The page of a form in this environment, or null. `form` in it is another one where the page is replaced.
 *  `standard` is set for the page of an added assessment, which may not exist or not be published: see standardPage(). */
function pageOf (form) {
  if (catalog.partsOf(form)) return { form, file: STANDARD_FILE, name: `${form}.html`, assessment: form, asIs: true, standard: true }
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

const CONFIG = /(<script\s+type="application\/json"\s+id="assessment-config"\s*>)[^<]*(<\/script>)/g
const TITLE = /<title>[^<]*<\/title>/
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

/**
 * The standard page for one audience of an added assessment (`entry`, from the catalog), without its questions.
 * Its texts are escaped here and shown as text by the page. `apiBase`: this app's address, for a page that is saved.
 * `closed`: it takes no new responses. The page also asks for this when it opens, because a saved copy can be older.
 */
function fillStandard (html, form, entry, { apiBase = '', closed = false } = {}) {
  const { type } = catalog.partsOf(form)
  if ((html.match(CONFIG) || []).length !== 1 || !TITLE.test(html)) throw new Error('the standard page has no place for its assessment')
  const config = {
    assessment: form,
    audience: type,
    name: entry.name,
    title: entry.fullName,
    intro: entry.intro,
    attendees: type === 'facilitator-led' && features.enabled(features.ATTENDEES),
    apiBase,
    ...(closed && { closed: true })
  }
  return html
    .replace(CONFIG, (all, open, close) => open + scriptJson(config) + close)
    .replace(TITLE, () => `<title>${entry.fullName.replace(/[&<>]/g, (c) => ENTITIES[c])}</title>`)
}

/**
 * The finished standard page with the published questions, or null when the public doesn't know this assessment.
 * It has no built-in questions to fall back to, so it throws when they can't be read. Without any in use it is closed,
 * and people who started can still see what they saved and finish.
 */
async function standardPage (host, page, params, options) {
  const found = await within(READ_MS, catalog.withAssessments(params, async (client) => {
    if (!await catalog.isPublic(client, page.form)) return null
    const sections = await sectionsOf(client, page.form)
    return { entry: catalog.addedOf(page.form), sections, closed: catalog.isClosed(page.form, sections) }
  }))
  if (!found) return null
  return insertLive(
    fillStandard(await loadPage(host, page.file), page.form, found.entry, { ...options, closed: found.closed }),
    liveData(page.form, found.sections, { mayBeEmpty: true })
  )
}

module.exports = { STANDARD_FILE, fillStandard, standardPage, PAGES, ATTENDEES_ONLY, PAGE_PARAMS, pageOf, builtPages, pageParams, executiveByDefault, ownHost, loadPage, withApiHost }
