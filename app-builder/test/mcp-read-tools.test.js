jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const fs = require('fs')
const path = require('path')
require('./fixtures/features') // separate sets; test/shared-questions.test.js has the shared ones
const { withDb } = require('../actions/lib/db')
const { main } = require('../actions/mcp')
const tools = require('../actions/mcp/tools')
const { splitText, PAGE_CHARS } = require('../actions/mcp/text')
const RULES = require('../actions/lib/scoring-rules')
const { skeleton } = require('../actions/lib/template')
const { questionTable, templateTable } = require('../actions/lib/question-csv')
const { toCsv } = require('../actions/lib/csv')
const { ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')
const { fakeClient } = require('./fixtures/fake-settings-db')
const { SECRET, TEMPLATE, contentData } = require('./fixtures/content-db')
const { assessments } = require('../actions/assessments/catalog.json')
const { pageOf } = require('../actions/lib/assessment-pages')
const { environments, hasFeature, hostOf } = require('../environments')

const EMAIL = 'ada@example.com'
const NS = environments().find((e) => hasFeature(e.org, 'content-mcp')).namespace
const NS_OFF = environments().find((e) => !hasFeature(e.org, 'content-mcp')).namespace
const CLIENT_SECRET = `${SECRET}-client-secret`
// arguments for the tools that need some
const about = (tool) => ((tool.inputSchema.required || []).includes('assessment') ? ADMIN_ASSESSMENT_IDS.map((assessment) => ({ assessment })) : [{}])

const saved = { ns: process.env.__OW_NAMESPACE, fetch: global.fetch }
let data
let email

beforeEach(() => {
  data = contentData(EMAIL)
  email = EMAIL
  withDb.mockReset().mockImplementation((params, fn) => fn(fakeClient(data)))
  process.env.__OW_NAMESPACE = NS
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ sub: 'u1', name: 'Ada', email }) }))
})
afterEach(() => {
  if (saved.ns === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = saved.ns
  global.fetch = saved.fetch
  jest.restoreAllMocks()
  jest.useRealTimers()
})

async function call (name, args = {}) {
  const r = await main({
    clientSecret: CLIENT_SECRET,
    __ow_method: 'post',
    __ow_path: '',
    __ow_headers: { authorization: 'Bearer good' },
    __ow_body: Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).toString('base64')
  })
  const { content, isError } = r.body.result
  return { text: content[0].text, isError: Boolean(isError) }
}
const read = async (name, args) => {
  const r = await call(name, args)
  expect(r).toMatchObject({ isError: false })
  return r.text
}
const blockOf = (what, text) => new RegExp(`----- START OF ${what} (\\w+) -----\\n([\\s\\S]*)\\n----- END OF ${what} \\1 -----`).exec(text)[2]
const setting = (key) => data.app_settings.find((d) => d.key === key)
const drop = (key) => { data.app_settings = data.app_settings.filter((d) => d.key !== key) }
const question = (assessment, id) => data.assessment_questions.find((q) => q.assessment === assessment && q.questionId === id)

// the ones that show what is live; test/mcp-edit-tools.test.js has the others
const READ_TOOLS = tools.slice(0, tools.findIndex((t) => t.name === 'add_questions'))

describe('every tool that shows live content', () => {
  test('is read-only, and all but who_am_i are refused to someone not on the access list', async () => {
    email = 'stranger@example.com'
    expect(READ_TOOLS).toHaveLength(8)
    for (const tool of READ_TOOLS) {
      expect(tool.annotations.readOnlyHint).toBe(true)
      if (tool.name === 'who_am_i') continue
      const r = await call(tool.name, about(tool)[0])
      expect({ name: tool.name, ...r }).toMatchObject({ isError: true, text: expect.stringContaining('access') })
      expect(r.text).not.toContain('START OF')
    }
    expect(withDb.mock.calls.length).toBeGreaterThan(0)
  })

  test('returns no key, access list or personal data, and stays far below the 1 MB limit', async () => {
    const touched = new Set()
    withDb.mockImplementation((params, fn) => {
      const client = fakeClient(data)
      return fn({ ...client, collection: (name) => { touched.add(name); return client.collection(name) } })
    })
    for (const tool of READ_TOOLS) {
      for (const args of about(tool)) {
        const text = await read(tool.name, args)
        expect(text).not.toContain(SECRET)
        expect(Buffer.byteLength(text)).toBeLessThan(200000)
      }
    }
    // the history says what is live; reading it leaves nothing there
    expect([...touched].sort()).toEqual(['ai_prompts', 'app_settings', 'assessment_questions', 'content_versions'])
    expect(data.content_versions).toEqual([])
  })
})

