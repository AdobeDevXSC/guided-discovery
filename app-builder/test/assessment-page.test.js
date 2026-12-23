jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const vm = require('vm')
const { withDb } = require('../actions/lib/db')
const { fakeClient } = require('./fixtures/fake-settings-db')
const { environments, hasFeature } = require('../environments')
const questions = require('../actions/lib/questions')
const { SLOT, insertLive, liveData } = require('../actions/lib/live-questions')
const page = require('../actions/assessment-page').main
const download = require('../actions/assessment-download').main

const LIVE_NS = environments().find((e) => hasFeature(e.org, 'content-mcp')).namespace
const OTHER_NS = environments().find((e) => !hasFeature(e.org, 'content-mcp')).namespace
const HTML = `<!doctype html>\n<script>const API_HOST_OUTSIDE_APP_BUILDER='https://x.example'; const LIVE = ${SLOT};</script>`

const row = (questionId, order, over = {}) => ({
  assessment: 'self-guided', questionId, section: 'discovery', sectionTitle: 'Start', sectionOrder: 1, order, title: `Q ${questionId}`,
  display: 'chips-single', options: [{ id: 'a', label: 'A' }], updatedBy: 'someone@example.com', ...over
})
/** The object a browser would get from the page's script. */
const injected = (html) => vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1] + ';LIVE')

let rows
let error
beforeEach(() => {
  process.env.__OW_NAMESPACE = LIVE_NS
  questions.forget('self-guided')
  rows = [row('second', 2), row('first', 1, { help: 'Why' }), row('old', 3, { retired: true })]
  withDb.mockReset().mockImplementation((params, fn) => fn(fakeClient({ assessment_questions: rows })))
  global.fetch = jest.fn(async () => ({ ok: true, text: async () => HTML }))
  error = jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { delete process.env.__OW_NAMESPACE; delete global.fetch; error.mockRestore() })

test('the page carries the current questions in order, without retired ones or bookkeeping', async () => {
  const res = await page({ assessment: 'self-guided', clientSecret: 'hidden' })
  expect(res.statusCode).toBe(200)
  expect(res.headers['Cache-Control']).toMatch(/max-age=20$/)
  const live = injected(res.body)
  expect(live.sections[0].questions.map((q) => q.question)).toEqual(['first', 'second'])
  expect(live.sections[0].questions[0]).toMatchObject({ text: 'Q first', help: 'Why', required: false, options: [{ key: 'a', label: 'A' }] })
  expect(live.retired).toEqual(['discovery.old'])
  expect(res.body).not.toMatch(/someone@example\.com|hidden/)
  expect(res.body).toContain(`API_HOST_OUTSIDE_APP_BUILDER='https://${LIVE_NS}.adobeio-static.net'`)
})

test('stored text cannot leave the script', async () => {
  const title = '</script><script>alert(1)</script> $& <!-- \u2028 \u2029 & "q"'
  rows = [row('first', 1, { title })]
  const { body } = await page({ assessment: 'self-guided' })
  expect(body.match(/<\/script>/g)).toHaveLength(1)
  expect(body).not.toMatch(/[\u2028\u2029]/)
  expect(injected(body).sections[0].questions[0].text).toBe(title)
})

test.each([
  ['the database is down', () => withDb.mockRejectedValue(new Error('down'))],
  ['the bank is empty', () => { rows = [] }],
  ['a question has no text', () => { rows = [row('first', 1, { title: ' ' })] }],
  ['an id could break out of the page', () => { rows = [row("x');alert(1)//", 1)] }]
])('when %s the page keeps its built-in questions and is not cached', async (name, arrange) => {
  arrange()
  const res = await page({ assessment: 'self-guided' })
  expect(res.statusCode).toBe(200)
  expect(injected(res.body)).toBeNull()
  expect(res.headers['Cache-Control']).toBe('no-store')
  expect(error).toHaveBeenCalled()
})

test('refusals and redirects', async () => {
  expect((await page({ assessment: 'nope' })).statusCode).toBe(400)
  expect((await page({ assessment: '__proto__' })).statusCode).toBe(400)
  expect((await page({})).statusCode).toBe(400)
  const moved = await page({ assessment: 'facilitator', view: 'executive', clientSecret: 'hidden' })
  expect(moved.statusCode).toBe(302)
  expect(moved.headers.Location).toBe(`https://${LIVE_NS}.adobeio-static.net/facilitator.html?view=executive`)
  process.env.__OW_NAMESPACE = OTHER_NS
  expect((await page({ assessment: 'self-guided' })).statusCode).toBe(404)
  expect(withDb).not.toHaveBeenCalled()
})

test('a download is a snapshot with its content version, and unchanged for an org without the feature', async () => {
  const res = await download({ form: 'self-guided' })
  const live = injected(res.body)
  expect(live.sections[0].questions).toHaveLength(2)
  expect(res.body).toContain(`<!-- assessment content: self-guided, version ${live.version}, ${live.date} -->`)
  expect(res.body).toMatch(/^<!doctype html>/)
  process.env.__OW_NAMESPACE = OTHER_NS
  const other = await download({ form: 'self-guided' })
  expect(other.body).toBe(HTML.replace('https://x.example', `https://${OTHER_NS}.adobeio-static.net`))
})

test('a draft carries the preview flag and another version', async () => {
  const sections = await questions.sectionsOf(fakeClient({ assessment_questions: rows }), 'self-guided')
  const published = liveData('self-guided', sections)
  sections.get('discovery').data.questions[0].title = 'Draft wording'
  const draft = liveData('self-guided', sections, { preview: true })
  expect(draft.preview).toBe(true)
  expect(draft.version).not.toBe(published.version)
  expect(injected(insertLive(HTML, draft)).preview).toBe(true)
  expect(published).not.toHaveProperty('preview')
})

describe('the page and the question bank', () => {
  const fs = require('fs')
  const path = require('path')
  const { applyLiveQuestions, liveSeed, MASTER } = require('../scripts/build-pages')
  const { CODE_CONTROLLED } = require('../actions/lib/code-controlled-questions')
  const master = fs.readFileSync(MASTER, 'utf8')
  const seed = liveSeed()
  const copy = () => JSON.parse(JSON.stringify(seed))
  const sectionIn = (bank, id) => Object.values(bank).map((v) => v.data || v).find((s) => s.sectionId === id)

  test('every question and option of the bank has its place on the page', () => {
    expect(() => applyLiveQuestions(master, seed)).not.toThrow()
  })

  test('the build fails and names what the page does not have', () => {
    const question = copy()
    sectionIn(question, 'discovery').questions[0].id = 'unknown-question'
    expect(() => applyLiveQuestions(master, question)).toThrow(/discovery\.unknown-question/)
    const option = copy()
    const roles = sectionIn(option, 'roles').questions[0]
    roles.options[0].id = 'unknown-role'
    expect(() => applyLiveQuestions(master, option)).toThrow(/roles\.owners\.unknown-role/)
    const changed = master.split('GOVERNANCE_BUCKETS').join('CONTROLS')
    expect(changed).not.toBe(master)
    expect(() => applyLiveQuestions(changed, seed)).toThrow(/GOVERNANCE_BUCKETS/)
  })

  test('the code-controlled list only names keys the bank has', () => {
    for (const { section, question, option, reason } of CODE_CONTROLLED) {
      const q = sectionIn(seed, section).questions.find((x) => x.id === question)
      expect(q).toBeDefined()
      if (option) expect(q.options.map((o) => o.id)).toContain(option)
      expect(reason).toBeTruthy()
    }
  })
})
