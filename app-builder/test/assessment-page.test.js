jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const vm = require('vm')
const { storedIn } = require('./fixtures/features')
const { withDb } = require('../actions/lib/db')
const { fakeClient } = require('./fixtures/fake-settings-db')
const { CONFIG, environments, hasFeature } = require('../environments')
const questions = require('../actions/lib/questions')
const fs = require('fs')
const path = require('path')
const { insertLive, liveData } = require('../actions/lib/live-questions')
const page = require('../actions/assessment-page').main
const download = require('../actions/assessment-download').main

const LIVE_NS = environments().find((e) => hasFeature(e.org, 'content-mcp')).namespace
const OTHER_NS = environments().find((e) => !hasFeature(e.org, 'content-mcp')).namespace
const HTML = `<!doctype html>\n<script>const API_HOST_OUTSIDE_APP_BUILDER='https://x.example'; const LIVE = /*live-questions-data*/null/*end-live-questions-data*/;</script>`

const row = (questionId, order, over = {}) => ({
  assessment: storedIn('self-guided'), questionId, section: 'discovery', sectionTitle: 'Start', sectionOrder: 1, order, title: `Q ${questionId}`,
  display: 'chips-single', options: [{ id: 'a', label: 'A' }], updatedBy: 'someone@example.com', ...over
})
/** The object a browser would get from the page's script. */
const injected = (html) => vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1] + ';LIVE')

let rows
let error
beforeEach(() => {
  process.env.__OW_NAMESPACE = LIVE_NS
  questions.forget('self-guided')
  questions.forget('facilitator-led')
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

describe('time limits', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['performance'] }))
  afterEach(() => jest.useRealTimers())

  test.each([['page', () => page({ assessment: 'self-guided' })], ['download', () => download({ form: 'self-guided' })]])('a database that never answers does not hold up the %s', async (name, open) => {
    withDb.mockReturnValue(new Promise(() => {}))
    const res = open()
    await jest.advanceTimersByTimeAsync(5000)
    expect(injected((await res).body)).toBeNull()
    expect((await res).statusCode).toBe(200)
  })

  test('the read of the static page is given up too', async () => {
    const limit = jest.spyOn(AbortSignal, 'timeout')
    await page({ assessment: 'self-guided' })
    expect(global.fetch.mock.calls[0][1].signal).toBe(limit.mock.results[0].value)
    limit.mockRestore()
    global.fetch.mockRejectedValue(new DOMException('timed out', 'TimeoutError'))
    expect((await page({ assessment: 'self-guided' })).statusCode).toBe(502)
  })
})

test('the size limit counts the page as JSON text', async () => {
  const lines = '\n'.repeat(600000) // 0.6 MB, and 1.2 MB as JSON
  global.fetch = jest.fn(async () => ({ ok: true, text: async () => HTML + lines }))
  const res = await page({ assessment: 'self-guided' })
  expect(injected(res.body)).toBeNull()
  expect(String(error.mock.calls[0][1])).toMatch(/larger than/)
})

