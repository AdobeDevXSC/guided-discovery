// The built assessment pages on this app's static host, for the actions that serve them.
const features = require('./features')

// assessment: the page's question set in the bank. live: the page can show the bank's questions.
// feature: the environments.json feature an org needs for the page (404 elsewhere).
const PAGES = {
  'self-guided': { file: 'self-guided.html', name: 'aa-to-cja-self-guided.html', assessment: 'self-guided', live: true },
  facilitator: { file: 'facilitator.html', name: 'aa-to-cja-facilitator.html', assessment: 'facilitator-led' },
  'aem-facilitator': { file: 'aem-facilitator.html', name: 'aem-sites-facilitator.html', assessment: 'aem-sites' },
  'facilitator-attendees': {
    file: 'facilitator-attendees.html',
    name: 'aa-to-cja-facilitator-attendees.html',
    assessment: 'facilitator-led',
    feature: features.ATTENDEES
  }
}

const pageOf = (form) => (Object.hasOwn(PAGES, form) ? PAGES[form] : null)

/** This app's own host, or '' when the runtime namespace is missing or malformed. */
function ownHost (namespace = process.env.__OW_NAMESPACE) {
  return namespace && /^[a-z0-9-]+$/.test(namespace) ? `https://${namespace}.adobeio-static.net` : ''
}

/** The built page, with its API host outside App Builder set to this environment's. */
async function loadPage (host, file) {
  const response = await fetch(`${host}/${file}`)
  if (!response.ok) throw new Error(`static page request returned ${response.status}`)
  const html = await response.text()
  if ((html.match(/const\s+API_HOST_OUTSIDE_APP_BUILDER\s*=/g) || []).length !== 1) {
    throw new Error(`expected one external API host setting in ${file}`)
  }
  return html.replace(/const\s+API_HOST_OUTSIDE_APP_BUILDER\s*=\s*(['"])[^'"]+\1\s*;/, `const API_HOST_OUTSIDE_APP_BUILDER='${host}';`)
}

module.exports = { pageOf, ownHost, loadPage }
