// What to tell people about the assessment page after its questions changed. This is the only place that says how a
// page gets its questions, so change it here when more pages show the published ones (`live` in lib/assessment-pages.js).
const { pageOf } = require('../lib/assessment-pages')
const features = require('../lib/features')
const { hostOf } = require('../../environments')
const { ENDPOINT } = require('./endpoint')
const { nameOf } = require('./content')
const { paragraphs } = require('./text')

const FORMS = {
  'self-guided': () => 'self-guided',
  'facilitator-led': () => (features.enabled(features.ATTENDEES) ? 'facilitator-attendees' : 'facilitator'),
  'aem-sites': () => 'aem-facilitator'
}
const VIEWS = [['Practitioner view', 'practitioner'], ['Executive view', 'executive']]
const QUESTION = 'Your questions are updated. Rebuild the HTML assessment now?'

function pageFor (assessment) {
  const form = FORMS[assessment] && FORMS[assessment]()
  const page = form && pageOf(form)
  const base = hostOf(process.env.__OW_NAMESPACE) + ENDPOINT.replace(/[^/]+$/, '')
  return {
    live: Boolean(page && page.live),
    link: `${base}assessment-page?assessment=${form}`,
    download: `${base}assessment-download?form=${form}`
  }
}

/** Links to an assessment's page, as [[label, url]]: the page with the published questions where there is one. */
function pageLinks (assessment) {
  const form = FORMS[assessment] && FORMS[assessment]()
  const page = form && pageOf(form)
  if (!page) return []
  const link = page.live ? pageFor(assessment).link : `${hostOf(process.env.__OW_NAMESPACE)}/${page.file}`
  if (form === 'self-guided') return [['Page', link]]
  return VIEWS.map(([label, view]) => [label, `${link}${link.includes('?') ? '&' : '?'}view=${view}`])
}

/** The closing part of a reply about questions. `when`: 'saved' (in a draft) or 'published'. */
function questionsMessage (assessment, when) {
  const page = pageFor(assessment)
  if (page.live) {
    return when === 'saved'
      ? paragraphs(
        `Ask the person: "${QUESTION}"`,
        '- Yes: publish the draft with publish_draft. That is the rebuild: the questions and the page go live together, within about a minute. Before you publish, make sure the person has seen all the changes in the draft.\n- No: the draft is kept, with its changes waiting to be rebuilt. The live page doesn\'t change.'
      )
      : paragraphs(
        'The HTML assessment is rebuilt with these questions. It can take about a minute before the page shows them.',
        `Page: ${page.link}\nDownload: ${page.download}`,
        'A copy of the page that is hosted somewhere else, such as on landing.adobe.com, keeps its old questions until someone downloads the page again and uploads it there.'
      )
  }
  const still = `The page of ${nameOf(assessment)} can't be rebuilt from here yet. It keeps showing the wording that is built into it.`
  return when === 'saved'
    ? paragraphs('Tell the person: "Your questions are updated in a draft." Then ask if they want to publish it.', `${still} Publishing changes the saved questions, which the wrap-up guide and the spreadsheet downloads use.`)
    : `Your questions are updated. The wrap-up guide and the spreadsheet downloads now use them. ${still}`
}

module.exports = { questionsMessage, pageLinks }
