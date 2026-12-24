// GET assessment-download?form=...: a built page as a file that calls this environment's API. In orgs with the
// question bank's pages switched on, it carries the questions of the moment (a snapshot), and
// form=facilitator&view=executive gives a file that opens in the executive view.
const features = require('../lib/features')
const { pageOf, pageParams, executiveByDefault, ownHost, loadPage, standardPage } = require('../lib/assessment-pages')
const { withLiveQuestions } = require('../lib/live-questions')

const errorHeaders = { 'Content-Type': 'text/plain; charset=utf-8' }

async function main (params) {
  const method = (params.__ow_method || 'get').toLowerCase()
  if (method !== 'get') {
    return { statusCode: 405, headers: { ...errorHeaders, Allow: 'GET' }, body: 'Method not allowed' }
  }

  const download = pageOf(params.form)
  if (!download) {
    return { statusCode: 400, headers: errorHeaders, body: 'Unknown assessment form' }
  }

  const host = ownHost()
  if (!host) {
    console.error('Assessment download unavailable: invalid runtime namespace')
    return { statusCode: 500, headers: errorHeaders, body: 'Assessment download is unavailable' }
  }
  if (download.feature && !features.enabled(download.feature)) {
    return { statusCode: 404, headers: errorHeaders, body: 'This assessment form is not available in this environment' }
  }

  try {
    let html = download.standard ? await standardPage(host, download, params, { apiBase: host }) : await loadPage(host, download.file)
    if (!html) return { statusCode: 400, headers: errorHeaders, body: 'Unknown assessment form' }
    let name = download.name
    if (!download.standard && features.enabled(features.CONTENT_MCP)) {
      html = (await withLiveQuestions(html, params, download.assessment, { skip: download.skip })).html
      if (download.views && pageParams(params).view === 'executive') {
        html = executiveByDefault(html)
        name = name.replace('.html', '-executive.html')
      }
    }
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      },
      body: html
    }
  } catch (error) {
    console.error(`Assessment download failed for ${download.file}:`, error)
    return { statusCode: 502, headers: errorHeaders, body: 'Unable to prepare assessment download' }
  }
}

exports.main = main
