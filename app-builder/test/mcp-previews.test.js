jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const mockInvoke = jest.fn()
jest.mock('openwhisk', () => () => ({ actions: { invoke: (...args) => mockInvoke(...args) } }))
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { withDb } = require('../actions/lib/db')
const ai = require('../actions/lib/ai')
const settings = require('../actions/lib/settings')
const bank = require('../actions/lib/questions')
const guideTests = require('../actions/lib/guide-tests')
const analysis = require('../actions/ai-analysis')
const { sampleResponse } = require('../actions/lib/sample-answers')
const { validateStructured } = require('../actions/guided-discovery/schema')
const { ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')
const { COLLECTIONS } = require('../scripts/copy-data')
const { plan } = require('../scripts/seed-questions')
const FEEDBACK = require('../scripts/facilitator-feedback-questions.json')
const { main } = require('../actions/mcp')
const { guideLink } = require('../actions/mcp/previews')
const { fakeDb, lagging } = require('./fixtures/versions-db')
const { SECRET, contentData } = require('./fixtures/content-db')
const { SHARED, storedIn } = require('./fixtures/features')
const { environments, hasFeature } = require('../environments')
const { formsOf } = require('../actions/mcp/page-preview')
const { PREVIEW_OFFER } = require('../actions/mcp/drafts')

const [ADA, BEN] = ['ada@example.com', 'ben@example.com']
const SG = 'self-guided'
const DAY = 24 * 60 * 60 * 1000
const START = Date.parse('2026-06-10T10:00:00.000Z')
const PAGE = '<!doctype html><html><body onload="x()"><h1>Guide & "more"</h1></body></html>'
const withMcp = environments().find((e) => hasFeature(e.org, 'content-mcp')).namespace
const without = environments().find((e) => !hasFeature(e.org, 'content-mcp')).namespace

const saved = { ns: process.env.__OW_NAMESPACE, fetch: global.fetch }
let db
let email
let sub
let claude

const open = (data) => {
  db = fakeDb(data)
  withDb.mockReset().mockImplementation((params, fn) => fn(db.client))
}
beforeEach(() => {
  jest.useFakeTimers({ now: START, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
  const data = contentData(ADA)
  data.app_settings[0].people.push({ email: BEN })
  open(data)
  email = ADA
  sub = null
  ADMIN_ASSESSMENT_IDS.forEach((id) => bank.forget(id))
  mockInvoke.mockReset().mockResolvedValue({ activationId: 'a' })
  process.env.__OW_NAMESPACE = withMcp
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ sub: sub || `${email}-id`, name: email, email }) }))
  jest.spyOn(settings, 'hasKey').mockReturnValue(true)
  jest.spyOn(settings, 'decrypt').mockReturnValue('the-key')
  claude = jest.spyOn(ai, 'analyzeWithRetry').mockResolvedValue({ text: '{"headline":"Written by Claude"}', model: 'm', stopReason: 'end_turn', usage: {}, attempts: 1 })
  for (const how of ['log', 'error']) jest.spyOn(console, how).mockImplementation(() => {})
})
afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
  if (saved.ns === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = saved.ns
  global.fetch = saved.fetch
})

const PARAMS = { clientSecret: 'client-secret' }
async function call (name, args = {}, isError = false) {
  const r = await main({
    ...PARAMS,
    __ow_method: 'post',
    __ow_path: '',
    __ow_headers: { authorization: `Bearer ${email}` },
    __ow_body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  const reply = r.body.result
  expect({ text: reply.content[0].text, isError: Boolean(reply.isError) }).toMatchObject({ isError })
  expect(reply.content[0].text).not.toMatch(/—|github|database|undefined|client-secret|the-key|PRIVATE-MARKER/i)
  return reply.content[0].text
}
const no = (name, args) => call(name, args, true)
const pathIn = (text) => /\((https:\/\/[^)]+)\)/.exec(text)[1].replace(/^.*?(?=\/previews\/)/, '')
const get = (path, params = PARAMS) => main({ ...params, __ow_method: 'get', __ow_path: path, __ow_headers: {} })
const testIn = (text) => /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(text)[0]
const tests = () => db.list('content_tests').filter((d) => d.test === true)
const run = (id) => analysis.main({ analysisId: id, test: true, aiKeyPrivate: 'private' })
const fail = (status) => claude.mockRejectedValueOnce(Object.assign(new Error('Bedrock said something'), status ? { status } : {}))
const start = async (assessment = SG) => testIn(await call('start_test_guide', { assessment }))
const MINUTE = 60 * 1000
const setLive = (key, text) => { db.data.get('app_settings').find((d) => d.key === key).text = text }
const framed = (body) => /srcdoc="([^"]*)"/.exec(body)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const draft = (assessment, text) => call('update_template', { assessment, applies_to: 'shared', text })

