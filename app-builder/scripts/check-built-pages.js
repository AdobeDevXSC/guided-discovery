// Runs after `aio app build` and before the upload (the post-app-build hook in app.config.yaml). The build reformats
// the pages' scripts, and the assessment-page and assessment-download actions change those pages when they serve them.
// If the build ever breaks a place they need, for example by dropping comments, the pages would quietly show their
// built-in questions. So this does what the actions do to each built page, and stops the deploy when it fails.
const fs = require('fs')
const path = require('path')
const { PAGES, withApiHost, executiveByDefault } = require('../actions/lib/assessment-pages')
const { insertLive } = require('../actions/lib/live-questions')

const SAMPLE = { v: 1, assessment: 'check', version: 'check', date: '', sections: [], retired: [] }

/** The problems found, as text; none for a build without web pages (`aio app deploy --action ...`). */
function problems (dist) {
  if (!fs.existsSync(path.join(dist, 'index.html'))) return []
  return Object.values(PAGES).flatMap((page) => {
    try {
      const html = withApiHost(fs.readFileSync(path.join(dist, page.file), 'utf8'), 'https://check.example', page.file)
      if (page.live) insertLive(html, SAMPLE)
      if (page.live && page.views) executiveByDefault(html)
      return []
    } catch (error) {
      return [`${page.file}: ${error.message}`]
    }
  })
}

module.exports = (config) => {
  const found = problems(config.web.distProd)
  if (!found.length) return
  console.error(`The built assessment pages can't be served with the question bank's questions; nothing is deployed:\n  - ${found.join('\n  - ')}`)
  process.exit(1) // the CLI only logs an error thrown by a hook, and would deploy
}
module.exports.problems = problems