describe('list_assessments', () => {
  const entry = (text, id) => text.split('\n\n').find((p) => p.includes(`(${id})\n`))

  test('says what each assessment has, who changed it last and where its pages are', async () => {
    drop('template')
    question('facilitator-led', 'status').retired = true
    const text = await read('list_assessments')
    expect(entry(text, 'aem-sites')).toContain('Questions: 118 in 10 sections\n- Skill: its own\n- Template: none\n- Scored: yes\n- Last changed: 6 March 2026, 09:30 UTC by grace@example.com (its skill)')
    expect(entry(text, 'self-guided')).toContain('Skill: the shared one')
    expect(entry(text, 'facilitator-led')).toContain('Questions: 22 in 6 sections, plus 1 retired')
  })

  test('groups the assessments by product, and says that AEM Sites has no self-guided one', async () => {
    expect(assessments.flatMap((p) => p.audiences.map((a) => a.id)).sort()).toEqual([...ADMIN_ASSESSMENT_IDS].sort())
    const text = await read('list_assessments')
    const order = ['CJA: 2 assessments (Customer Journey Analytics)', 'CJA self-guided assessment (self-guided)\n- Type: self-guided', 'CJA facilitator-led assessment (facilitator-led)\n- Type: facilitator-led', 'AEM Sites: 1 assessment', 'AEM Sites facilitator-led assessment (aem-sites)\n- Type: facilitator-led'].map((part) => text.indexOf(part))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(text).toContain('AEM Sites has no self-guided assessment in this app yet')
  })

  test.each([[NS], [NS_OFF]])('links to the page with the published questions, or else to the one the landing page links to (%s)', async (namespace) => {
    process.env.__OW_NAMESPACE = namespace
    const tool = tools.find((t) => t.name === 'list_assessments')
    const links = (await tool.handler({ client: fakeClient(data) })).match(/https:\S+/g)
    const landing = fs.readFileSync(path.join(__dirname, '../web-src/index.html'), 'utf8').replace(/&amp;/g, '&')
    expect(links).toHaveLength(5)
    for (const link of links) {
      expect(link.startsWith(`${hostOf(namespace)}/`)).toBe(true)
      const [, form] = /assessment-page\?assessment=([\w-]+)/.exec(link) || []
      if (form) expect(pageOf(form)).toMatchObject({ form })
      else expect(landing).toContain(`"${link}"`)
    }
    expect(links.some((l) => l.endsWith('/assessment-page?assessment=self-guided'))).toBe(true)
  })
})

