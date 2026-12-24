// What to tell people about the assessment page after its questions changed, and where the page is.
const { questionSetOf, audiencesOf } = require('../lib/question-sets')
const { hostOf } = require('../../environments')
const { ENDPOINT } = require('./endpoint')
const { bankName, bothAudiences, isUnpublished, typeOf } = require('./content')
const { formsOf, publishedLink } = require('./page-preview')
const { paragraphs } = require('./text')

const VIEW_LABELS = { practitioner: 'Practitioner view', executive: 'Executive view' }
const QUESTION = 'Your questions are updated. Rebuild the HTML assessment now?'

const action = (name) => `${hostOf(process.env.__OW_NAMESPACE)}${ENDPOINT.replace(/[^/]+$/, '')}${name}`
// none for an assessment without a page: this runs after a publish has gone live, so it must not throw
const downloadLines = (assessment) => formsOf(assessment).slice(0, 1).map(({ form }) => `Download: ${action('assessment-download')}?form=${form}`)

/** Links to an assessment's page with the published questions, as [[label, url]]. */
function pageLinks (assessment) {
  const [page] = formsOf(assessment)
  if (!page) return []
  if (!page.views.length) return [['Page', publishedLink(page.form)]]
  return page.views.map((view) => [VIEW_LABELS[view], publishedLink(page.form, view)])
}
const linkLines = (assessment) => pageLinks(assessment).map(([label, url]) => `${label}: ${url}`)

// Each audience of the questions with its own page: "Self-guided audience:" and its links.
const perAudience = (audiences, linesOf) => audiences.map((audience) =>
  [`${typeOf(audience).replace(/^./, (c) => c.toUpperCase())} audience:`, ...(formsOf(audience).length ? linesOf(audience) : ['No page yet.'])].join('\n'))

/** The closing part of a reply about questions. `when`: 'saved' (in a draft) or 'published'. */
function questionsMessage (assessment, when) {
  const set = questionSetOf(assessment)
  const audiences = audiencesOf(set)
  const both = bothAudiences(set)
  if (when === 'saved' && isUnpublished(set)) {
    return paragraphs(
      `Ask the person: "${QUESTION}"`,
      `- Yes: the ${bankName(set)} isn't live yet, so nothing can be rebuilt on its own: the whole assessment goes live at once. Call show_assessment_status to see what is still missing. When nothing is missing, publish_assessment makes the assessment and its page live.\n- No: the draft is kept, with its changes.`
    )
  }
  if (when === 'saved') {
    return paragraphs(
      `Ask the person: "${QUESTION}"`,
      `- Yes: publish the draft with publish_draft. That is the rebuild: the questions and the ${both ? 'pages of both audiences' : 'page'} go live together, within about a minute. Before you publish, make sure the person has seen all the changes in the draft.\n- No: the draft is kept, with its changes waiting to be rebuilt. The live ${both ? 'pages don\'t' : 'page doesn\'t'} change.`,
      ...(both ? [`These are the pages of the ${bankName(set)} that the change is for. Until it is published they show the live questions.`, ...perAudience(audiences, linkLines)] : [])
    )
  }
  if (!both && !formsOf(assessment).length) return 'This assessment has no page yet, so there is no page to rebuild. The questions are live for everything else that uses them.'
  const lines = (audience) => [...linkLines(audience), ...downloadLines(audience)]
  return paragraphs(
    'The HTML assessment is rebuilt with these questions. It can take about a minute before the page shows them.',
    ...(both
      ? [`Both audiences of the ${bankName(set)}, ${both}, get the change. Each has its own page:`, ...perAudience(audiences, lines)]
      : [lines(assessment).join('\n')]),
    'A copy of the page that is hosted somewhere else, such as on landing.adobe.com, keeps its old questions until someone downloads the page again and uploads it there.'
  )
}

module.exports = { questionsMessage, pageLinks }
