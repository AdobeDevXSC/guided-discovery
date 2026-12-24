// GET assessment-page?assessment=<form>: the assessment page with the current questions of the bank, for example
// ?assessment=self-guided or ?assessment=facilitator&view=executive (the page itself reads the view, so the HTML is the same).
const features = require('../lib/features')
const { pageOf, ownHost, loadPage, standardPage } = require('../lib/assessment-pages')
const { withLiveQuestions } = require('../lib/live-questions')

const textHeaders = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
const refuse = (statusCode, body) => ({ statusCode, headers: textHeaders, body })

// The warm action keeps the questions for up to 30 s, so a published change shows within about 50 s.
const CACHE = 'public, max-age=20'

const pageReply = (body, cache) => ({
  statusCode: 200,
  headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff'
  },
  body
})

async function main (params) {
  const method = (params.__ow_method || 'get').toLowerCase()
  if (method !== 'get' && method !== 'head') {
    return { statusCode: 405, headers: { ...textHeaders, Allow: 'GET, HEAD' }, body: 'Method not allowed' }
  }
  if (!features.enabled(features.CONTENT_MCP)) return refuse(404, 'Not found')

  const page = pageOf(params.assessment)
  if (!page) return refuse(400, 'Unknown assessment')
  if (page.feature && !features.enabled(page.feature)) return refuse(404, 'This assessment is not available in this environment')

  try {
    if (page.standard) {
      const html = await standardPage(ownHost(), page, params)
      return html ? pageReply(html, CACHE) : refuse(400, 'Unknown assessment')
    }
    const { html, live } = await withLiveQuestions(await loadPage(ownHost(), page.file), params, page.assessment, { skip: page.skip })
    return pageReply(html, live ? CACHE : 'no-store')
  } catch (error) {
    console.error(`Assessment page failed for ${page.file}:`, error)
    return refuse(502, 'The assessment is unavailable right now. Please try again in a moment.')
  }
}

exports.main = main