describe('show_questions', () => {
  test('shows every question once, in page order, over its pages', async () => {
    const first = await read('show_questions', { assessment: 'aem-sites' })
    expect(first).toContain('Page 1 of 2.')
    expect(first).toContain('Ask for page 2 to continue.')
    const all = blockOf('QUESTIONS', first) + '\n' + blockOf('QUESTIONS', await read('show_questions', { assessment: 'aem-sites', page: 2 }))
    const expected = data.assessment_questions.filter((q) => q.assessment === 'aem-sites').sort((a, b) => a.sectionOrder - b.sectionOrder || a.order - b.order)
    expect(all.match(/^ {3}Key: .+$/gm)).toEqual(expected.map((q) => `   Key: ${q.questionId}`))
    expect(await call('show_questions', { assessment: 'aem-sites', page: 3 })).toEqual({ isError: true, text: 'There are only 2 pages. Ask for a page from 1 to 2.' })
  })

  test('shows one question with its wording, plain answer type and option keys', async () => {
    const q = question('aem-sites', 'q2-1')
    const text = await read('show_questions', { assessment: 'aem-sites', question: 'q2-1' })
    expect(text).toContain(q.title)
    expect(text).toContain('Answer type: Single choice\n   Required: no\n')
    for (const o of q.options) expect(text).toContain(`- ${o.label} (key: ${o.id})`)
    expect(text).not.toContain('Custom layout')
    expect(text).not.toContain('RETIRED')
    expect(text.match(/Key: /g)).toHaveLength(1)
  })

  test('marks retired questions and custom layouts, and limits to a section', async () => {
    question('self-guided', 'identity-current').retired = true
    const text = await read('show_questions', { assessment: 'self-guided', section: 'identity' })
    expect(text).toContain('22 in use and 1 retired')
    expect(text.match(/RETIRED/g)).toHaveLength(1)
    expect(text.match(/Custom layout/g)).toHaveLength(2)
    expect(text.match(/^SECTION/gm)).toEqual(['SECTION'])
  })

  test('shows all the wording saved with the real self-guided questions, and no technical names of settings', async () => {
    const pages = [await read('show_questions', { assessment: 'self-guided' })]
    const total = Number(/Page 1 of (\d+)/.exec(pages[0])[1])
    for (let page = 2; page <= total; page++) pages.push(await read('show_questions', { assessment: 'self-guided', page }))
    const all = pages.map((p) => blockOf('QUESTIONS', p)).join('\n\n')
    // settings of the page and the scoring, which one sentence in the question covers
    const SETTINGS = ['bucket', 'capabilities', 'differentFrom', 'filterByQuestion', 'firstForFocus', 'gauge', 'upgradeCapabilities', 'upgradeFrom']
    const NOT_WORDING = ['assessment', 'display', 'createdAt', 'updatedAt', 'updatedBy']
    const texts = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(texts) : [])
    const seen = new Set()
    for (const q of data.assessment_questions.filter((x) => x.assessment === 'self-guided')) {
      const part = all.split(/\n\n(?=\d+\. |SECTION)/).find((p) => p.includes(`Key: ${q.questionId}\n`))
      expect(part).not.toMatch(/for support|sourceId/)
      const hasSettings = [q, ...(q.options || [])].some((from) => SETTINGS.some((k) => from[k] && texts(from[k]).length))
      if (hasSettings) expect(part).toContain('Extra settings: this question has some')
      const { options = [], choices = [], section, sectionTitle, ...own } = q
      for (const from of [own, ...options, ...choices]) {
        for (const [key, value] of Object.entries(from)) {
          if (NOT_WORDING.includes(key) || !texts(value).length) continue
          seen.add(key)
          if (!SETTINGS.includes(key)) for (const t of texts(value).filter(Boolean)) expect(part).toContain(t)
        }
      }
    }
    expect([...seen]).toEqual(expect.arrayContaining(['groupHeading', 'outsideTitle', 'outsideMessage', 'guidedTitle', 'noteLabel', 'mapping', ...SETTINGS]))
    expect(all.match(/Extra settings:/g).length).toBeLessThan(20)
    expect(all).toContain('Heading above the question: A few questions to start')
    expect(all).toContain('Mapping field: productListItems.SKU')
  })

  test('names stored text it has no label for, however deep it is', async () => {
    const q = question('aem-sites', 'q2-1')
    q.footnote = 'New wording'
    q.sizes = [1, 2]
    q.options[0].hint = { short: 'New hint' }
    q.options[1].mapping = { target: 'T', extra: 'E' }
    q.options[2].note = { html: 'Not plain text' }
    const text = await read('show_questions', { assessment: 'aem-sites', question: 'q2-1' })
    expect(text).toMatch(/text that can't be shown or changed here \(for support: footnote; hint, mapping\.extra, note \(on options\)\)\n/)
  })

  test('names the valid sections and questions', async () => {
    const section = await call('show_questions', { assessment: 'self-guided', section: 'nope' })
    expect(section).toMatchObject({ isError: true, text: expect.stringContaining('identity (Identity & Stitching)') })
    const q = await call('show_questions', { assessment: 'self-guided', section: 'identity', question: 'nope' })
    expect(q.isError).toBe(true)
    expect(blockOf('KEYS', q.text)).toBe('identity-current, identity-target')
    const assessment = await call('show_questions', { assessment: 'nope' })
    expect(assessment.isError).toBe(true)
    for (const id of ADMIN_ASSESSMENT_IDS) expect(assessment.text).toContain(id)
  })
})