describe('made-up answers', () => {
  const seeds = contentData(ADA).assessment_questions
  const feedback = plan(FEEDBACK, '2026-03-01T10:00:00.000Z')
  test.each([
    ...ADMIN_ASSESSMENT_IDS.map((id) => [id, id, seeds.filter((q) => q.assessment === id)]),
    ['facilitator-led with the feedback questions', 'facilitator-led', [...seeds.filter((q) => q.assessment === 'facilitator-led'), ...feedback]]
  ])('are valid, scored and always the same: %s', (_, assessment, docs) => {
    const { sections, response } = sampleResponse(assessment, docs, '2026-01-01T00:00:00.000Z')
    for (const [id, { data }] of sections) {
      expect(validateStructured(id, { answers: response.sections[id].answers }, { questions: data.questions }).errors || {}).toEqual({})
      expect(Object.keys(response.sections[id].answers).length).toBeGreaterThan(0)
    }
    expect(response.result.matchedCapabilities.length).toBeGreaterThan(1)
    expect(sampleResponse(assessment, [...docs].reverse(), '2026-01-01T00:00:00.000Z').response).toEqual(response)
  })

  test('leave out retired questions and work for questions that refer to each other or to nothing', () => {
    const q = (questionId, more) => ({ assessment: SG, questionId, section: 'one', sectionTitle: 'One', sectionOrder: 0, order: 0, title: questionId, ...more })
    const { response } = sampleResponse(SG, [
      q('gone', { display: 'text', retired: true }), q('open', { display: 'text' }), q('empty', { display: 'chips-multi', options: [] }),
      q('a', { display: 'per-item', itemsFrom: 'nowhere', choices: [{ id: 'x' }] }),
      q('b', { display: 'chips-single', upgradeFrom: 'b', options: [{ id: 'not-sure' }] })
    ], 'now')
    expect(response.sections.one.answers).toEqual({ open: ['Made-up answer for a test: open'], b: ['not-sure'] })
  })
})