describe('pages as the deploy builds them', () => {
  // Parcel prints inline scripts again, with its own spacing
  const reformat = (html) => html.replace(/^<!doctype html>\s*/i, '<!DOCTYPE html>')
    .replace('/*live-questions-data*/null/*end-live-questions-data*/', '/*live-questions-data*/ null /*end-live-questions-data*/')
    .replace("get('view') === 'executive'", 'get("view")\n === "executive"')
    .replace(/const API_HOST_OUTSIDE_APP_BUILDER=/, 'const API_HOST_OUTSIDE_APP_BUILDER = ')
  const built = (file) => reformat(fs.readFileSync(path.join(__dirname, '..', 'web-src', file), 'utf8'))

  test.each([['facilitator.html', ['content-mcp']], ['facilitator-attendees.html', ['content-mcp', 'facilitator-attendees']]])('they get the questions, the version note, the API host and the view: %s', async (file, features) => {
    const config = jest.replaceProperty(CONFIG.orgs.marketing, 'features', features)
    global.fetch = jest.fn(async () => ({ ok: true, text: async () => built(file) }))
    rows = [row('focus', 1, { assessment: 'facilitator-led' })]
    const res = await download({ form: 'facilitator', view: 'executive' })
    config.restore()
    expect(global.fetch.mock.calls[0][0]).toMatch(new RegExp(`/${file}$`))
    expect(error).not.toHaveBeenCalled()
    expect(res.body).toMatch(/^<!DOCTYPE html>\n<!-- assessment content: facilitator-led, version [0-9a-f]{16}/)
    expect(res.body).toMatch(/const LIVE=\{"v":1/)
    expect(res.body).toContain("(new URLSearchParams(location.search).get('view') || 'executive') === 'executive'")
  })

  test('the deploy stops when a page lost a place the actions need', () => {
    const { problems } = require('../scripts/check-built-pages')
    const { builtPages } = require('../actions/lib/assessment-pages')
    const files = Object.fromEntries([...builtPages().map((p) => p.file), 'standard-assessment.html'].map((file) => [file, built(file)]))
    const exists = jest.spyOn(fs, 'existsSync').mockReturnValue(true)
    const read = jest.spyOn(fs, 'readFileSync').mockImplementation((file) => files[path.basename(file)])
    const fine = problems('dist')
    const good = files['self-guided.html']
    files['self-guided.html'] = good.replace(/\/\*(end-)?live-questions-data\*\//g, '')
    const broken = problems('dist')
    files['self-guided.html'] = good + `<!--${'x'.repeat(600000)}-->`
    const full = problems('dist')
    // the largest page still needs 100 KB for questions people add
    const { MAX_BYTES } = require('../actions/lib/live-questions')
    const bytes = (html) => Buffer.byteLength(JSON.stringify(html))
    files['self-guided.html'] = good + 'x'.repeat(MAX_BYTES - bytes(good) - 90 * 1000)
    const tight = problems('dist')
    files['self-guided.html'] = good + 'x'.repeat(MAX_BYTES - bytes(good) - 110 * 1000)
    const roomy = problems('dist')
    exists.mockRestore()
    read.mockRestore()
    expect(tight).toEqual(full)
    expect(roomy).toEqual([])
    expect(fine).toEqual([])
    expect(broken).toEqual(['self-guided.html: the page has no place for live questions'])
    expect(full).toEqual(['self-guided.html: the page with its questions is larger than a web action can return'])
  })

  test('the pages with every question are deployed as we built them, so that added questions fit', () => {
    const exists = jest.spyOn(fs, 'existsSync').mockReturnValue(true)
    const copy = jest.spyOn(fs, 'copyFileSync').mockImplementation(() => {})
    require('../scripts/check-built-pages').keepAsIs('dist')
    const copied = copy.mock.calls
    exists.mockRestore()
    copy.mockRestore()
    expect(copied).toEqual(['self-guided-shared.html', 'facilitator-attendees.html', 'standard-assessment.html'].map((file) => [path.join(__dirname, '..', 'web-src', file), path.join('dist', file)]))
  })
})

test('refusals, and only known values of the pages\' own parameters', async () => {
  expect((await page({ assessment: 'nope' })).statusCode).toBe(400)
  expect((await page({ assessment: '__proto__' })).statusCode).toBe(400)
  expect((await page({})).statusCode).toBe(400)
  const { pageParams } = require('../actions/lib/assessment-pages')
  expect(pageParams({ view: 'executive', version: '"><b>', mode: ['expert'], wrapupTest: 'x', clientSecret: 'hidden' })).toEqual({ view: 'executive' })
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

// in an org that doesn't have the page with attendees; elsewhere that one takes its place
describe('the facilitator page', () => {
  let config
  const feedback = require('../scripts/facilitator-feedback-questions.json').questions
  const ownerRoles = require('../scripts/owner-role-options.json').options
  const VIEW_LINE = "const VIEW_PROFILE = new URLSearchParams(location.search).get('view') === 'executive' ? 'executive' : 'practitioner';"
  const led = (questionId, order, over) => row(questionId, order, { assessment: 'facilitator-led', ...over })
  const bank = (options, more = []) => [led('first', 1), led('stage', 0, { section: 'identity', sectionOrder: 2 }), led('status', 0, { section: 'governance', sectionOrder: 3 }),
    led('owners', 0, { section: 'roles', sectionOrder: 4, options }), ...more]
  const analyst = { id: 'analyst', label: 'Analyst' }
  const versionOf = async (params = {}) => injected((await page({ assessment: 'facilitator', ...params })).body)

  beforeEach(() => {
    config = jest.replaceProperty(CONFIG.orgs.marketing, 'features', ['content-mcp'])
    global.fetch = jest.fn(async () => ({ ok: true, text: async () => `${HTML}<script>${VIEW_LINE}</script>` }))
    rows = bank([analyst])
  })
  afterEach(() => config.restore())

  test('leaves out what belongs to the attendees page, and shows what people added', async () => {
    const plain = await versionOf()
    questions.forget('facilitator-led')
    rows = bank([analyst, ...ownerRoles], feedback.map((q, i) => led(q.questionId, 100 + i, { section: q.section, title: 'Edited', retired: i === 0 })))
    const both = await versionOf()
    expect(both.sections).toEqual(plain.sections)
    expect(both.retired).toEqual([])
    expect(both.version).toBe(plain.version)

    questions.forget('facilitator-led')
    rows.push(led('added', 200, { section: 'governance', sectionOrder: 3 }))
    rows[3].options.push({ id: 'added-role', label: 'Added role' })
    const added = await versionOf()
    const keys = (id) => added.sections.find((x) => x.section === id).questions
    expect(keys('roles')[0].options.map((o) => o.key)).toEqual(['analyst', 'added-role'])
    expect(keys('governance').map((q) => q.question)).toEqual(['status', 'added'])
  })

  test('is one page for both views, and never repeats the parameter', async () => {
    const bodies = []
    for (const view of ['executive', 'practitioner', '<script>x']) bodies.push((await page({ assessment: 'facilitator', view })).body.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, ''))
    expect(new Set(bodies).size).toBe(1)
    expect(bodies[0]).toContain(VIEW_LINE)
  })

  test('a download opens in the executive view when asked for, else as before', async () => {
    const view = (html, search) => vm.runInNewContext(`${html.match(/const VIEW_PROFILE = .*;/)[0]}VIEW_PROFILE`, { URLSearchParams, location: { search } })
    const executive = await download({ form: 'facilitator', view: 'executive' })
    expect(executive.headers['Content-Disposition']).toBe('attachment; filename="aa-to-cja-facilitator-executive.html"')
    expect(view(executive.body, '')).toBe('executive')
    expect(view(executive.body, '?view=practitioner')).toBe('practitioner')
    for (const other of ['practitioner', '<script>x']) {
      const res = await download({ form: 'facilitator', view: other })
      expect(res.headers['Content-Disposition']).toBe('attachment; filename="aa-to-cja-facilitator.html"')
      expect(view(res.body, '')).toBe('practitioner')
    }
    process.env.__OW_NAMESPACE = OTHER_NS
    expect((await download({ form: 'facilitator', view: 'executive' })).body).toContain(VIEW_LINE)
  })
})

describe('the AEM Sites page', () => {
  const VIEW_LINE = "const VIEW_PROFILE = new URLSearchParams(location.search).get('view') === 'executive' ? 'executive' : 'practitioner';"
  beforeEach(() => {
    questions.forget('aem-sites')
    global.fetch = jest.fn(async () => ({ ok: true, text: async () => `${HTML}<script>${VIEW_LINE}</script>` }))
    rows = [row('q0-1', 1, { assessment: 'aem-sites', section: 'estate', title: 'Reworded', options: [], display: 'text' }), row('other', 1)]
  })

  test('has its own bank\'s questions, and reads the view itself', async () => {
    const res = await page({ assessment: 'aem-facilitator', view: 'executive' })
    const live = injected(res.body)
    expect(live.assessment).toBe('aem-sites')
    expect(live.sections).toMatchObject([{ section: 'estate', questions: [{ question: 'q0-1', text: 'Reworded', display: 'text' }] }])
    expect(res.body).toContain(VIEW_LINE)
    expect(global.fetch.mock.calls[0][0]).toBe(`https://${LIVE_NS}.adobeio-static.net/aem-facilitator.html`)
  })

  test('a download has them too, in the view asked for', async () => {
    const res = await download({ form: 'aem-facilitator', view: 'executive' })
    expect(res.headers['Content-Disposition']).toBe('attachment; filename="aem-sites-facilitator-executive.html"')
    expect(injected(res.body).sections[0].questions[0].text).toBe('Reworded')
    expect(res.body).toContain("|| 'executive') === 'executive'")
  })

  test('without the database it keeps its built-in questions and is not cached', async () => {
    withDb.mockRejectedValue(new Error('down'))
    const res = await page({ assessment: 'aem-facilitator' })
    expect(injected(res.body)).toBeNull()
    expect(res.headers['Cache-Control']).toBe('no-store')
  })

  test('the old org has no live page, and its download is the static page', async () => {
    process.env.__OW_NAMESPACE = OTHER_NS
    expect((await page({ assessment: 'aem-facilitator' })).statusCode).toBe(404)
    const res = await download({ form: 'aem-facilitator', view: 'executive' })
    expect(res.body).toBe(`${HTML}<script>${VIEW_LINE}</script>`.replace('https://x.example', `https://${OTHER_NS}.adobeio-static.net`))
    expect(res.headers['Content-Disposition']).toBe('attachment; filename="aem-sites-facilitator.html"')
    expect(withDb).not.toHaveBeenCalled()
  })
})

describe('the facilitator page with attendees', () => {
  const VIEW_LINE = "const VIEW_PROFILE = new URLSearchParams(location.search).get('view') === 'executive' ? 'executive' : 'practitioner';"
  const role = require('../scripts/owner-role-options.json')
  const ROLE = role.options[0]
  beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: true, text: async () => `${HTML}<script>${VIEW_LINE}</script>` }))
    const led = (...args) => row(args[0], args[1], { assessment: 'facilitator-led', ...args[2] })
    rows = [
      led('focus', 1, { title: 'Reworded </script>' }), led('business-segment', 2),
      led(role.questionId, 1, { section: 'roles', sectionOrder: 2, options: [{ id: ROLE.id, label: ROLE.label }] })
    ]
  })

  test('has its own questions and role options', async () => {
    const res = await page({ assessment: 'facilitator-attendees', view: 'executive' })
    const [discovery, roles] = injected(res.body).sections
    expect(discovery.questions.map((q) => q.question)).toEqual(['focus', 'business-segment'])
    expect(discovery.questions[0].text).toBe('Reworded </script>')
    expect(roles.questions[0].options.map((o) => o.key)).toEqual([ROLE.id])
    expect(global.fetch.mock.calls[0][0]).toBe(`https://${LIVE_NS}.adobeio-static.net/facilitator-attendees.html`)
  })

  test('takes the place of the plain facilitator page, which doesn\'t know all these questions, in both views and as a download', async () => {
    for (const view of ['executive', 'practitioner', undefined]) {
      const [plain, own] = [await page({ assessment: 'facilitator', view }), await page({ assessment: 'facilitator-attendees', view })]
      expect(injected(plain.body).sections).toEqual(injected(own.body).sections)
      expect(injected(plain.body).sections[0].questions.map((q) => q.question)).toContain('business-segment')
    }
    const file = await download({ form: 'facilitator', view: 'executive' })
    expect(file.headers['Content-Disposition']).toBe('attachment; filename="aa-to-cja-facilitator-attendees-executive.html"')
    for (const [url] of global.fetch.mock.calls) expect(url).toMatch(/\/facilitator-attendees\.html$/)
  })

  test('a download has them too, in the view asked for', async () => {
    const res = await download({ form: 'facilitator-attendees', view: 'executive' })
    expect(res.headers['Content-Disposition']).toBe('attachment; filename="aa-to-cja-facilitator-attendees-executive.html"')
    expect(injected(res.body).sections[0].questions).toHaveLength(2)
    expect(res.body).toContain("|| 'executive') === 'executive'")
  })

  test('without the database it keeps its built-in questions and is not cached', async () => {
    withDb.mockRejectedValue(new Error('down'))
    const res = await page({ assessment: 'facilitator-attendees' })
    expect(res.statusCode).toBe(200)
    expect(injected(res.body)).toBeNull()
    expect(res.headers['Cache-Control']).toBe('no-store')
  })

  test('the old org has neither the page nor the download', async () => {
    process.env.__OW_NAMESPACE = OTHER_NS
    expect((await page({ assessment: 'facilitator-attendees' })).statusCode).toBe(404)
    expect((await download({ form: 'facilitator-attendees' })).statusCode).toBe(404)
    expect(withDb).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('where the audiences share one set of questions', () => {
  let config
  beforeEach(() => {
    config = jest.replaceProperty(CONFIG.orgs.marketing, 'features', [...new Set([...CONFIG.orgs.marketing.features, 'shared-questions'])])
    rows = [row('focus', 1, { assessment: 'self-guided' }), row('focus', 1, { assessment: 'facilitator-led', title: 'The shared one' }), row('business-segment', 2, { assessment: 'facilitator-led' })]
  })
  afterEach(() => config.restore())
  const asked = () => global.fetch.mock.calls.map(([url]) => url.split('/').pop())

  test('self-guided is the page with every question, on the page and in the download, and still self-guided', async () => {
    const res = await page({ assessment: 'self-guided' })
    const file = await download({ form: 'self-guided' })
    expect(asked()).toEqual(['self-guided-shared.html', 'self-guided-shared.html'])
    for (const { body } of [res, file]) {
      expect(injected(body)).toMatchObject({ assessment: 'self-guided' })
      expect(injected(body).sections[0].questions.map((q) => q.text)).toEqual(['The shared one', 'Q business-segment'])
    }
    expect(file.headers['Content-Disposition']).toBe('attachment; filename="aa-to-cja-self-guided.html"')
  })

  test('a link to the plain facilitator page opens the one with every question', async () => {
    const res = await page({ assessment: 'facilitator' })
    expect(asked()).toEqual(['facilitator-attendees.html'])
    expect(injected(res.body).sections[0].questions.map((q) => q.question)).toEqual(['focus', 'business-segment'])
  })

  test('the other org keeps its own self-guided page', async () => {
    process.env.__OW_NAMESPACE = OTHER_NS
    await download({ form: 'self-guided' })
    expect(asked()).toEqual(['self-guided.html'])
    expect(withDb).not.toHaveBeenCalled()
  })
})

test('without shared questions self-guided is the page it was', async () => {
  const config = jest.replaceProperty(CONFIG.orgs.marketing, 'features', CONFIG.orgs.marketing.features.filter((f) => f !== 'shared-questions'))
  await page({ assessment: 'self-guided' })
  config.restore()
  expect(global.fetch.mock.calls[0][0]).toMatch(/\/self-guided\.html$/)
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
  const { applyLiveQuestions, liveSeed, aemSeed, attendeesSeed, selfGuided, facilitator, aemFacilitator, facilitatorAttendees, MASTER, AEM_MASTER, ATTENDEES_MASTER, SNIPPET } = require('../scripts/build-pages')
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

  test('the build fails for a question or option of the page that the bank does not have', () => {
    const lacks = (change) => { const bank = copy(); change(bank); return () => applyLiveQuestions(master, bank) }
    expect(lacks((b) => { const s = sectionIn(b, 'discovery'); s.questions = s.questions.filter((q) => q.id !== 'pain') })).toThrow(/would not be saved:\n {2}- question discovery\.pain/)
    expect(lacks((b) => sectionIn(b, 'discovery').questions.find((q) => q.id === 'pain').options.pop())).toThrow(/option ".+" of discovery\.pain/)
    expect(lacks((b) => sectionIn(b, 'roles').questions[0].options.pop())).toThrow(/option roles\.owners\./)
    expect(lacks((b) => sectionIn(b, 'identity').questions[1].options.pop())).toThrow(/option identity\.identity-target\./)
    for (const id of ['strategy-model', 'strategy-ai']) {
      const several = master.replace(new RegExp(`(id:"${id}"[^{}]*?)single:true`), '$1single:false')
      expect(several).not.toBe(master)
      expect(() => applyLiveQuestions(several, seed)).toThrow(new RegExp(`the question bank allows one[^]*strategy-adoption\\.${id}`))
    }
  })

  test('where the wording differs, the page is told its own, so the bank\'s is shown', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const bank = copy()
    const pain = sectionIn(bank, 'discovery').questions.find((q) => q.id === 'pain')
    const was = pain.title
    pain.title = 'Bank wording'
    sectionIn(bank, 'discovery').questions.find((q) => q.id === 'focus').title = 'Bank focus'
    const role = sectionIn(bank, 'roles').questions[0].options[0]
    const roleWas = role.label
    role.label = 'Bank role'
    const html = applyLiveQuestions(master, bank)
    const base = JSON.parse(html.match(/\nconst BASELINE=(.*);\n/)[1])
    const at = (section, question) => base.sections.find((s) => s.section === section).questions.find((q) => q.question === question)
    expect(at('discovery', 'pain').text).toBe(was)
    expect(at('discovery', 'focus').text).toBe('')
    expect(at('roles', 'owners').options[0].label).toBe(roleWas)
    expect(warn.mock.calls[0][0]).toMatch(/discovery\.focus, discovery\.pain, roles\.owners\./)
    warn.mockRestore()
  })

  describe('of AEM Sites', () => {
    const aemMaster = fs.readFileSync(AEM_MASTER, 'utf8')
    const wrapUp = fs.readFileSync(SNIPPET, 'utf8')
    const build = (change = () => {}, html = aemMaster) => { const bank = aemSeed(); change(bank); return () => aemFacilitator(html, wrapUp, undefined, bank) }
    const ask = (bank, section, id) => bank[section].data.questions.find((q) => q.id === id)
    const swap = (from, to) => { expect(aemMaster).toContain(from); return aemMaster.replace(from, to) }
    let warn
    beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}) })
    afterEach(() => warn.mockRestore())

    test('they match, and different wording is noted while the page keeps its own', () => {
      expect(build()).not.toThrow()
      expect(warn.mock.calls[0][0]).toMatch(/for cloud-readiness\.q3-11\. The page keeps its own/)
    })

    test.each([
      ['a question only the bank has', (b) => { b.estate.data.questions.push({ id: 'q0-99', title: 'New', options: [] }) }, /no match on the page for:[^]*estate\.q0-99/],
      ['a question only the page has', (b) => { b.estate.data.questions.splice(1, 1) }, /would not be saved:[^]*question estate\.q0-2/],
      ['an option only the bank has', (b) => { ask(b, 'estate', 'q0-3').options.push({ id: 'x', label: 'Version 9' }) }, /no match on the page for:[^]*estate\.q0-3\.x/],
      ['an option only the page has', (b) => { ask(b, 'estate', 'q0-3').options.pop() }, /option ".+" of estate\.q0-3/],
      ['a page that accepts several answers where the bank allows one', (b) => { ask(b, 'estate', 'q0-10').display = 'chips-single' }, /the question bank allows one[^]*estate\.q0-10/],
      ['a version', (b) => { ask(b, 'business-drivers', 'q1-version').options.pop() }, /version "Underused"/],
      ['a mark', (b) => { ask(b, 'estate', 'flags-0').options.pop() }, /"Needs another owner" mark of estate\.q0-/],
      ['a name field', (b) => { const { data } = b['team-operations']; data.questions = data.questions.filter((q) => q.id !== 'q8-1-name') }, /name field of team-operations\.q8-1/]
    ])('the build stops for %s', (name, change, message) => {
      expect(build(change)).toThrow(message)
    })

    test('the build stops when a signal looks for an answer that is gone, or the page lost a function', () => {
      expect(build(undefined, swap('"2.1 Heavily customized"', '"2.1 Heavily changed"'))).toThrow(/2\.1 Heavily changed/)
      expect(build(undefined, swap('function discPromptById(', 'function promptById('))).toThrow(/function discPromptById/)
    })

    test('a master with Windows line endings gives the same page', () => {
      expect(build(undefined, aemMaster.replace(/\n/g, '\r\n'))().html).toBe(build()().html)
    })
  })

  describe('of the facilitator page with attendees', () => {
    const attendeesMaster = fs.readFileSync(ATTENDEES_MASTER, 'utf8')
    const wrapUp = fs.readFileSync(SNIPPET, 'utf8')
    const build = (change = () => {}, html = attendeesMaster) => { const bank = attendeesSeed(); change(bank); return () => facilitatorAttendees(html, wrapUp, undefined, bank) }
    const ask = (bank, section, id) => sectionIn(bank, section).questions.find((q) => q.id === id)
    const swap = (from, to) => { expect(attendeesMaster).toContain(from); return attendeesMaster.replace(from, to) }
    beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => {}) })
    afterEach(() => console.warn.mockRestore())

    test('they match, and building the result again changes nothing', () => {
      const { html } = build()()
      expect(build(undefined, html)().html).toBe(html)
      expect(build(undefined, attendeesMaster.replace(/\n/g, '\r\n'))().html).toBe(html)
    })

    test.each([
      ['a feedback question only the bank has', (b) => { sectionIn(b, 'roles').questions.push({ id: 'budget-new', display: 'chips-single', title: 'New', options: [] }) }, undefined, /roles\.budget-new/],
      ['a feedback question only the page has', (b) => { const s = sectionIn(b, 'roles'); s.questions = s.questions.filter((q) => q.id !== 'budget-timing') }, undefined, /would not be saved:[^]*question budget-timing/],
      ['an option only the bank has', (b) => { ask(b, 'identity', 'tp-activation').options.push({ id: 'x', label: 'Carrier pigeon' }) }, undefined, /identity\.tp-activation\.x/],
      ['an option only the page has', undefined, () => swap('"Paid media or DSPs",', '"Paid media or DSPs","Carrier pigeon",'), /Carrier pigeon/],
      ['a new answer for one industry or type only', undefined, () => swap('"A leadership mandate"', '"A leader who insists"'), /A leader who insists/]
    ])('the build stops for %s', (name, change, html, message) => {
      expect(build(change, html && html())).toThrow(message)
    })
  })

  test('a master with Windows line endings gives the same pages', () => {
    const wrapUp = fs.readFileSync(SNIPPET, 'utf8')
    const windows = master.replace(/\n/g, '\r\n')
    expect(selfGuided(windows, wrapUp).html).toBe(selfGuided(master, wrapUp).html)
    expect(facilitator(windows, wrapUp).html).toBe(facilitator(master, wrapUp).html)
  })

  test('the code-controlled reasons read as the end of a sentence for people who are not developers', () => {
    for (const { reason } of CODE_CONTROLLED) {
      expect(reason).toMatch(/^[a-z].*\.$/)
      expect(reason).not.toMatch(/swipe|written in the page|container|drop zone|mapping card|built-in|\bflow|banner|zones|filters/i)
    }
  })

  test('the code-controlled list only names keys the bank has', () => {
    const banks = { 'self-guided': seed, 'facilitator-led': attendeesSeed(), 'aem-sites': aemSeed() }
    for (const { assessment, section, question, option, reason } of CODE_CONTROLLED) {
      const q = sectionIn(banks[assessment], section).questions.find((x) => x.id === question)
      expect(q).toBeDefined()
      if (option) expect(q.options.map((o) => o.id)).toContain(option)
      expect(reason).toBeTruthy()
    }
  })
})