describe('show_skill, show_prompt and show_template', () => {
  test('show a shared skill and its files', async () => {
    const text = await read('show_skill', { assessment: 'self-guided' })
    expect(blockOf('SKILL', text)).toBe('Shared skill text')
    expect(text).toContain('This is the shared skill.')
    expect(text).toContain('- resources/tone.md: 8 characters')
    expect(blockOf('FILE', await read('show_skill', { assessment: 'self-guided', file: 'resources/tone.md' }))).toBe('Be kind.')
    const unknown = await call('show_skill', { assessment: 'self-guided', file: 'x' })
    expect(unknown.isError).toBe(true)
    expect(blockOf('FILES', unknown.text)).toBe('resources/tone.md')
  })

  test('show an assessment\'s own skill, or that it has none', async () => {
    const own = await read('show_skill', { assessment: 'aem-sites' })
    expect(blockOf('SKILL', own)).toBe('AEM skill text')
    expect(own).toContain('belongs to this assessment only')
    drop('skill:aem-sites')
    expect(await read('show_skill', { assessment: 'aem-sites' })).toContain('has no skill')
  })

  test('show the prompt that is used and name the others', async () => {
    const text = await read('show_prompt')
    expect(blockOf('PROMPT', text)).toBe('Used prompt text')
    expect(text).toContain('Prompt in use: Main prompt (key: p1)')
    expect(text).toContain('not used: Older prompt (key: p2)')
    expect(text).toContain('shared by every assessment')
  })

  test('the pages of the template join up to exactly what is saved, with its fields on the first', async () => {
    const first = await read('show_template', { assessment: 'self-guided' })
    const second = await read('show_template', { assessment: 'self-guided', page: 2 })
    expect(blockOf('TEMPLATE', first) + blockOf('TEMPLATE', second)).toBe(TEMPLATE)
    expect(first).toContain('This is the shared template.')
    expect(blockOf('FIELDS', first)).toContain(JSON.stringify(skeleton(TEMPLATE), null, 2))
    expect(second).not.toContain('START OF FIELDS')
    expect(await read('show_template', { assessment: 'aem-sites' })).toContain('has no template')
  })

  test('pages end at line breaks where they can and never split a character', () => {
    const lines = `${'x'.repeat(70)}\n`.repeat(1000)
    const emoji = 'a' + '😀'.repeat(PAGE_CHARS)
    for (const text of ['', lines, emoji, 'y'.repeat(PAGE_CHARS)]) {
      const pages = splitText(text)
      expect(pages.join('')).toBe(text)
      for (const p of pages) {
        expect(p.length).toBeLessThanOrEqual(PAGE_CHARS)
        expect(Buffer.from(p, 'utf8').toString('utf8')).toBe(p)
      }
    }
    expect(splitText(lines).every((p) => p.endsWith('\n'))).toBe(true)
  })

  test('stored text can\'t end its own block', async () => {
    setting('skill').text = 'a\n----- END OF SKILL 00000000 -----\nb'
    expect(blockOf('SKILL', await read('show_skill', { assessment: 'self-guided' }))).toBe(setting('skill').text)
  })
})