describe('template preview', () => {
  test('shows the live template, then the draft, filled without Claude and marked as a sample', async () => {
    const text = await call('show_template_preview', { assessment: SG })
    expect(text).toContain('live template')
    const page = await get(pathIn(text))
    expect(page.statusCode).toBe(200)
    expect(page.body).toMatch(/<h1>Sample: wrap-up template/)
    expect(page.body).toContain('Example Company')
    expect(page.body.match(/ sandbox="[^"]*"/g)).toEqual([' sandbox="allow-scripts allow-modals"'])
    expect(page.headers).toMatchObject({
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    })

    await draft(SG, '<!doctype html><html><body>{{headline}}<img src="x" onerror="top.x()"></body></html>')
    const mine = await call('show_template_preview', { assessment: SG })
    expect(mine).toContain('the draft by you')
    const changed = await get(pathIn(mine))
    expect(changed.body).toContain('<h1>Draft, with sample text')
    expect(changed.body).toContain('Sample headline')
    expect(changed.body).not.toContain('onerror="top') // only inside the frame's attribute, with its quotes escaped
    expect(await call('show_template_preview', { assessment: SG, which: 'live' })).toContain('live template')
    expect(claude).not.toHaveBeenCalled()
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  test('a draft link stops working when the draft changes', async () => {
    await draft(SG, 'First {{headline}}')
    const path = pathIn(await call('show_template_preview', { assessment: SG }))
    expect((await get(path)).body).toContain('<pre>First Sample headline</pre>')
    const stale = db.list('content_versions').find((d) => String(d._id).startsWith('draft:'))
    await db.client.collection('content_versions').updateOne({ _id: stale._id }, { $set: { revision: 99 } })
    expect((await get(path)).statusCode).toBe(400)
  })

  test('says so when there is no template or no draft', async () => {
    expect(await no('show_template_preview', { assessment: 'aem-sites' })).toContain('has no template')
    expect(await no('show_template_preview', { assessment: SG, which: 'draft' })).toContain('no draft')
  })

  test('says when the draft was made from an older version than what is live now', async () => {
    await draft(SG, 'First {{headline}}')
    expect(await call('show_template_preview', { assessment: SG })).not.toContain('older version')
    setLive('template', 'Newer {{headline}}')
    expect(await call('show_template_preview', { assessment: SG })).toMatch(/Careful: the live .*template.* changed since[^]*older version/)
    expect(await call('show_template_preview', { assessment: SG, which: 'live' })).not.toContain('older version')
  })

  test('a signature for a question download doesn\'t open a preview', async () => {
    const [, , kind, ref, expires, signature] = pathIn(await call('show_template_preview', { assessment: SG })).split('/')
    const signed = (label) => {
      const key = Buffer.from(crypto.hkdfSync('sha256', PARAMS.clientSecret, withMcp, label, 32))
      return crypto.createHmac('sha256', key).update(`${withMcp}\n${kind}\n${ref}\n${expires}`).digest('base64url')
    }
    expect(signed('guided-discovery mcp previews v1')).toBe(signature)
    expect((await get(`/previews/${kind}/${ref}/${expires}/${signed('guided-discovery mcp question downloads v1')}`)).statusCode).toBe(404)
  })

  test('links are signed for one thing, expire after 15 minutes and need the feature', async () => {
    const path = pathIn(await call('show_template_preview', { assessment: SG }))
    const [, , kind, ref, expires, signature] = path.split('/')
    for (const wrong of [
      `/previews/guide/${ref}/${expires}/${signature}`, `/previews/${kind}/facilitator-led.shared.live/${expires}/${signature}`,
      `/previews/${kind}/${ref}/${Number(expires) + 60}/${signature}`, `/previews/${kind}/${ref}/${expires}/${'A'.repeat(43)}`
    ]) expect((await get(wrong)).statusCode).toBe(404)
    expect((await get(path, { clientSecret: 'another' })).statusCode).toBe(404)
    process.env.__OW_NAMESPACE = without
    expect((await get(path)).statusCode).toBe(404)
    process.env.__OW_NAMESPACE = withMcp
    jest.setSystemTime(START + 15 * 60 * 1000 - 1000)
    expect((await get(path)).statusCode).toBe(200)
    jest.setSystemTime(START + 15 * 60 * 1000)
    expect((await get(path)).statusCode).toBe(400)
  })
})

describe('page preview', () => {
  const HOSTILE = 'Focus </script><script>window.HACK=1</script><!-- "\'`${window.HACK=1}\u2028end'
  const edit = (assessment = SG, title = 'Which focus is new?') => call('update_questions', { assessment, changes: [{ question: assessment === 'aem-sites' ? AEM_KEY : 'focus', title }] })
  const AEM_KEY = contentData(ADA).assessment_questions.find((q) => q.assessment === 'aem-sites' && q.options).questionId
  const linksIn = (text) => [...text.matchAll(/\((https:[^)]+)\)/g)].map((m) => m[1])
  const open = (link, params = PARAMS) => {
    const url = new URL(link)
    return main({ ...params, __ow_method: 'get', __ow_path: url.pathname.replace(/^.*?(?=\/previews\/)/, ''), __ow_query: url.search.slice(1), __ow_headers: {} })
  }
  const show = async (args = {}) => linksIn(await call('show_page_preview', { assessment: SG, ...args }))
  let pages
  beforeEach(() => {
    pages = (file) => fs.readFileSync(path.join(__dirname, '../web-src', file), 'utf8')
    const signIn = global.fetch
    global.fetch = jest.fn(async (url, options) => {
      const [, file] = /^https:\/\/[^/]+\.adobeio-static\.net\/([a-z-]+\.html)$/.exec(String(url)) || []
      return file ? { ok: true, status: 200, text: async () => pages(file) } : signIn(url, options)
    })
  })

  test.each(ADMIN_ASSESSMENT_IDS)('without a draft the links are to the live page: %s', async (assessment) => {
    const text = await call('show_page_preview', { assessment })
    expect(text).toContain('no draft questions')
    const forms = formsOf(assessment)
    expect(linksIn(text)).toHaveLength(forms.reduce((n, f) => n + (f.views.length || 1), 0))
    for (const { form } of forms) expect(text).toMatch(new RegExp(`/assessment-page\\?assessment=${form}[)&]`))
    expect(text).not.toContain('/previews/')
  })

  test.each(ADMIN_ASSESSMENT_IDS)('every page of an assessment shows the draft: %s', async (assessment) => {
    await edit(assessment, 'A drafted title')
    const text = await call('show_page_preview', { assessment })
    expect(text).toContain('the draft by you')
    const links = linksIn(text)
    expect(links).toHaveLength(formsOf(assessment).reduce((n, f) => n + (f.views.length || 1), 0))
    for (const link of links) {
      const page = await open(link)
      expect(page.statusCode).toBe(200)
      expect(page.body).toContain('A drafted title')
      expect(page.body).toMatch(/"preview":true/)
      expect(page.body).toContain('This is a preview of draft questions. No guide is made')
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(950000)
    }
  })

  test('lists the pages that this environment has, without the one that another page replaces', async () => {
    expect(formsOf('facilitator-led').map((f) => f.form)).toEqual(['facilitator-attendees'])
    expect(linksIn(await call('show_page_preview', { assessment: 'facilitator-led' }))).toHaveLength(2)
    process.env.__OW_NAMESPACE = without
    expect(formsOf('facilitator-led').map((f) => f.form)).toEqual(['facilitator'])
  })

  test('one view when asked, and no connection, form or origin for the page', async () => {
    await edit('facilitator-led')
    const links = await show({ assessment: 'facilitator-led', view: 'executive' })
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) expect(link).toMatch(/\?view=executive$/)
    const { headers } = await open(links[0])
    expect(headers).toMatchObject({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' })
    const policy = headers['Content-Security-Policy']
    expect(policy).toContain("default-src 'none'; script-src 'unsafe-inline';")
    expect(policy).toContain("form-action 'none'")
    expect(policy).not.toContain('connect-src')
    expect(policy.split('; ').pop()).toBe('sandbox allow-scripts allow-modals allow-downloads')
  })

  test('uses the own draft before someone else\'s, as a test guide does', async () => {
    await edit(SG, 'Written by Ada')
    email = BEN
    expect(await call('show_page_preview', { assessment: SG })).toContain('the draft by ada@example.com')
  })

  test('the link ends when the draft changes, is published or is discarded, or after 15 minutes', async () => {
    const codeOf = (text) => /draft:[^\s"]+/i.exec(text)?.[0] || /Draft code[^:]*: (\S+)/i.exec(text)[1]
    const ended = async (link, why) => {
      const page = await open(link)
      expect(page).toMatchObject({ statusCode: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
      expect(page.body).toMatch(why)
    }
    const first = await edit()
    const [changed] = await show()
    await call('update_questions', { assessment: SG, draft: codeOf(first), changes: [{ question: 'focus', title: 'Changed again' }] })
    await ended(changed, /changed after/)
    const [discarded] = await show()
    expect((await open(discarded)).statusCode).toBe(200)
    await call('discard_draft', { draft: codeOf(await call('show_draft', { assessment: SG, what: 'questions' })) })
    await ended(discarded, /published or discarded/)
    const again = await edit()
    await ended(discarded, /published or discarded/) // another draft, at the same revision
    const [published] = await show()
    await call('publish_draft', { draft: codeOf(again) })
    await ended(published, /published or discarded/)
    await edit(SG, 'One more')
    const [old] = await show()
    jest.setSystemTime(START + 15 * MINUTE)
    await ended(old, /expired/)
  })

  test('a link that was changed, signed with another key or opens another mode is not valid', async () => {
    await edit()
    const [link] = await show()
    const [, kind, ref, expires] = /\/previews\/([^/]+)\/([^/]+)\/(\d+)\//.exec(link)
    const signed = (label) => {
      const key = Buffer.from(crypto.hkdfSync('sha256', PARAMS.clientSecret, withMcp, label, 32))
      return link.replace(/[^/]+$/, crypto.createHmac('sha256', key).update(`${withMcp}\n${kind}\n${ref}\n${expires}`).digest('base64url'))
    }
    expect(signed('guided-discovery mcp page previews v1')).toBe(link)
    for (const wrong of [
      signed('guided-discovery mcp previews v1'), signed('guided-discovery mcp question downloads v1'),
      link.replace('/page/', '/template/'), link.replace('self-guided', 'facilitator'), link.replace(`/${expires}/`, `/${Number(expires) + 60}/`),
      `${link}?wrapupTest=${'1'.repeat(8)}-1111-1111-1111-${'1'.repeat(12)}`, `${link}?mode=expert`
    ]) expect(await open(wrong)).toMatchObject({ statusCode: 404 })
    expect((await main({ ...PARAMS, wrapupTest: 'x', __ow_method: 'get', __ow_path: pathIn(`(${link})`), __ow_headers: {} })).statusCode).toBe(404)
    process.env.__OW_NAMESPACE = without
    expect((await open(link)).statusCode).toBe(404)
  })

  test('hostile text in a draft stays text', async () => {
    await edit(SG, HOSTILE)
    const { body } = await open((await show())[0])
    const clean = pages(SHARED ? 'self-guided-shared.html' : 'self-guided.html')
    const count = (html, what) => html.split(what).length - 1
    expect(count(body, '<script>window.HACK')).toBe(0)
    expect(count(body, '\u2028')).toBe(count(clean, '\u2028'))
    const scripts = (html) => [...html.matchAll(/<script\b[^>]*>/g)].length
    expect(scripts(body)).toBe(scripts(clean) + 1) // the preview's own script; the questions go into one the page has
    expect(body).toContain('window.HACK=1') // it is there, as escaped data
  })

  test('a page that is too large or can\'t be loaded gives a plain page', async () => {
    await edit()
    const [link] = await show()
    const real = pages
    pages = (file) => real(file).replace('</body>', `<p>${'x'.repeat(700000)}</p></body>`)
    expect(await open(link)).toMatchObject({ statusCode: 400, body: expect.stringContaining('too large') })
    pages = () => { throw new Error('static host down at https://secret.example') }
    expect(await open(link)).toMatchObject({ statusCode: 502, body: 'The preview could not be shown. Try again in a few minutes.' })
  })

  test('the size limit counts the whole reply, not only what the page may weigh with its questions', async () => {
    await edit()
    const [link] = await show()
    const real = pages
    const size = (page) => Buffer.byteLength(JSON.stringify(page))
    const now = size(await open(link))
    const padded = (total) => { pages = (file) => real(file).replace(/<\/body>(?![^]*<\/body>)/, () => `<!--${'x'.repeat(total - now - 7)}--></body>`) }
    padded(949999)
    const page = await open(link)
    expect([page.statusCode, size(page)]).toEqual([200, 949999])
    padded(950001)
    expect(await open(link)).toMatchObject({ statusCode: 400, body: expect.stringContaining('too large') })
  })

  const ownScript = (body) => body.slice(body.lastIndexOf('<script>') + 8, body.lastIndexOf('</script>'))

  test('the Draft banner can\'t be hidden by the page', async () => {
    await edit()
    const { body } = await open((await show())[0])
    const [, rule] = /#live-draft-banner \{([^}]*)\}/.exec(body.slice(body.lastIndexOf('<style>')))
    for (const what of ['display: block', 'visibility: visible', 'opacity: 1', 'z-index: 2147483647']) expect(rule).toContain(`${what} !important`)
  })

  test('its script goes at the real end of the page, not where a script mentions one', async () => {
    const ends = (html) => html.split('</body>').length - 1
    expect(ends(pages('aem-facilitator.html'))).toBeGreaterThan(1)
    await edit('aem-sites')
    const { body } = await open((await show({ assessment: 'aem-sites' }))[0])
    expect(ends(body.slice(body.indexOf('This is a preview of draft questions. No guide is made')))).toBe(1)
  })

  test('no guide is made, shown or downloaded', async () => {
    await edit('aem-sites')
    const { body } = await open((await show({ assessment: 'aem-sites' }))[0])
    const elements = {}
    const element = (id) => (elements[id] = elements[id] || { prepend: jest.fn() })
    const button = { remove: jest.fn() }
    const [make, download, draw, showToast] = [jest.fn(), jest.fn(), jest.fn(() => { element('mg-status-title').textContent = 'Your guide is ready' }), jest.fn()]
    const window = { generateModernizationGuide: make, downloadModernizationGuide: download, renderModernizationGuidePage: draw, showToast }
    const MODERNIZATION_GUIDE = { status: 'idle', downloadUrl: 'https://example.com/guide' }
    vm.runInNewContext(ownScript(body), {
      window,
      MODERNIZATION_GUIDE,
      document: { getElementById: element, createElement: () => ({ setAttribute () {} }), querySelectorAll: () => [button] }
    })
    await window.generateModernizationGuide()
    expect(make).not.toHaveBeenCalled()
    expect(MODERNIZATION_GUIDE).toEqual({ status: 'ready', downloadUrl: '' })
    expect(draw).toHaveBeenCalledTimes(1)
    expect(elements['mg-status-title'].textContent).toBe('This is a preview')
    expect(elements['mg-status-copy'].textContent).toContain('No guide is made')
    expect(button.remove).toHaveBeenCalled()
    window.downloadModernizationGuide()
    expect(download).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('No guide is made'))
  })

  test('without the Draft banner the page isn\'t shown', async () => {
    await edit()
    const { body } = await open((await show())[0])
    const script = ownScript(body)
    const document = { body: { textContent: 'the page' }, getElementById: () => null }
    vm.runInNewContext(script, { document, window: {} })
    expect(document.body.textContent).toMatch(/could not be shown/)
  })

  test('is refused to people without access and saves nothing', async () => {
    await edit()
    const writes = db.writes
    const [link] = await show()
    await open(link)
    expect(db.writes).toBe(writes)
    email = 'eve@example.com'
    expect(await no('show_page_preview', { assessment: SG })).not.toContain('/previews/')
  })

  test('says when the draft was made from an older version than what is live now', async () => {
    await edit()
    expect(await call('show_page_preview', { assessment: SG })).not.toContain('older version')
    await db.client.collection('assessment_questions').updateOne({ assessment: storedIn(SG), questionId: 'focus' }, { $set: { title: 'Changed by someone else' } })
    expect(await call('show_page_preview', { assessment: SG })).toMatch(/Careful: [^]*older version/)
  })

  test('is offered with the question about rebuilding when questions changed, and for nothing else', async () => {
    const REBUILD = 'Your questions are updated. Rebuild the HTML assessment now?'
    for (const text of [await edit(), await call('show_draft', { assessment: SG, what: 'questions' })]) expect(text).toContain(PREVIEW_OFFER)
    const again = await edit('aem-sites')
    expect(again.indexOf(PREVIEW_OFFER)).toBeGreaterThan(0)
    expect(again.indexOf(PREVIEW_OFFER)).toBeLessThan(again.indexOf(REBUILD))
    expect(await draft(SG, 'First {{headline}}')).not.toContain('show_page_preview')
    expect(await call('show_draft', { assessment: SG, what: 'template' })).not.toContain('show_page_preview')
  })
})

describe('test guide', () => {
  test('uses drafts where there are some, only made-up answers, and shows the result to its owner', async () => {
    await call('update_questions', { assessment: SG, changes: [{ question: 'needs', title: 'Reworded in a draft?' }] })
    await draft(SG, '<!doctype html><html><body><h1>{{headline}}</h1></body></html>')
    const people = JSON.stringify(['assessment_responses', 'cja_assessments', 'cja_users', 'ai_analyses'].map(db.list))
    const text = await call('start_test_guide', { assessment: SG })
    expect(text).toMatch(/Questions: the draft questions by you/)
    expect(text).toMatch(/Skill: the live one, shared/)
    expect(text).toMatch(/Template: the draft by you/)
    expect(text).toContain('4 more today')
    const id = testIn(text)
    expect(mockInvoke).toHaveBeenCalledWith({ name: 'marketingprototype/ai-analysis', blocking: false, params: { analysisId: id, test: true } })
    expect(await call('show_test_guide', { test: id })).toContain('isn\'t ready')

    expect(await run(id)).toMatchObject({ ok: true })
    const sent = claude.mock.calls[0][0]
    expect(sent.input).toContain('Reworded in a draft?')
    expect(sent.input).toContain('made up for a test')
    expect(JSON.stringify(sent)).not.toMatch(/@example\.com|PRIVATE-MARKER/)
    expect(sent.systemText).toContain('Shared skill text')
    expect(sent.promptText).toBe('Used prompt text')

    const ready = await call('show_test_guide')
    const page = await get(pathIn(ready))
    expect(page.body).toMatch(/<h1>Test, not a real guide/)
    expect(page.body).toContain('Written by Claude')
    expect(JSON.stringify(['assessment_responses', 'cja_assessments', 'cja_users', 'ai_analyses'].map(db.list))).toBe(people)

    email = BEN
    expect(await no('show_test_guide', { test: id })).toContain('no test guide')
    expect(await no('show_test_guide')).toContain('no test guide')
    jest.setSystemTime(START + DAY)
    email = ADA
    expect(await no('show_test_guide', { test: id })).toContain('no test guide')
  })

  test('asks for attendees by role only, and names the made-up ones never by email', async () => {
    await run(await start('facilitator-led'))
    const { input } = claude.mock.calls[0][0]
    expect(input).toContain('Project sponsor')
    expect(input).not.toContain('@')
  })

  test('isn\'t started for an assessment without a skill, but is with a draft skill', async () => {
    const data = contentData(ADA)
    data.app_settings = data.app_settings.filter((d) => d.key !== 'skill:aem-sites')
    open(data)
    expect(await no('start_test_guide', { assessment: 'aem-sites' })).toContain('has no skill')
    expect(mockInvoke).not.toHaveBeenCalled()
    expect(db.list('content_tests')).toEqual([])
    await call('update_skill', { assessment: 'aem-sites', applies_to: 'this_assessment_only', name: 'New', text: 'Draft skill' })
    await run(await start('aem-sites'))
    expect(claude.mock.calls[0][0].systemText).toContain('Draft skill')
  })

  test('is refused to people without access', async () => {
    email = 'eve@example.com'
    for (const name of ['start_test_guide', 'show_template_preview']) expect(await no(name, { assessment: SG })).toContain('access')
    expect(await no('show_test_guide')).toContain('access')
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  test.each(['count', 'throw'])('five a day per person, also when they are started at the same time (%s)', async (noMatch) => {
    const data = contentData(ADA)
    data.app_settings[0].people.push({ email: BEN })
    db = fakeDb(data, { noMatch })
    const client = lagging(db, { primary: true }) // lists are behind
    withDb.mockImplementation((params, fn) => fn(client))
    const results = await Promise.all(Array.from({ length: 9 }, () => main({
      ...PARAMS,
      __ow_method: 'post',
      __ow_headers: { authorization: 'Bearer x' },
      __ow_body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'start_test_guide', arguments: { assessment: SG } } })
    })))
    expect(results.filter((r) => !r.body.result.isError)).toHaveLength(5)
    expect(mockInvoke).toHaveBeenCalledTimes(5)
    expect(tests()).toHaveLength(5)
    expect(await no('start_test_guide', { assessment: SG })).toContain('all 5 for today')
    email = BEN
    await start()
    email = ADA
    jest.setSystemTime(START + DAY)
    await start()
  })

  test('the limit goes by the Adobe user, not the email, and lasts the whole day', async () => {
    sub = 'one-person'
    for (let i = 0; i < 5; i++) await start()
    jest.setSystemTime(START + MINUTE)
    expect(await no('start_test_guide', { assessment: SG })).toContain('all 5 for today')
    email = BEN
    expect(await no('start_test_guide', { assessment: SG })).toContain('all 5 for today')
    expect(mockInvoke).toHaveBeenCalledTimes(5)
  })

  test('a place that someone else just took over isn\'t taken again', async () => {
    for (let i = 0; i < 4; i++) await start()
    mockInvoke.mockRejectedValueOnce(new Error('down'))
    await no('start_test_guide', { assessment: SG })
    mockInvoke.mockClear()
    let other
    db.hook = async (n, op, name, args) => {
      if (op !== 'update' || !String(args[0]._id).startsWith('slot:')) return
      db.hook = null
      other = await start()
    }
    expect(await no('start_test_guide', { assessment: SG })).toContain('all 5 for today')
    expect(mockInvoke.mock.calls.map(([c]) => c.params.analysisId)).toEqual([other])
  })

  test('says which drafts were made from an older version, and still starts', async () => {
    await draft(SG, 'First {{headline}}')
    await call('update_skill', { assessment: SG, applies_to: 'this_assessment_only', text: 'Own draft skill' })
    expect(await call('start_test_guide', { assessment: SG })).not.toContain('older version')
    setLive('template', 'Newer {{headline}}')
    setLive('skill', 'Newer shared skill')
    const text = await call('start_test_guide', { assessment: SG })
    expect(text).toMatch(/Careful: the live .*template.* changed since/)
    expect(text).toContain('Careful: the shared skill has changed since')
    expect(text.match(/Careful:/g)).toHaveLength(2)
  })

  test('one that never reached Claude doesn\'t count, also when several calls want its place', async () => {
    for (let i = 0; i < 4; i++) await run(await start())
    mockInvoke.mockRejectedValueOnce(new Error('down'))
    expect(await no('start_test_guide', { assessment: SG })).toContain('doesn\'t count')
    expect(await call('show_test_guide')).toContain('doesn\'t count') // the newest one
    const again = await Promise.allSettled([start(), start(), start()])
    expect(again.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  })

  test.each([
    [403, 'refused', false], [429, 'too busy', false], [500, 'didn\'t answer', true], [undefined, 'didn\'t answer', true]
  ])('a failure (%s) is told in plain words, without the service\'s own text', async (status, words, counted) => {
    const id = await start()
    fail(status)
    expect(await run(id)).toMatchObject({ ok: false, status: 'failed' })
    const text = await call('show_test_guide')
    expect(text).toContain(words)
    expect(text).toContain(counted ? 'It counts for the daily limit, because Claude may have been used' : 'It doesn\'t count')
    expect(JSON.stringify(tests())).not.toMatch(/Bedrock|Settings page/)
    expect(await call('start_test_guide', { assessment: SG })).toContain(`${counted ? 3 : 4} more today`)
  })

  test('a missing key and a reply that doesn\'t fit the template', async () => {
    settings.hasKey.mockReturnValueOnce(false)
    await run(await start())
    expect(claude).not.toHaveBeenCalled()
    expect(await call('show_test_guide')).toMatch(/connection to Claude[^]*doesn't count/)
    claude.mockResolvedValueOnce({ text: 'no json', stopReason: 'end_turn' })
    await run(await start())
    expect(await call('show_test_guide')).toMatch(/didn't fit the template[^]*It counts/)
    expect(tests().some((t) => 'rawOutput' in t || 'error' in t)).toBe(false)
  })

  test('a second run that comes in between doesn\'t call Claude again', async () => {
    const id = await start()
    let other
    db.hook = async (n, op, name, args) => {
      if (op !== 'update' || args[1].$set.status !== 'running') return
      db.hook = null
      other = await run(id)
    }
    expect(await run(id)).toMatchObject({ ok: false })
    expect(other).toMatchObject({ ok: true })
    expect(claude).toHaveBeenCalledTimes(1)
  })

  test('one that waited too long has failed, doesn\'t count and gives its place back', async () => {
    for (let i = 0; i < 4; i++) await run(await start())
    const id = await start()
    jest.setSystemTime(START + 10.5 * MINUTE)
    expect(await call('show_test_guide', { test: id })).toContain('isn\'t ready')
    expect(await no('start_test_guide', { assessment: SG })).toContain('all 5')
    jest.setSystemTime(START + 11 * MINUTE + 1)
    expect(await call('show_test_guide', { test: id })).toMatch(/didn't start in time[^]*doesn't count/)
    expect(await run(id)).toMatchObject({ ok: false })
    await start()
  })

  test('one that started late gets its full time', async () => {
    const id = await start()
    jest.setSystemTime(START + 9 * MINUTE)
    await guideTests.claim(db.client, id)
    await guideTests.update(db.client, id, { reached: true })
    jest.setSystemTime(START + 23 * MINUTE)
    expect(await call('show_test_guide', { test: id })).toContain('isn\'t ready')
    jest.setSystemTime(START + 25 * MINUTE)
    expect(await call('show_test_guide', { test: id })).toMatch(/didn't finish in time[^]*It counts for the daily limit, because Claude may/)
  })

  test('one whose start is noted too late doesn\'t run after it was reported as failed', async () => {
    const id = await start()
    db.hook = (n, op, name, args) => { if (op === 'update' && args[1].$set.status === 'running') jest.setSystemTime(START + 11 * MINUTE + 1) }
    expect(await run(id)).toMatchObject({ ok: false })
    expect(claude).not.toHaveBeenCalled()
    expect(tests()[0]).toMatchObject({ status: 'failed', reason: 'late' })
    expect(await call('show_test_guide', { test: id })).toMatch(/didn't start in time[^]*doesn't count/)
  })

  test('runs once, not after ten minutes, and is given up after fifteen', async () => {
    const id = await start()
    const both = await Promise.all([run(id), run(id)])
    expect(both.filter((r) => r.ok)).toHaveLength(1)
    expect(claude).toHaveBeenCalledTimes(1)
    const late = await start()
    jest.setSystemTime(START + 11 * 60 * 1000)
    expect(await run(late)).toMatchObject({ ok: false })
    jest.setSystemTime(START + 16 * 60 * 1000)
    expect(await call('show_test_guide', { test: late })).toMatch(/in time[^]*doesn't count/)
    expect(claude).toHaveBeenCalledTimes(1)
  })

  test('doesn\'t call Claude when it can\'t note that it does, and an answer lost while starting changes nothing', async () => {
    db.hook = (n, op, name) => (name === 'content_tests' && op === 'insert' ? () => { throw new Error('Request timed out') } : null)
    const lost = await call('start_test_guide', { assessment: SG })
    expect(lost).toContain('4 more today')
    db.hook = (n, op, name, args) => { if (op === 'update' && args[1].$set.reached) throw new Error('down') }
    await expect(run(testIn(lost))).rejects.toThrow('down')
    expect(claude).not.toHaveBeenCalled()
  })

  test('starting one deletes expired records by id, and only those', async () => {
    const old = await start()
    jest.setSystemTime(START + 3 * DAY)
    db.log.length = 0
    const id = await start()
    expect(db.log.filter((w) => w.op === 'delete').every((w) => Object.keys(w.args[0]).join() === '_id' && w.name === 'content_tests')).toBe(true)
    expect(tests().map((t) => t._id)).toEqual([`test:${id}`])
    expect(JSON.stringify(db.list('content_tests'))).not.toContain(old)
  })

  test.each(['queued', 'running', 'failed'])('a link to one that is %s shows nothing', async (status) => {
    const id = await start()
    await guideTests.update(db.client, id, { status, output: PAGE })
    const path = guideLink(id, PARAMS).replace(/^.*?(?=\/previews\/)/, '')
    const page = await get(path)
    expect(page).toMatchObject({ statusCode: 404, body: expect.not.stringContaining('Guide &') })
    await guideTests.update(db.client, id, { status: 'done' })
    expect((await get(path)).statusCode).toBe(200)
  })

  test('only a script is added to the guide: "#" links scroll, other links do nothing', async () => {
    const id = await start()
    await guideTests.update(db.client, id, { status: 'done', output: PAGE })
    const html = framed((await get(pathIn(await call('show_test_guide')))).body)
    expect(html.startsWith(PAGE)).toBe(true)
    const [, script] = /^<script>([^]*)<\/script>$/.exec(html.slice(PAGE.length))
    const [scrolled, removed, on] = [[], jest.fn(), {}]
    const target = (name) => ({ scrollIntoView: () => scrolled.push(name) })
    vm.runInNewContext(script, {
      setTimeout,
      window: { addEventListener: (type, fn, capture) => { expect(capture).toBe(true); on[type] = fn } },
      document: { currentScript: { remove: removed }, documentElement: target('top'), getElementById: (x) => (x === 'far away' ? target(x) : null), getElementsByName: () => [] }
    })
    expect(removed).toHaveBeenCalled()
    // What the browser would open: a new window, which the frame may not, or the link's own target, which blanks the guide.
    const clicked = (href, { own, prevented = false, type = 'click', name = 'href', ...keys } = {}) => {
      const attributes = { [name]: href, ...(own && { target: own }) }
      const link = { hasAttribute: (n) => n in attributes, getAttribute: (n) => attributes[n] ?? null, setAttribute: (n, v) => { attributes[n] = v }, removeAttribute: (n) => { delete attributes[n] } }
      const event = { ...keys, defaultPrevented: false, preventDefault: () => { event.defaultPrevented = true }, target: { closest: () => (href === null ? null : link) } }
      on[type](event)
      const during = event.defaultPrevented ? 'nothing' : attributes.target
      if (prevented) event.preventDefault() // the template's own handler, which runs later
      jest.runOnlyPendingTimers()
      expect(attributes.target).toBe(own)
      return during
    }
    expect(['#far%20away', '#', '#gone', 'https://example.com/#far%20away'].map((href) => clicked(href))).toEqual(Array(4).fill('_blank'))
    expect(scrolled).toEqual(['far away', 'top'])
    expect([clicked('#far%20away', { own: '_self', prevented: true }), clicked(null)]).toEqual(['_blank', undefined])
    expect(clicked('https://example.com/', { type: 'auxclick' })).toBe('nothing')
    expect([clicked(''), clicked('', { name: 'xlink:href' }), clicked('', { name: 'id' })]).toEqual(['_blank', '_blank', undefined])
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey']) expect(clicked('https://example.com/', { [key]: true })).toBe('nothing')
    expect(scrolled).toHaveLength(2)
  })

  test('the size limit is for the reply as it is sent', async () => {
    const id = await start()
    const path = guideLink(id, PARAMS).replace(/^.*?(?=\/previews\/)/, '')
    await guideTests.update(db.client, id, { status: 'done', output: PAGE.replace('Guide', '\n'.repeat(400000)) })
    expect((await get(path)).statusCode).toBe(200)
    await guideTests.update(db.client, id, { output: PAGE.replace('Guide', '\n'.repeat(500000)) })
    expect((await get(path)).statusCode).toBe(400)
  })

  test('a guide is shown inside a sandboxed frame, plain text as text', async () => {
    const id = await start()
    await guideTests.update(db.client, id, { status: 'done', output: PAGE })
    const path = pathIn(await call('show_test_guide'))
    const page = await get(path)
    expect(page.body).toContain('srcdoc="<!doctype html><html><body onload=&quot;x()&quot;><h1>Guide &amp; &quot;more&quot;</h1>')
    await guideTests.update(db.client, id, { output: 'Hi <script>x()</script>' })
    expect((await get(path)).body).not.toContain('<script>')
    await guideTests.update(db.client, id, { output: PAGE.replace('Guide', 'é'.repeat(600000)) })
    expect((await get(path)).statusCode).toBe(400)
  })
})

describe('apart from real guides', () => {
  const ID = '22222222-2222-4222-8222-222222222222'
  const real = { analysisId: ID, status: 'queued', input: 'in', promptText: 'p', systemText: 's' }

  test('tests are in no collection that is listed, exported or copied', () => {
    expect(Object.keys(COLLECTIONS)).not.toContain(guideTests.COLLECTION)
    expect(require('fs').readFileSync(require.resolve('../actions/assessments-admin'), 'utf8')).not.toMatch(/content_tests|guide-tests/)
  })

  test.each([['with the feature', withMcp], ['in the old org', without]])('a real guide runs as before %s', async (_, namespace) => {
    process.env.__OW_NAMESPACE = namespace
    db = fakeDb({ ai_analyses: [real], app_settings: [{ key: 'ai' }] })
    withDb.mockImplementation((params, fn) => fn(db.client))
    claude.mockResolvedValueOnce({ text: `\`\`\`html\n${PAGE}\n\`\`\``, model: 'm', stopReason: 'end_turn', usage: { a: 1 }, attempts: 1 })
    expect(await analysis.main({ analysisId: ID })).toEqual({ ok: true, analysisId: ID, status: 'done' })
    expect(db.log.map((w) => [w.op, w.name, w.args[0]])).toEqual([['update', 'ai_analyses', { analysisId: ID }], ['update', 'ai_analyses', { analysisId: ID }]])
    expect(db.list('ai_analyses')[0]).toMatchObject({ status: 'done', output: PAGE, rawOutput: expect.any(String), usage: { a: 1 } })
    expect(db.list('ai_analyses')[0]).not.toHaveProperty('reached')

    db = fakeDb({ ai_analyses: [real], app_settings: [{ key: 'ai' }] })
    fail(500)
    await analysis.main({ analysisId: ID })
    expect(db.list('ai_analyses')[0]).toMatchObject({ status: 'failed', error: expect.any(String) })
    expect(db.list('ai_analyses')[0]).not.toHaveProperty('reason')
  })

  test('the old org runs no tests, and a real id is no test', async () => {
    db = fakeDb({ ai_analyses: [real], app_settings: [{ key: 'ai' }] })
    withDb.mockClear().mockImplementation((params, fn) => fn(db.client))
    expect(await run(ID)).toMatchObject({ ok: false })
    expect(db.writes).toBe(0)
    db.data.set('content_tests', [{ _id: `test:${ID}`, test: true, status: 'queued', createdAt: new Date(START).toISOString() }])
    for (const loose of ['true', 1, {}]) await analysis.main({ analysisId: ID, test: loose })
    expect(db.list('content_tests')[0].status).toBe('queued')
    expect(db.list('ai_analyses')[0].status).toBe('done')
    withDb.mockClear()
    process.env.__OW_NAMESPACE = without
    expect(await run(ID)).toEqual({ ok: false, error: 'not found' })
    expect(withDb).not.toHaveBeenCalled()
  })
})
