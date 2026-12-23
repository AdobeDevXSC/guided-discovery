// GET assessment-page?assessment=self-guided: the assessment page with the current questions of the bank.
// A page that can't show them yet redirects to its static copy, so links to this action already work.
const features = require('../lib/features')
const { pageOf, ownHost, loadPage } = require('../lib/assessment-pages')
const { withLiveQuestions } = require('../lib/live-questions')

const textHeaders = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
const refuse = (statusCode, body) => ({ statusCode, headers: textHeaders, body })

// The warm action keeps the questions for up to 30 s, so a published change shows within about 50 s.
const CACHE = 'public, max-age=20'

// Only the pages' own parameters: `params` also holds this action's credentials.
const PAGE_PARAMS = ['view', 'mode', 'version', 'wrapupTest']
function pageQuery (params) {
  const query = new URLSearchParams()
  for (const name of PAGE_PARAMS) if (typeof params[name] === 'string') query.set(name, params[name])
  return query.size ? `?${query}` : ''
}

async function main (params) {
  const method = (params.__ow_method || 'get').toLowerCase()
  if (method !== 'get' && method !== 'head') {
    return { statusCode: 405, headers: { ...textHeaders, Allow: 'GET, HEAD' }, body: 'Method not allowed' }
  }
  if (!features.enabled(features.CONTENT_MCP)) return refuse(404, 'Not found')

  const page = pageOf(params.assessment)
  if (!page) return refuse(400, 'Unknown assessment')
  if (page.feature && !features.enabled(page.feature)) return refuse(404, 'This assessment is not available in this environment')

  const host = ownHost()
  if (!page.live) {
    return { statusCode: 302, headers: { Location: `${host}/${page.file}${pageQuery(params)}`, 'Cache-Control': 'no-store' }, body: '' }
  }

  try {
    const { html, live } = await withLiveQuestions(await loadPage(host, page.file), params, page.assessment)
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': live ? CACHE : 'no-store',
        'X-Content-Type-Options': 'nosniff'
      },
      body: html
    }
  } catch (error) {
    console.error(`Assessment page failed for ${page.file}:`, error)
    return refuse(502, 'The assessment is unavailable right now. Please try again in a moment.')
  }
}

exports.main = main