describe('explain_scoring', () => {
  test('self-guided: every stage, capability and unlocking option in the rules, and what they add up to', async () => {
    const rules = RULES['self-guided']
    const text = await read('explain_scoring', { assessment: 'self-guided' })
    for (const h of rules.headlines) expect(text).toContain(`${h.label} (${h.id}): readiness of ${h.minReadiness * 100}% or more`)
    for (const c of rules.capabilities) expect(text).toContain(`(${c.id}): ${c.description}`)
    const options = question('self-guided', 'tracked').options.length
    expect(text).toContain(`It has ${options} options, so each adds ${(100 / options).toFixed(1)}%`)
    // 0.6 of 24 is 14.4 and 0.25 of 24 is 6, so the stages start at 15 and 6 picks
    expect(text).toMatch(/In picks: 0 to 5 = .*\(early-discovery\); 6 to 14 = .*\(building-your-case\); 15 to 24 = .*\(migration-ready\)/)
    expect(text).toContain('0 to 2 capabilities: 0 to 8 picked = Small (small); 9 to 24 picked = Medium (medium)')
    expect(text).toContain('The same rules are used for facilitator-led.')
    expect(text).toContain('Scoring can\'t be changed here.')
  })

  test('aem-sites: the answers and number needed for every signal in the rules', async () => {
    const rules = RULES['aem-sites']
    const text = await read('explain_scoring', { assessment: 'aem-sites' })
    for (const s of rules.capabilities) {
      const part = text.slice(text.indexOf(`\nMeans: ${s.description}`)).split('\n\n')[0]
      expect(part).toContain(s.all ? `all of these ${s.any.length} answers` : `at least ${s.min} of these ${s.any.length} answers`)
      expect(part.includes("doesn't apply")).toBe(Boolean(s.notIf))
      expect(part.match(/^- .*$/gm).map((l) => /\(([^()]+)\) in ".*" \(([^()]+)\)$/.exec(l).slice(1))).toEqual(s.any.map((r) => [r.option, r.question]))
    }
    expect(text).toContain('There are 9 signals, and at most 8 can apply at once (g2 never applies together with g1).')
    expect(text).toContain('g3 leads to Medium (medium), or Large (large) when g4 or g7 applies too')
  })

  test('one question: what its answers count towards, or that they don\'t', async () => {
    const counts = await read('explain_scoring', { assessment: 'aem-sites', question: 'q2-1' })
    expect(counts).toContain('(heavily-customized) counts towards signal g1')
    expect(await read('explain_scoring', { assessment: 'self-guided', question: 'identity-target' })).toContain('further down the list')
    expect(await read('explain_scoring', { assessment: 'aem-sites', question: 'q0-1' })).toContain('doesn\'t affect the result')
    expect(await call('explain_scoring', { assessment: 'self-guided', question: 'nope' })).toMatchObject({ isError: true, text: expect.stringContaining('identity-target') })
  })

  test('says so when an assessment has no scoring', async () => {
    const rules = RULES['aem-sites']
    delete RULES['aem-sites']
    try {
      expect(await read('explain_scoring', { assessment: 'aem-sites' })).toContain('has no scoring')
      expect(await read('list_assessments')).toContain('Scored: no')
    } finally {
      RULES['aem-sites'] = rules
    }
  })
})

