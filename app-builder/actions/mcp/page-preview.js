// The assessment page with a draft of its questions, for the signed links of previews.js:
//   page/<form>.<versionId>.<revision>   the form's key in lib/assessment-pages.js; the draft must still be at that revision
// The page is our own, taken from this app's static host; only the questions in it are the editor's, and they are put in
// as data (lib/live-questions.js). Nothing may be saved from here, and two things see to that: the page's own preview
// mode makes no API calls, and the Content-Security-Policy blocks every connection and form, whatever the page does.
const features = require('../lib/features')
const catalog = require('../lib/assessment-catalog')
const { createStore } = require('../lib/versions')
const { PAGES, pageOf, fillStandard, ownHost, loadPage } = require('../lib/assessment-pages')
const { liveData, insertLive } = require('../lib/live-questions')
const { sectionsFrom } = require('../lib/questions')
const { hostOf } = require('../../environments')
const { ENDPOINT } = require('./endpoint')

const VIEWS = ['practitioner', 'executive']

// Its own origin (no allow-same-origin): the page can't read or keep anything in this app's browser storage. Without an
// origin it can't write into the facilitator's notes window either, so that isn't opened. Downloads are for the answer file.
const SANDBOX = 'sandbox allow-scripts allow-modals allow-downloads'

const available = (page) => Boolean(page) && (!page.feature || features.enabled(page.feature))

/** The pages of an assessment that this environment has: [{ form, views }]. A page that another one replaces isn't listed. */
const formsOf = (assessment) => (catalog.partsOf(assessment) ? [{ form: assessment, views: [] }] : Object.keys(PAGES)
  .map((form) => ({ form, page: pageOf(form) }))
  .filter(({ form, page }) => page.form === form && page.assessment === assessment && available(page))
  .map(({ form, page }) => ({ form, views: page.views ? VIEWS : [] })))

const FORM_NAMES = {
  'self-guided': 'Page',
  facilitator: 'Facilitator page',
  'aem-facilitator': 'Facilitator page',
  'facilitator-attendees': 'Facilitator page with an attendee list'
}
const formName = (form, view) => `${FORM_NAMES[form] || (catalog.partsOf(form) ? 'Page' : form)}${view ? `, ${view} view` : ''}`

/** The link to the page with the published questions. */
const publishedLink = (form, view) => `${hostOf(process.env.__OW_NAMESPACE)}${ENDPOINT.replace(/[^/]+$/, '')}assessment-page?assessment=${form}${view ? `&view=${view}` : ''}`

/** The data the page shows. Throws when the page can't show these questions. */
const draftData = (form, questions) => {
  const { assessment, skip } = pageOf(form)
  return liveData(assessment, sectionsFrom(questions), { preview: true, skip })
}

// Runs after the page's own scripts. Without the Draft banner the page may not be in preview mode, so then it isn't shown.
// The last pages say that this is a preview, and no guide is made or offered. Functions are replaced by name on window,
// the way the page's own scripts do it.
const SCRIPT = `<style>
body { padding-bottom: 60px }
#live-draft-banner { display: block !important; visibility: visible !important; opacity: 1 !important; z-index: 2147483647 !important }
#sum-thankyou { display: none !important }
.preview-note { max-width: 900px; margin: 24px auto 0; padding: 14px 18px; border: 2px solid #8a5a00; border-radius: 8px; background: #ffe08a; color: #3a2a00; font-size: 16px; line-height: 1.5 }
</style>
<script>(function () {
  var NOTE = 'This is a preview of draft questions. No guide is made, and nothing you entered is saved or sent.'
  if (!document.getElementById('live-draft-banner')) {
    document.body.textContent = 'The preview could not be shown. Ask Copilot for a new one.'
    return
  }
  ;['modernization-guide', 'summary', 'onepager'].forEach(function (id) {
    var page = document.getElementById('page-' + id)
    if (!page) return
    var note = document.createElement('p')
    note.className = 'preview-note'
    note.setAttribute('role', 'note')
    note.textContent = NOTE
    page.prepend(note)
  })
  window.downloadModernizationGuide = function () { window.showToast(NOTE) }
  window.openFacilitatorNotes = function () { window.showToast('Facilitator Notes open on the live page only, not in this preview.') }
  var draw = window.renderModernizationGuidePage
  if (typeof draw !== 'function') return
  window.generateModernizationGuide = async function () {
    MODERNIZATION_GUIDE.status = 'ready'
    MODERNIZATION_GUIDE.downloadUrl = ''
    window.renderModernizationGuidePage()
  }
  window.renderModernizationGuidePage = function () {
    draw.apply(this, arguments)
    var texts = { 'mg-status-title': 'This is a preview', 'mg-status-copy': NOTE + ' On the live page, the guide is made here.', 'mg-status-announcement': NOTE }
    Object.keys(texts).forEach(function (id) {
      var element = document.getElementById(id)
      if (element) element.textContent = texts[id]
    })
    document.querySelectorAll('#mg-status-card [onclick^="downloadModernizationGuide"]').forEach(function (button) { button.remove() })
  }
})()</script>`

/** The page with the preview's own script as the last thing in its body. */
function withScript (html) {
  const at = html.lastIndexOf('</body>')
  return at < 0 ? html + SCRIPT : html.slice(0, at) + SCRIPT + html.slice(at)
}

/** The page for a link: { html }, or { problem } with a sentence that says why it isn't shown. */
async function draftPage (client, ref) {
  const [form, versionId, revision] = ref.split('.')
  const page = pageOf(form)
  if (!available(page)) return { problem: 'This assessment page can\'t show a draft here.' }
  const about = page.standard ? await catalog.preview(client, form) : null
  if (page.standard && !about) return { problem: 'This assessment no longer exists.' }
  const { draft } = await createStore(client).getState(page.assessment, 'questions')
  if (!draft || draft.versionId !== versionId) return { problem: 'This draft was published or discarded after the link was made, so there is nothing to preview any more.' }
  if (String(draft.revision) !== revision) return { problem: 'This draft was changed after the link was made. Ask Copilot for a new preview.' }
  let data
  try {
    data = draftData(form, draft.content.questions)
  } catch (error) {
    return { problem: 'The page can\'t show these draft questions. Ask Copilot to check the draft.' }
  }
  const built = await loadPage(ownHost(), page.file)
  const html = about ? fillStandard(built, form, about) : built
  try {
    return { html: withScript(insertLive(html, data)) }
  } catch (error) {
    if (!/larger than/.test(error.message)) throw error
    return { problem: 'The page with these draft questions is too large to show here.' }
  }
}

module.exports = { SANDBOX, VIEWS, formsOf, formName, publishedLink, draftData, draftPage }
