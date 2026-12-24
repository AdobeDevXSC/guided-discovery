// Runs after `aio app build` and before the upload (the post-app-build hook in app.config.yaml). The build reformats
// the pages' scripts, and the assessment-page and assessment-download actions change those pages when they serve them.
// If the build ever breaks a place they need, for example by dropping comments, the pages would quietly show their
// built-in questions, and so they would when questions no longer fit. So this does what the actions do to each built page, and stops the deploy when it fails.
const fs = require('fs')
const path = require('path')
const { builtPages, withApiHost, executiveByDefault } = require('../actions/lib/assessment-pages')
const { insertLive } = require('../actions/lib/live-questions')

const WEB = path.join(__dirname, '..', 'web-src')
const ROOM = 100 * 1000 // bytes of questions a page must be able to take; the 42 questions of facilitator-led are about 32,000
const SAMPLE = { v: 1, assessment: 'check', version: 'check', date: '', sections: [], retired: [], room: ' '.repeat(ROOM) }

// The page every new assessment is shown on. Checked here even when nothing on this environment uses it yet.
const STANDARD = { file: 'standard-assessment.html', asIs: true }
const CONFIG = /<script type="application\/json" id="assessment-config">[^<]*<\/script>/g
const pages = () => [...builtPages().filter((page) => page.file !== STANDARD.file), STANDARD]

/** The pages that must stay small: they need nothing from the build, so its reformatted copy is replaced by ours. */
function keepAsIs (dist) {
  for (const { file, asIs } of pages()) {
    if (asIs && fs.existsSync(path.join(dist, file))) fs.copyFileSync(path.join(WEB, file), path.join(dist, file))
  }
}

/** The problems found, as text; none for a build without web pages (`aio app deploy --action ...`). */
function problems (dist) {
  if (!fs.existsSync(path.join(dist, 'index.html'))) return []
  return pages().flatMap((page) => {
    try {
      const html = withApiHost(fs.readFileSync(path.join(dist, page.file), 'utf8'), 'https://check.example', page.file)
      insertLive(html, SAMPLE)
      if (page.views) executiveByDefault(html)
      if (page.file === STANDARD.file && (html.match(CONFIG) || []).length !== 1) throw new Error('the page has no single place for the assessment it shows')
      return []
    } catch (error) {
      return [`${page.file}: ${error.message}`]
    }
  })
}

module.exports = (config) => {
  keepAsIs(config.web.distProd)
  const found = problems(config.web.distProd)
  if (!found.length) return
  console.error(`The built assessment pages can't be served with the question bank's questions; nothing is deployed:\n  - ${found.join('\n  - ')}`)
  process.exit(1) // the CLI only logs an error thrown by a hook, and would deploy
}
module.exports.problems = problems
module.exports.keepAsIs = keepAsIs