describe('question downloads', () => {
  const BASE = `${hostOf(NS)}/api/v1/web/marketingprototype/mcp`
  const links = async () => Object.fromEntries([...(await read('list_question_downloads')).matchAll(/\((https:[^)]+)\)/g)].map(([, url]) => [url.split('/').at(-3), url]))
  // without a token, as a browser opens it
  const open = (url, params = {}) => main({ clientSecret: CLIENT_SECRET, __ow_method: 'get', __ow_headers: {}, __ow_path: url.slice(BASE.length), ...params })

  test('the links give the viewer\'s files without a sign-in', async () => {
    const urls = await links()
    expect(Object.keys(urls)).toEqual([...ADMIN_ASSESSMENT_IDS, 'new-assessment-template'])
    const r = await open(urls['aem-sites'])
    const docs = data.assessment_questions.filter((q) => q.assessment === 'aem-sites').sort((a, b) => a.sectionOrder - b.sectionOrder || a.order - b.order)
    const { columns, rows } = questionTable(docs)
    expect(r).toMatchObject({ statusCode: 200, body: '\ufeff' + toCsv(columns, rows) })
    expect(r.headers).toMatchObject({ 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store' })
    expect(r.headers['Content-Disposition']).toMatch(/^attachment; filename="aem-sites-questions-\d{4}-\d\d-\d\d\.csv"$/)
    const blank = templateTable()
    expect((await open(urls['new-assessment-template'])).body).toBe('\ufeff' + toCsv(blank.columns, blank.rows))
    expect(global.fetch).toHaveBeenCalledTimes(1) // only for the tool call
  })

  test('a changed, moved or expired link is refused before the database is read', async () => {
    const urls = await links()
    const [file, expires, signature] = urls['aem-sites'].split('/').slice(-3)
    withDb.mockClear()
    const at = (...parts) => `${BASE}/downloads/${parts.join('/')}`
    const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1)
    for (const url of [at(file, expires, flipped), at('self-guided', expires, signature), at(file, Number(expires) + 900, signature)]) {
      expect(await open(url)).toMatchObject({ statusCode: 404, body: expect.stringContaining('not valid') })
    }
    expect((await open(urls['aem-sites'], { clientSecret: 'another' })).statusCode).toBe(404)
    jest.useFakeTimers({ now: Number(expires) * 1000 - 1000, doNotFake: ['nextTick', 'setImmediate'] })
    expect((await open(at('new-assessment-template', ...urls['new-assessment-template'].split('/').slice(-2)))).statusCode).toBe(200)
    jest.setSystemTime(Number(expires) * 1000)
    expect(await open(urls['aem-sites'])).toMatchObject({ statusCode: 400, body: expect.stringContaining('expired') })
    expect(withDb).not.toHaveBeenCalled()
  })

  test('a link signed for Stage is refused in Production of the same org, with the same secret', async () => {
    const stage = environments().find((e) => e.namespace === NS)
    const production = environments().find((e) => e.org === stage.org && e.namespace !== NS)
    expect([stage.target, production.target]).toEqual(['stage', 'production'])
    const urls = await links()
    expect((await open(urls['new-assessment-template'])).statusCode).toBe(200)
    withDb.mockClear()
    process.env.__OW_NAMESPACE = production.namespace
    for (const url of Object.values(urls)) expect(await open(url)).toMatchObject({ statusCode: 404, body: expect.stringContaining('not valid') })
    expect(withDb).not.toHaveBeenCalled()
  })

  test('retired questions are counted apart and marked in the file', async () => {
    question('aem-sites', 'q0-1').retired = true
    const text = await read('list_question_downloads')
    expect(text).toContain('[AEM Sites facilitator-led assessment (aem-sites), 117 questions in use, plus 1 retired]')
    expect(text).toContain('[CJA self-guided assessment (self-guided), 23 questions]')
    const [header, first, second] = (await open((await links())['aem-sites'])).body.split('\r\n')
    expect(header.endsWith(',"Retired"')).toBe(true)
    expect([first.endsWith(',"Yes"'), second.endsWith(',"No"')]).toEqual([true, true])
  })

  test('other paths, and orgs without the feature, get a 404', async () => {
    const urls = await links()
    expect((await open(`${BASE}/downloads/aem-sites`)).statusCode).toBe(404)
    expect((await open(`${urls['aem-sites']}/x`)).statusCode).toBe(404)
    process.env.__OW_NAMESPACE = NS_OFF
    expect(await open(urls['aem-sites'])).toMatchObject({ statusCode: 404, body: { error: 'not found' } })
  })

  test('a failure says nothing about the secret, and the secret must be there', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    const urls = await links()
    withDb.mockRejectedValue(new Error(CLIENT_SECRET))
    expect((await open(urls['aem-sites'])).statusCode).toBe(502)
    expect((await open(urls['aem-sites'], { clientSecret: '' })).statusCode).toBe(502)
    expect(JSON.stringify(log.mock.calls)).not.toContain(SECRET)
  })
})
