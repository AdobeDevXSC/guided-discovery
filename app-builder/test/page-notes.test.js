// What editors are told about a question change that the assessment page only partly follows.
const { diffOf, pageNotes } = require('../actions/mcp/describe')

const { questionsMessage } = require('../actions/mcp/rebuild')
const { PAGES } = require('../actions/lib/assessment-pages')
const { CONFIG, environments, hasFeature } = require('../environments')

const question = (over = {}) => ({
  questionId: 'q0-2', section: 'estate', sectionTitle: 'Estate', sectionOrder: 1, order: 1, title: 'Industry?', help: '', display: 'chips-single',
  required: false, options: [{ id: 'a', key: 'a', label: 'A' }], ...over
})
const notes = (assessment, before, after) => pageNotes(assessment, diffOf('questions', { questions: before }, { questions: after })).join('\n')

test('an AEM answer called like the page\'s own button is pointed out, added, reworded or in a new question', () => {
  const taken = /"Industry\?": .*two buttons that look the same/
  const named = (label) => [{ id: 'a', key: 'a', label }]
  expect(notes('aem-sites', [question()], [question({ options: named('not sure yet ') })])).toMatch(taken)
  expect(notes('aem-sites', [question()], [question({ options: [...question().options, { id: 'b', key: 'b', label: 'Not sure yet' }] })])).toMatch(taken)
  expect(notes('aem-sites', [], [question({ options: named('Not sure yet') })])).toMatch(taken)
  expect(notes('aem-sites', [question()], [question({ options: named('Not sure') })])).not.toMatch(taken)
  expect(notes('self-guided', [question()], [question({ options: named('Not sure yet') })])).not.toMatch(taken)
})

test('an AEM question that becomes required can still be left without an answer', () => {
  const open = /can therefore still have no answer/
  expect(notes('aem-sites', [question()], [question({ required: true })])).toMatch(open)
  expect(notes('aem-sites', [], [question({ required: true })])).toMatch(open)
  expect(notes('aem-sites', [question({ required: true })], [question()])).not.toMatch(open)
  // the page adds its button to a question with a text field too
  const text = { display: 'text', options: [] }
  expect(notes('aem-sites', [question(text)], [question({ ...text, required: true })])).toMatch(/"Not sure yet" below every question\. .*can therefore still have no answer/)
  expect(notes('aem-sites', [], [question({ ...text, required: true })])).toMatch(open)
})

test('the page with attendees decides itself whether the business type must be answered', () => {
  const segment = { questionId: 'business-segment', section: 'discovery' }
  expect(notes('facilitator-led', [question({ ...segment, required: true })], [question(segment)])).toMatch(/everyone has to answer it, whatever is set here/)
  expect(notes('facilitator-led', [question(segment)], [question({ ...segment, title: 'Other' })])).not.toMatch(/whatever is set here/)
})

test('publishing the questions of an assessment without a page still gives a reply', () => {
  const page = jest.replaceProperty(PAGES, 'aem-facilitator', { ...PAGES['aem-facilitator'], assessment: 'other' })
  expect(questionsMessage('aem-sites', 'published')).toMatch(/has no page yet/)
  page.restore()
})

test('publishing gives the links of the page that the org uses, in both views', () => {
  process.env.__OW_NAMESPACE = environments().find((e) => hasFeature(e.org, 'facilitator-attendees')).namespace
  const led = questionsMessage('facilitator-led', 'published')
  expect(led).toMatch(/Executive view: https:\S+assessment-page\?assessment=facilitator-attendees&view=executive\n/)
  expect(led).toMatch(/Download: \S+assessment-download\?form=facilitator-attendees\n/)
  expect(questionsMessage('aem-sites', 'published')).toContain('assessment-page?assessment=aem-facilitator&view=practitioner')
  expect(questionsMessage('facilitator-led', 'saved')).toContain('Rebuild the HTML assessment now?')
  delete process.env.__OW_NAMESPACE
})

test('where the audiences share their questions, publishing gives the links of both pages, whichever was edited', () => {
  process.env.__OW_NAMESPACE = environments().find((e) => e.org === 'marketing').namespace
  const config = jest.replaceProperty(CONFIG.orgs.marketing, 'features', [...CONFIG.orgs.marketing.features, 'shared-questions'])
  for (const edited of ['self-guided', 'facilitator-led']) {
    const text = questionsMessage(edited, 'published')
    expect(text).toContain('Both audiences of the CJA assessment, self-guided and facilitator-led, get the change.')
    expect(text).toMatch(/\nSelf-guided audience:\nPage: \S+assessment-page\?assessment=self-guided\nDownload: \S+form=self-guided\n/)
    expect(text).toMatch(/\nFacilitator-led audience:\nPractitioner view: \S+=facilitator-attendees&view=practitioner\nExecutive view: \S+=facilitator-attendees&view=executive\nDownload: \S+form=facilitator-attendees\n/)
    const saved = questionsMessage(edited, 'saved')
    expect(saved).toMatch(/pages of both audiences go live together/)
    expect(saved).toMatch(/\nSelf-guided audience:\nPage: \S+=self-guided\n\nFacilitator-led audience:\nPractitioner view: \S+view=practitioner\nExecutive view: \S+view=executive$/)
    expect(saved + text).not.toMatch(/share their questions|Download: \S+form=facilitator\n/)
  }
  for (const when of ['saved', 'published']) expect(questionsMessage('aem-sites', when)).not.toMatch(/audience|self-guided/)
  config.restore()
  delete process.env.__OW_NAMESPACE
})

test('where the audiences share their questions, a note names the page when only one of them is affected, and none comes twice', () => {
  const { CODE_CONTROLLED } = require('../actions/lib/code-controlled-questions')
  const shared = CODE_CONTROLLED.filter((c) => c.assessment === 'facilitator-led')
  // both pages ask every question, so nothing is said about "the pages that do"
  for (const c of shared) expect(c.reason).not.toMatch(/pages that ask every question|guided version/)
  const said = shared.map((c) => [c.section, c.question, c.option, c.reason].join())
  const twice = said.filter((x, i) => said.indexOf(x) !== i)
  // the same sentence under two kinds is one line for the editor
  expect(twice).toEqual([expect.stringContaining('cja-estate')])

  const added = [{ id: 'a', key: 'a', label: 'A' }, { id: 'b', key: 'b', label: 'B' }]
  const change = (q) => pageNotes('facilitator-led', diffOf('questions', { questions: [question(q)] }, { questions: [question({ ...q, title: 'Other', options: added })] }))
  for (const q of [{ questionId: 'tp-tools', section: 'identity' }, { questionId: 'status', section: 'governance' }, { questionId: 'cja-estate', section: 'discovery' }]) {
    const lines = change(q)
    expect(new Set(lines).size).toBe(lines.length)
    expect(lines.some((l) => l.includes('isn\'t asked in the executive view of the facilitator page'))).toBe(q.section !== 'discovery')
  }
})
