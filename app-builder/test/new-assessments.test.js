// Whole new assessments that people add through the MCP server: from the first name to a finished response, and what the public sees
// at every step. Needs both features; these tests switch "shared-questions" on themselves.
jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const fs = require('fs')
const path = require('path')
const { withDb } = require('../actions/lib/db')
const admin = require('../actions/assessments-admin')
const profiles = require('../actions/assessments')
const gd = require('../actions/guided-discovery')
const pageAction = require('../actions/assessment-page')
const download = require('../actions/assessment-download')
const features = require('../actions/lib/features')
const bank = require('../actions/lib/questions')
const settings = require('../actions/lib/settings')
const guide = require('../actions/lib/guide')
const ai = require('../actions/lib/ai')
const { templateTable } = require('../actions/lib/question-csv')
const { ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')
const { main } = require('../actions/mcp')
const tools = require('../actions/mcp/tools/assessments')
const { checkTemplate } = require('../actions/mcp/template-check')
const catalog = require('../actions/lib/assessment-catalog')
const { seenCode } = require('../actions/mcp/drafts')
const { createStore } = require('../actions/lib/versions')
const { fakeDb, lagging, LATE } = require('./fixtures/versions-db')
const { contentData } = require('./fixtures/content-db')
const { csvOf } = require('./fixtures/xlsx')
const { environments, hasFeature } = require('../environments')

const ADA = 'ada@example.com'
const [ID, SELF, LED] = ['adobe-target', 'adobe-target-self-guided', 'adobe-target-facilitator-led']
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'web-src', 'standard-assessment.html'), 'utf8')
const REBUILD = 'Your questions are updated. Rebuild the HTML assessment now?'
const env = (on) => environments().find((e) => hasFeature(e.org, 'content-mcp') === on).namespace
const saved = { ns: process.env.__OW_NAMESPACE, fetch: global.fetch }
let db
let sharing
let email
beforeEach(() => {
  db = fakeDb(contentData(ADA))
  sharing = true
  email = ADA
  const { enabled } = features
  jest.spyOn(features, 'enabled').mockImplementation((name, ...rest) => (name === features.SHARED_QUESTIONS ? sharing : enabled(name, ...rest)))
  ;[...ADMIN_ASSESSMENT_IDS, LED].forEach((id) => bank.forget(id))
  withDb.mockReset().mockImplementation((params, fn) => fn(db.client))
  process.env.__OW_NAMESPACE = env(true)
  global.fetch = jest.fn(async (url) => (String(url).includes('userinfo')
    ? { ok: true, status: 200, json: async () => ({ sub: email, name: email, email }) }
    : { ok: true, status: 200, text: async () => PAGE }))
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  jest.restoreAllMocks()
  if (saved.ns === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = saved.ns
  global.fetch = saved.fetch
})

/* ---- helpers ---- */

async function rpc (method, params) {
  const r = await main({
    clientSecret: 'client-secret',
    __ow_method: 'post',
    __ow_path: '',
    __ow_headers: { authorization: `Bearer ${email}` },
    __ow_body: Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })).toString('base64')
  })
  return r.body.result
}
const call = async (name, args = {}) => {
  const { content, isError } = await rpc('tools/call', { name, arguments: args })
  return { text: content[0].text, isError: Boolean(isError) }
}
const ok = async (name, args) => {
  const r = await call(name, args)
  expect({ ...r, isError: r.isError && r.text }).toMatchObject({ isError: false })
  expect(r.text).not.toMatch(/—|undefined|\[object|github|database/i)
  return r.text
}
const no = async (name, args) => {
  const r = await call(name, args)
  expect(r).toMatchObject({ isError: true })
  expect(r.text).not.toMatch(/undefined|\[object|database/i)
  return r.text
}
const codeIn = (type) => (text) => new RegExp(`${type}\\.[\\w-]+\\.[0-9a-f]{8}`).exec(text)[0]
const [draftOf, restoreOf, wholeOf] = ['draft', 'restore', 'whole'].map(codeIn)
const previewOf = (text) => /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/.exec(text.split('Preview code')[1])[0]

const respond = async (op, more) => { const { statusCode, body } = await gd.main({ __ow_method: 'post', __ow_headers: {}, op, ...more }); return { status: statusCode, ...body } }
const read = async (more) => { const { statusCode, body } = await gd.main({ __ow_method: 'get', __ow_headers: {}, ...more }); return { status: statusCode, ...body } }
const questionsOf = (assessment) => read({ op: 'questions', assessment })
const adminCall = async (more) => { const { statusCode, body } = await admin.main({ __ow_method: 'get', ...more }); return { status: statusCode, ...body } }
const sendForm = async (assessment) => { const { statusCode, body } = await profiles.main({ __ow_method: 'post', __ow_headers: {}, op: 'create', assessment, profile: PROFILE, consent: true }); return { status: statusCode, ...body } }
const page = (assessment) => pageAction.main({ __ow_method: 'get', assessment })
const configOf = (html) => JSON.parse(/<script type="application\/json" id="assessment-config">([\s\S]*?)<\/script>/.exec(html)[1])
const PROFILE = {
  firstName: 'Kim', lastName: 'Lee', email: 'kim@example.com', phone: '+1 555 123 4567', jobTitle: 'Analyst', department: 'Digital', organization: 'Example Co',
  country: 'France', state: 'Paris', postalCode: '75001', primaryProduct: 'Adobe Analytics', industry: 'Advertising'
}
const start = (assessment = SELF) => respond('start', { assessment, source: 'app-builder:/standard-assessment.html' })

const QUESTIONS = [
  { title: 'What do you want to test first?', type: 'Multiple choice', section: 'Goals', options: ['Pages', 'Emails'], required: true },
  { title: 'How far along are you?', type: 'Single choice', section: 'Goals', options: ['Just starting', 'Well on the way'] },
  { title: 'What else should we know?', type: 'Free text', section: 'More' }
]
// like a sheet someone filled in from the template: the example rows replaced by their own
function sheet () {
  const labels = templateTable().columns.map((c) => c.label)
  const line = (values) => labels.map((l) => values[l] || '')
  return csvOf([labels, ...QUESTIONS.map((q) => line({
    Section: q.section, Question: q.title, 'Answer type': q.type, Required: q.required ? 'Yes' : 'No', Options: (q.options || []).join('\n')
  }))])
}
const create = (more) => ok('create_assessment', { name: 'Adobe Target', ...more })
async function fill () {
  const seen = await ok('preview_question_import', { assessment: ID, file_text: sheet() })
  return ok('import_questions', { assessment: ID, preview: previewOf(seen) })
}
const addSkill = () => ok('update_skill', { assessment: ID, name: 'Target guide', text: 'Write a guide about testing.' })
const addTemplate = () => ok('update_template', { assessment: ID, text: '<h1>{{headline}}</h1><p>{{computed.company}}</p>' })
const status = () => ok('show_assessment_status', { assessment: ID })
const publish = async () => ok('publish_assessment', { publish_code: wholeOf(await status()) })
async function ready (more) {
  await create(more)
  await fill()
  await addSkill()
  if (!more || more.guide_output !== 'plain') await addTemplate()
}
const discard = async () => call('discard_draft', { draft: draftOf(await ok('show_draft', { what: 'assessment', assessment: ID })) })
// waiting for someone else's change takes no time
const quickly = () => { const later = setTimeout; jest.spyOn(global, 'setTimeout').mockImplementation((fn) => later(fn, 0)) }
const snapshot = () => {
  const before = new Map([...db.data].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]))
  return () => {
    db.data.clear()
    before.forEach((v, k) => db.data.set(k, JSON.parse(JSON.stringify(v))))
    bank.forget(LED)
  }
}
// The writes stop working when the entry itself would be saved: everything else is live by then.
async function interruptedPublish () {
  const code = wholeOf(await status())
  db.hook = (n, op, name) => { if (name === 'assessment_catalog') throw Error('connection lost') }
  const r = await call('publish_assessment', { publish_code: code })
  db.hook = null
  return r
}
// a publish that got no answer may still arrive for a few minutes; this lets them pass
const waitOut = () => db.data.get('content_versions').filter((v) => v.status === 'failed').forEach((v) => { v.createdAt = new Date(Date.now() - 6 * 60000).toISOString() })
const hasDraft = (kind, assessment = LED) => db.list('content_versions').some((d) => d._id === `draft:${assessment}:${kind}`)
const parts = () => ({
  questions: db.list('assessment_questions').filter((q) => q.assessment === LED).length,
  skill: Boolean(db.setting(`skill:${LED}`)),
  template: Boolean(db.setting(`template:${LED}`)),
  entry: db.list('assessment_catalog').some((d) => d.assessmentId === ID)
})
const NOTHING = { questions: 0, skill: false, template: false, entry: false }

async function expectUnknown () {
  for (const key of [SELF, LED]) {
    expect(await start(key)).toMatchObject({ status: 400, errors: { assessment: expect.stringContaining('unknown') } })
    expect((await questionsOf(key)).status).toBe(400)
    expect((await page(key)).statusCode).toBe(400)
    expect((await download.main({ __ow_method: 'get', form: key })).statusCode).toBe(400)
    expect((await profiles.main({ __ow_method: 'post', __ow_headers: {}, op: 'create', assessment: key, profile: PROFILE, consent: true })).statusCode).toBe(400)
  }
}

/* ---- the whole way ---- */

test('an assessment is made, filled from a sheet, published as a whole, completed without a score and gets its guide', async () => {
  const made = await create({ intro: 'For teams that test.' })
  expect(made).toContain(`Its key is ${ID}`)
  await expectUnknown()
  expect(await status()).toContain('Still missing: questions, skill, template.')
  expect(await ok('list_assessments')).toContain('Adobe Target')

  const imported = await fill()
  expect(imported).not.toContain('Rebuild the HTML')
  expect(imported).toMatch(/saved[\s\S]*show_assessment_status/)
  expect(await addSkill()).toContain('Nothing is live yet')
  await addTemplate()
  expect(parts()).toEqual(NOTHING)
  await expectUnknown()

  const seen = await status()
  expect(seen).toContain('Nothing is missing')
  const links = await ok('publish_assessment', { publish_code: wholeOf(seen) })
  expect(links).toContain(`assessment-page?assessment=${SELF}`)
  expect(links).toContain(`assessment-page?assessment=${LED}`)
  expect(links.split('\n').some((l) => l.includes(`form=${LED}`) || l.includes(`assessment=${LED}`))).toBe(true)
  expect(parts()).toEqual({ questions: 3, skill: true, template: true, entry: true })

  // both audiences ask the same questions
  const [self, led] = [await questionsOf(SELF), await questionsOf(LED)]
  expect(self.status).toBe(200)
  expect(led.sections).toEqual(self.sections)
  expect(self.sections.map((s) => s.title)).toEqual(['Goals', 'More'])

  const created = (await profiles.main({ __ow_method: 'post', __ow_headers: {}, op: 'create', assessment: LED, profile: PROFILE, consent: true, source: 'app-builder:/standard-assessment.html' }))
  expect(created.statusCode).toBe(201)
  const { submissionId } = created.body
  const run = await respond('start', { assessment: LED, leadRef: submissionId, source: 'app-builder:/standard-assessment.html' })
  expect(run.status).toBe(201)
  const [goals, more] = self.sections
  const [first, second] = goals.questions
  const save = await respond('save', { responseId: run.responseId, section: goals.section, rev: 1, data: { answers: { [first.question]: first.options.map((o) => o.key), [second.question]: [second.options[0].key] } } })
  expect(save.status).toBe(200)
  expect((await respond('save', { responseId: run.responseId, attendees: [{ firstName: 'Sam', lastName: 'Ray', email: 'sam@example.com', role: 'Analyst' }] })).status).toBe(200)
  const done = await respond('complete', { responseId: run.responseId })
  expect(done).toMatchObject({ status: 200, ok: true })
  expect(done).not.toHaveProperty('result')
  expect(JSON.stringify(await read({ responseId: run.responseId }))).not.toMatch(/readiness|headline/i)

  // the guide: Claude's input has the answers and the gaps, and nothing about a score
  jest.spyOn(settings, 'hasKey').mockReturnValue(true)
  const prepare = jest.spyOn(guide, 'prepare')
  await respond('wrapup-send', { responseId: run.responseId })
  const { input, prompt } = prepare.mock.results[0].value
  expect(JSON.stringify(prepare.mock.results[0].value)).toContain('"assessmentName":"Adobe Target"')
  expect(input).toContain(first.text)
  expect(input).toContain(more.questions[0].text)
  expect(input).not.toMatch(/readiness|scor(e|ing)|capabilit|sam@example/i)
  expect(JSON.stringify(prompt || '')).not.toContain('Analytics Modernization')

  // the viewer
  const answers = await adminCall({ dataset: 'profile-answers', submissionId })
  expect(answers.runs[0].sections.flatMap((s) => s.questions)).toHaveLength(3)
  expect(answers.runs[0].attendees).toHaveLength(1)
  expect(answers.runs[0]).not.toHaveProperty('result')
  const exported = await adminCall({ dataset: 'answers-export', assessment: LED })
  expect(exported.columns).toHaveLength(3)
  expect(Object.keys(exported.rows)).toEqual([submissionId])
  for (const row of Object.values(exported.rows)) for (const k of ['readinessPct', 'headline', 'engagement', 'capabilities']) expect(row).not.toHaveProperty(k)
  expect((await adminCall({ dataset: 'assessments', assessment: LED })).items).toHaveLength(1)
  expect((await adminCall({ dataset: 'assessments', assessment: SELF })).items).toHaveLength(0)
})

test('the page and the download carry the names, texts and questions of the assessment', async () => {
  const intro = '</script><script>alert(1)</script> $& <b>'
  await ready({ title: 'Target </title> & friends', intro })
  await publish()
  for (const [key, attendees] of [[SELF, false], [LED, true]]) {
    const { statusCode, body } = await page(key)
    expect(statusCode).toBe(200)
    expect(configOf(body)).toEqual({ assessment: key, audience: key.slice(ID.length + 1), name: 'Adobe Target', title: 'Target </title> & friends', intro, attendees, apiBase: '' })
    expect(body).toContain('<title>Target &lt;/title&gt; &amp; friends</title>')
    expect(body).not.toContain('<script>alert(1)')
    expect(body.match(/<\/script>/g)).toHaveLength(PAGE.match(/<\/script>/g).length)
    expect(body).toContain(QUESTIONS[0].title)
    const file = await download.main({ __ow_method: 'get', form: key })
    expect(configOf(file.body)).toMatchObject({ assessment: key, apiBase: expect.stringContaining(env(true)) })
    expect(file.headers['Content-Disposition']).toContain(key)
  }
})

/* ---- publishing ---- */

test.each([
  ['a question', () => addSkill().then(addTemplate), 'questions'],
  ['a skill', () => fill().then(addTemplate), 'skill'],
  ['a template', () => fill().then(addSkill), 'template']
])('without %s it can\'t be published, in any way', async (name, arrange, missing) => {
  await create()
  await arrange()
  const seen = await status()
  expect(seen).toContain(`Still missing: ${missing}.`)
  expect(seen).not.toMatch(/whole\.[\w-]/)
  // the parts can't go live on their own either
  const open = await ok('show_draft', { what: 'assessment', assessment: ID })
  expect(await no('publish_draft', { draft: draftOf(open) })).toContain('publish_assessment')
  expect(parts()).toEqual(NOTHING)
  await expectUnknown()
})

test('a part that disappears after the look stops the publish', async () => {
  await ready()
  const code = wholeOf(await status())
  await ok('discard_draft', { draft: draftOf(await ok('show_draft', { what: 'skill', assessment: ID })) })
  expect(await no('publish_assessment', { publish_code: code })).toContain('still missing: skill')
  await addSkill()
  await ok('update_template', { assessment: ID, text: '<h2>{{headline}}</h2>' , draft: draftOf(await ok('show_draft', { what: 'template', assessment: ID })) })
  expect(await no('publish_assessment', { publish_code: code })).toContain('changed after you looked')
  expect(await no('publish_assessment', { publish_code: code.slice(0, -2) })).toContain('complete')
  expect(parts()).toEqual(NOTHING)
})

test('with plain guide output no template is needed or asked from Claude', async () => {
  await ready({ guide_output: 'plain' })
  expect(await publish()).toContain('is live')
  expect(parts()).toMatchObject({ template: false, entry: true })
  const { responseId } = await start()
  await respond('complete', { responseId })
  jest.spyOn(settings, 'hasKey').mockReturnValue(true)
  const prepare = jest.spyOn(guide, 'prepare')
  await respond('wrapup-send', { responseId })
  expect(prepare.mock.calls[0][0].template || null).toBeNull()
  // going back to a template needs one first
  const changed = await ok('update_assessment', { assessment: ID, guide_output: 'template' })
  expect(await no('publish_draft', { draft: draftOf(changed) })).toContain('template')
  await addTemplate()
  await ok('publish_draft', { draft: draftOf(await ok('show_draft', { what: 'template', assessment: ID })) })
  await ok('publish_draft', { draft: draftOf(await ok('show_draft', { what: 'assessment', assessment: ID })) })
})

test('a publish that breaks off at any write is never half public, and goes on when it is called again', async () => {
  await ready()
  const before = new Map([...db.data].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]))
  const from = db.writes
  await publish()
  const total = db.writes - from
  expect(total).toBeGreaterThan(8)
  for (let at = 1; at <= total; at += 1) {
    for (const lost of [false, true]) {
      db.data.clear()
      before.forEach((v, k) => db.data.set(k, JSON.parse(JSON.stringify(v))))
      bank.forget(LED)
      const code = wholeOf(await status())
      const first = db.writes
      const boom = () => { throw Error('connection lost') }
      db.hook = (n) => { if (n - first !== at) return null; return lost ? boom : boom() }
      const r = await call('publish_assessment', { publish_code: code })
      db.hook = null
      if (parts().entry) expect(parts()).toMatchObject({ questions: 3, skill: true, template: true })
      else await expectUnknown()
      if (r.isError || !parts().entry) {
        const again = await call('show_assessment_status', { assessment: ID })
        if (/whole\.[\w-]/.test(again.text)) {
          const second = await call('publish_assessment', { publish_code: wholeOf(again.text) })
          expect({ at, lost, ...second }).toMatchObject({ isError: false })
        }
      }
      expect({ at, lost, ...parts() }).toEqual({ at, lost, questions: 3, skill: true, template: true, entry: true })
      expect((await page(SELF)).statusCode).toBe(200)
    }
  }
})

test('after that, changes are published part by part, and the last question can\'t go', async () => {
  await ready()
  await publish()
  const [q] = (await questionsOf(SELF)).sections[0].questions
  const edited = await ok('update_questions', { assessment: ID, changes: [{ question: q.question, title: 'Reworded?' }] })
  expect((await questionsOf(SELF)).sections[0].questions[0].text).toBe(q.text)
  expect(edited).toContain(REBUILD)
  await ok('publish_draft', { draft: draftOf(edited) })
  expect((await questionsOf(LED)).sections[0].questions[0].text).toBe('Reworded?')

  const renamed = await ok('update_assessment', { assessment: ID, name: 'Target Pro', title: 'Target Pro check' })
  await ok('publish_draft', { draft: draftOf(renamed) })
  expect(configOf((await page(SELF)).body)).toMatchObject({ assessment: SELF, name: 'Target Pro' })
  const history = await ok('show_history', { what: 'assessment', assessment: ID })
  expect(history).toContain('Version 3 (LIVE NOW)')
  expect(history).toContain('Version 2, the first one with content')
  await ok('restore_version', { restore_code: restoreOf(await ok('show_version', { what: 'assessment', assessment: ID, version: 2 })) })
  expect(configOf((await page(SELF)).body).name).toBe('Adobe Target')
  // the start of the history is empty: going back to it would leave a live assessment without that part
  const stored = JSON.stringify([db.list('assessment_questions'), db.list('app_settings'), db.list('assessment_catalog')])
  const inside = (fn) => catalog.withAssessments({}, fn, { all: true })
  for (const what of ['questions', 'skill', 'template', 'assessment']) {
    const text = await ok('show_version', { what, assessment: ID, version: 1 })
    expect(text).toContain('empty, never live')
    expect(text).not.toMatch(/restore\.[\w-]|would be retired/)
    const code = await inside(async (client) => {
      const key = what === 'assessment' ? ID : LED
      return seenCode('restore', what, key, 1, (await createStore(client).getState(key, what)).live.hash)
    })
    expect(await no('restore_version', { restore_code: code })).toMatch(/Nothing was restored\. Version 1 .*only take away/)
  }
  expect(JSON.stringify([db.list('assessment_questions'), db.list('app_settings'), db.list('assessment_catalog')])).toBe(stored)
  expect((await page(SELF)).statusCode).toBe(200)

  const all = (await questionsOf(SELF)).sections.flatMap((s) => s.questions.map((x) => x.question))
  expect(await no('retire_questions', { assessment: ID, questions: all })).toContain('at least one question')
})

/* ---- offline ---- */

test('offline stops new starts only, and can be undone', async () => {
  await ready()
  expect(await no('set_assessment_availability', { assessment: ID, status: 'offline' })).toContain('never live')
  await publish()
  const { responseId } = await start()
  const [{ section, questions: [q] }] = (await questionsOf(SELF)).sections
  expect(await ok('set_assessment_availability', { assessment: ID, status: 'offline' })).toContain('offline now')
  expect(await status()).toContain('OFFLINE')
  expect(await start()).toMatchObject({ status: 400, errors: { assessment: expect.stringContaining('not taking new responses') } })
  expect((await profiles.main({ __ow_method: 'post', __ow_headers: {}, op: 'create', assessment: SELF, profile: PROFILE, consent: true })).statusCode).toBe(400)
  const downloaded = async (form) => (await download.main({ __ow_method: 'get', form })).body
  expect(configOf((await page(SELF)).body).closed).toBe(true)
  expect(configOf(await downloaded(SELF)).closed).toBe(true)
  // a copy on another site asks for this when it is opened
  expect((await questionsOf(SELF)).closed).toBe(true)
  expect(await questionsOf('self-guided')).not.toHaveProperty('closed')
  expect(await questionsOf('aem-sites')).not.toHaveProperty('closed')
  // who had started can go on, finish and read
  expect((await respond('save', { responseId, section, rev: 1, data: { answers: { [q.question]: [q.options[0].key] } } })).status).toBe(200)
  expect((await respond('complete', { responseId })).status).toBe(200)
  expect((await read({ responseId })).status).toBe(200)
  await ok('set_assessment_availability', { assessment: ID, status: 'online' })
  expect((await start()).status).toBe(201)
  expect((await questionsOf(SELF)).closed).toBe(false)
  expect(configOf(await downloaded(SELF)).closed).not.toBe(true)
  expect(await no('set_assessment_availability', { assessment: 'cja', status: 'offline' })).toContain('fixed part of the app')
})

test('containers agree right after a change: nothing about an assessment is remembered between requests', async () => {
  await ready()
  let other
  jest.isolateModules(() => {
    const util = require('../actions/lib/db')
    util.withDb.mockImplementation((params, fn) => fn(db.client))
    const theirs = require('../actions/lib/features')
    const { enabled } = theirs
    jest.spyOn(theirs, 'enabled').mockImplementation((name, ...rest) => (name === theirs.SHARED_QUESTIONS ? true : enabled(name, ...rest)))
    other = require('../actions/guided-discovery')
  })
  const there = async () => (await other.main({ __ow_method: 'post', __ow_headers: {}, op: 'start', assessment: SELF })).statusCode
  expect([(await start()).status, await there()]).toEqual([400, 400])
  await publish()
  expect([(await start()).status, await there()]).toEqual([201, 201])
  await ok('set_assessment_availability', { assessment: ID, status: 'offline' })
  expect([(await start()).status, await there()]).toEqual([400, 400])
})

/* ---- names ---- */

test.each(['CJA', 'cja assessment', 'Customer Journey Analytics', 'AEM', 'aem sites', 'Adobe target', 'ADOBE TARGET Assessment', 'Self-guided', 'Adobe Target facilitator-led', 'Facilitator', 'Shared', '???', 'A\nB', '<b>x</b>'])(
  'the name %j is refused', async (name) => {
    await create()
    const before = JSON.stringify(db.list('content_versions'))
    expect(await no('create_assessment', { name })).toContain('Name:')
    expect(JSON.stringify(db.list('content_versions'))).toBe(before)
  })

test('the fixed assessments can\'t be changed, and a stored entry for one is ignored', async () => {
  expect(await no('update_assessment', { assessment: 'cja', name: 'Mine' })).toContain('fixed part of the app')
  await db.client.collection('assessment_catalog').insertOne({ key: 'about:cja', kind: 'about', assessmentId: 'cja', name: 'Hacked', title: 'Hacked' })
  await db.client.collection('assessment_catalog').insertOne({ key: 'availability:cja', kind: 'availability', assessmentId: 'cja', offline: true })
  expect(await ok('list_assessments')).not.toContain('Hacked')
  expect((await start('self-guided')).status).toBe(201)
})

test('a key that was used is never given out again', async () => {
  await create()
  await ok('discard_draft', { draft: draftOf(await ok('show_draft', { what: 'assessment', assessment: ID })) })
  expect(await no('show_assessment_status', { assessment: ID })).toContain('no assessment')
  expect(await create()).toContain('Its key is adobe-target-2')
})

/* ---- content ---- */

test('questions with a layout of their own are refused, with the reason', async () => {
  await create()
  const inUse = db.list('assessment_questions').filter((q) => q.assessment === 'facilitator-led' && !q.retired)
  const custom = inUse.find((q) => q.display === 'sort')
  const simple = inUse.find((q) => q.display === 'chips-multi')
  expect(await no('copy_questions', { assessment: ID, from: 'cja', questions: [custom.questionId] })).toContain('custom layout')
  expect(await no('update_skill', { assessment: ID, applies_to: 'shared', name: 'x', text: 'y' })).toContain('shared')
  expect(await ok('copy_questions', { assessment: ID, from: 'cja', questions: [custom.questionId, simple.questionId] })).toContain('custom layout')
  expect(await ok('explain_scoring', { assessment: ID })).toMatch(/no scor|not scored/i)
})

test('everything that shows content works before and after the first publish', async () => {
  await ready()
  const look = async () => {
    await ok('show_questions', { assessment: ID })
    await ok('show_skill', { assessment: ID })
    await ok('show_template', { assessment: ID })
    await ok('show_template_preview', { assessment: ID })
    await ok('show_page_preview', { assessment: ID, audience: 'self-guided' })
    for (const what of ['questions', 'skill', 'template', 'assessment']) await ok('show_history', { what, assessment: ID })
    await ok('list_question_downloads')
  }
  await look()
  await publish()
  await look()
})

/* ---- a first publish that stopped halfway, and people who work at the same time ---- */

test('throwing away an assessment whose publish stopped halfway removes what was already saved, also when that breaks off', async () => {
  await ready()
  const stopped = await interruptedPublish()
  expect(stopped).toMatchObject({ isError: true, text: expect.stringMatching(/isn't live.*Already saved, and kept for the next try: questions, skill, template/) })
  expect(stopped.text).not.toContain('back as it was')
  expect(parts()).toEqual({ questions: 3, skill: true, template: true, entry: false })
  await expectUnknown()
  waitOut()

  const back = snapshot()
  const from = db.writes
  const thrown = await discard()
  expect(thrown).toMatchObject({ isError: false, text: expect.stringMatching(/Nobody could ever start it[\s\S]*questions, skill, template\. Those are removed too/) })
  const total = db.writes - from
  expect(parts()).toEqual(NOTHING)
  expect(db.list('content_versions').filter((v) => v.source === 'withdrawn').map((v) => v.kind).sort()).toEqual(['questions', 'skill', 'template'])

  for (let at = 1; at <= total; at += 1) {
    back()
    const first = db.writes
    db.hook = (n) => { if (n - first === at) throw Error('connection lost') }
    const r = await discard()
    db.hook = null
    await expectUnknown()
    if (db.list('content_versions').some((d) => d.kind === 'assessment' && d.record === 'draft')) {
      if (r.isError) expect(r.text).toContain('goes on where it stopped')
      expect({ at, ...await discard() }).toMatchObject({ at, isError: false })
    }
    expect({ at, ...parts() }).toEqual({ at, ...NOTHING })
  }
  expect(await create()).toContain('Its key is adobe-target-2')
})

test('throwing away never removes anything of an assessment that someone publishes meanwhile', async () => {
  await ready()
  await interruptedPublish()
  waitOut()
  quickly()
  const draft = draftOf(await ok('show_draft', { what: 'assessment', assessment: ID }))
  const code = wholeOf(await status())
  const back = snapshot()
  const from = db.writes
  await discard()
  const total = db.writes - from
  for (let at = 1; at <= total; at += 1) {
    back()
    const first = db.writes
    let other
    db.hook = (n) => {
      if (n - first !== at) return
      db.hook = null
      other = call('publish_assessment', { publish_code: code })
      return other.then(() => {})
    }
    const r = await call('discard_draft', { draft })
    db.hook = null
    await other
    const now = parts()
    expect({ at, ...now }).toEqual({ at, ...(now.entry ? { questions: 3, skill: true, template: true, entry: true } : NOTHING) })
    expect({ at, isError: r.isError }).toEqual({ at, isError: now.entry })
  }
  // and once it is live, the old code does nothing
  back()
  await publish()
  expect((await call('discard_draft', { draft })).isError).toBe(true)
  expect(parts()).toEqual({ questions: 3, skill: true, template: true, entry: true })
})

test('throwing away stops at once when the assessment turns out to be live, even without a lock in the way', async () => {
  const { COLLECTION } = require('../actions/lib/assessment-catalog')
  await ready()
  const unpublished = snapshot()
  await publish()
  const entries = JSON.parse(JSON.stringify(db.data.get(COLLECTION)))
  unpublished()
  await interruptedPublish()
  waitOut()
  const draft = draftOf(await ok('show_draft', { what: 'assessment', assessment: ID }))
  const back = snapshot()
  const from = db.writes
  await discard()
  const total = db.writes - from
  let early = 0
  for (let at = 1; at <= total; at += 1) {
    back()
    const first = db.writes
    let then
    db.hook = (n) => {
      if (n - first !== at) return
      db.hook = null
      then = parts()
      db.data.set(COLLECTION, JSON.parse(JSON.stringify(entries)))
    }
    const r = await call('discard_draft', { draft })
    db.hook = null
    if (!then.questions && !then.skill && !then.template) continue
    early += 1
    const now = parts()
    // only what was being written at that very moment can still go
    const gone = ['questions', 'skill', 'template'].filter((kind) => then[kind] && !now[kind])
    expect({ at, gone: gone.length <= 1, isError: r.isError || gone.length === 1 }).toEqual({ at, gone: true, isError: true })
  }
  expect(early).toBeGreaterThan(3)
})

test('a publish that died at any write can be thrown away, also when a part was live but still had its draft', async () => {
  await ready()
  const code = wholeOf(await status())
  const back = snapshot()
  const from = db.writes
  await ok('publish_assessment', { publish_code: code })
  const total = db.writes - from
  let leftover = 0
  for (let at = 1; at <= total; at += 1) {
    back()
    const first = db.writes
    db.hook = (n) => { if (n - first >= at) throw Error('connection lost') }
    await call('publish_assessment', { publish_code: code })
    db.hook = null
    if (parts().entry) continue
    db.data.get('content_versions').filter((d) => d.record === 'lock').forEach((d) => { d.token = null })
    // recovers what was open, and records it as failed when it wasn't live
    await discard()
    waitOut()
    for (const what of ['questions', 'skill', 'template']) {
      const shown = await call('show_draft', { what, assessment: ID })
      // one that turns out to be live already can't be discarded
      if (/draft\.[\w-]/.test(shown.text)) await call('discard_draft', { draft: draftOf(shown.text) })
      else if (hasDraft(what)) leftover += 1
    }
    if (hasDraft('assessment', ID)) expect({ at, ...await discard() }).toMatchObject({ at, isError: false })
    expect({ at, ...parts() }).toEqual({ at, ...NOTHING })
    expect(db.list('content_versions').filter((d) => d.record === 'draft')).toEqual([])
  }
  expect(leftover).toBeGreaterThan(0)
})

test.each([
  ['skill', () => call('update_skill', { assessment: ID, name: 'Other guide', text: 'Write something else.' })],
  ['template', () => call('update_template', { assessment: ID, text: '<h2>{{headline}}</h2>' })],
  ['questions', () => call('add_questions', { assessment: ID, questions: [{ title: 'One more?', type: 'text', section: 'More' }] })]
])('someone who saves the %s while the assessment is thrown away is never told it is saved when it is gone', async (kind, save) => {
  await ready()
  await interruptedPublish()
  waitOut()
  quickly()
  const draft = draftOf(await ok('show_draft', { what: 'assessment', assessment: ID }))
  const back = snapshot()
  expect((await save()).isError).toBe(false)
  back()
  const from = db.writes
  await discard()
  const total = db.writes - from
  const seen = { kept: 0, gone: 0 }
  for (let at = 1; at <= total; at += 1) {
    for (const waits of [true, false]) {
      back()
      const first = db.writes
      let other
      db.hook = (n) => {
        if (n - first !== at) return
        db.hook = null
        other = save()
        return waits ? other.then(() => {}) : null
      }
      const r = await call('discard_draft', { draft })
      db.hook = null
      const theirs = await other
      const there = hasDraft('assessment', ID)
      expect({ at, waits, refused: r.isError }).toEqual({ at, waits, refused: there })
      expect({ at, waits, part: hasDraft(kind), told: !theirs.isError }).toEqual({ at, waits, part: there, told: there })
      if (there) {
        expect(r.text).toMatch(/a draft that isn’t published. Nothing was thrown away now/)
        expect(parts()).toEqual({ questions: 3, skill: true, template: true, entry: false })
      }
      seen[there ? 'kept' : 'gone'] += 1
    }
  }
  expect(seen.kept).toBeGreaterThan(0)
  expect(seen.gone).toBeGreaterThan(0)
})

test('an assessment whose publish may still arrive can only be thrown away some minutes later', async () => {
  await ready()
  const code = wholeOf(await status())
  db.hook = (n, op, name) => (name === 'assessment_catalog' && op === 'insert' ? LATE : null)
  expect((await call('publish_assessment', { publish_code: code })).isError).toBe(true)
  db.hook = null
  const back = snapshot()
  const refused = await discard()
  expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/isn’t certain yet that this failed[\s\S]*nothing was thrown away. Try again in 5 minutes/) })
  expect(parts()).toEqual({ questions: 3, skill: true, template: true, entry: false })
  waitOut()
  expect((await discard()).isError).toBe(false)
  expect(parts()).toEqual(NOTHING)
  back()
  db.land()
  expect(parts()).toEqual({ questions: 3, skill: true, template: true, entry: true })
  expect(await start()).toMatchObject({ status: 201 })
})

test('a removal that arrives late takes nothing from an assessment that was published since', async () => {
  await ready()
  await interruptedPublish()
  waitOut()
  const back = snapshot()
  const from = db.writes
  await discard()
  const total = db.writes - from
  let late = 0
  for (let at = 1; at <= total; at += 1) {
    back()
    const first = db.writes
    let removal = false
    db.hook = (n, op, name) => {
      if (n - first !== at) return null
      removal = op === 'delete' && name !== 'content_versions'
      return removal ? LATE : null
    }
    await discard()
    db.hook = null
    if (!removal) continue
    late += 1
    // one question is enough; what else is gone is added again
    if (!parts().questions) await fill()
    if (!parts().skill) await addSkill()
    if (!parts().template) await addTemplate()
    // when questions were removed that nothing recorded yet, it asks to look once more
    const tried = await call('publish_assessment', { publish_code: wholeOf(await status()) })
    if (tried.isError) {
      expect(tried.text).toContain('changed after you looked')
      await publish()
    }
    const before = parts()
    db.land()
    expect({ at, before, after: parts() }).toEqual({ at, before, after: before })
    expect(before).toMatchObject({ skill: true, template: true, entry: true })
  }
  expect(late).toBeGreaterThan(4)
})

test('a removal that arrives at any moment of the publish never leaves an assessment live with a part missing', async () => {
  await ready()
  await interruptedPublish()
  waitOut()
  const back = snapshot()
  for (const kind of ['question', 'skill', 'template']) {
    const collection = { question: 'assessment_questions', skill: 'app_settings', template: 'app_settings' }[kind]
    for (let at = 1, more = true; more; at += 1) {
      back()
      let held = false
      db.hook = (n, op, name, [filter]) => {
        if (held || op !== 'delete' || name !== collection || (kind !== 'question' && filter.key !== `${kind}:${LED}`)) return null
        held = true
        return LATE
      }
      await discard()
      db.hook = null
      expect(held).toBe(true)
      if (!parts().questions) await fill()
      if (!parts().skill) await addSkill()
      if (!parts().template) await addTemplate()
      const code = wholeOf(await status())
      const first = db.writes
      let landed = false
      db.hook = (n) => { if (n - first === at) { landed = true; db.land() } }
      const r = await call('publish_assessment', { publish_code: code })
      db.hook = null
      more = landed
      db.land()
      const now = parts()
      expect({ kind, at, live: now.entry }).toEqual({ kind, at, live: !r.isError })
      if (now.entry) expect({ kind, at, ...now }).toMatchObject({ kind, at, questions: expect.any(Number), skill: true, template: true })
      if (now.entry) expect({ kind, at, start: (await start()).status }).toEqual({ kind, at, start: 201 })
    }
  }
})

test('publishing after a removal that broke off can break off at any write too, and goes on when it is called again', async () => {
  await ready()
  await interruptedPublish()
  waitOut()
  db.hook = (n, op, name) => { if (op === 'delete' && name === 'assessment_questions') throw Error('connection lost') }
  expect((await discard()).isError).toBe(true)
  db.hook = null
  const back = snapshot()
  const code = wholeOf(await status())
  const from = db.writes
  await ok('publish_assessment', { publish_code: code })
  const total = db.writes - from
  for (let at = 1; at <= total; at += 1) {
    for (const lost of [false, true]) {
      back()
      const first = db.writes
      const boom = () => { throw Error('connection lost') }
      db.hook = (n) => { if (n - first !== at) return null; return lost ? boom : boom() }
      const r = await call('publish_assessment', { publish_code: code })
      db.hook = null
      if (!parts().entry) {
        expect({ at, lost, isError: r.isError }).toEqual({ at, lost, isError: true })
        await expectUnknown()
        await publish()
      }
      expect({ at, lost, ...parts() }).toEqual({ at, lost, questions: 3, skill: true, template: true, entry: true })
    }
  }
})

test('an assessment that lost its questions takes nobody new, and lets who started finish', async () => {
  await ready()
  await publish()
  const { responseId } = await start()
  const [{ section, questions: [q] }] = (await questionsOf(SELF)).sections
  expect((await page(SELF)).statusCode).toBe(200)
  db.data.get('assessment_questions').filter((d) => d.assessment === LED).forEach((d) => { d.retired = true })
  bank.forget(LED)
  expect(await start()).toMatchObject({ status: 400, errors: { assessment: expect.stringContaining('not taking new responses') } })
  expect(await sendForm(SELF)).toMatchObject({ status: 400 })
  for (const key of [SELF, LED]) {
    const shown = await page(key)
    expect(shown.statusCode).toBe(200)
    expect(configOf(shown.body).closed).toBe(true)
    expect(await questionsOf(key)).toMatchObject({ status: 200, closed: true })
  }
  expect((await respond('save', { responseId, section, rev: 1, data: { answers: { [q.question]: [q.options[0].key] } } })).status).toBe(200)
  expect((await respond('complete', { responseId })).status).toBe(200)
})

test('starting CJA or AEM Sites, or anything with the features off, reads nothing more than before', async () => {
  const count = async (assessment) => {
    const reads = {}
    withDb.mockImplementation((params, fn) => fn(lagging(db, { ms: () => 0, reads })))
    await start(assessment)
    return reads
  }
  const asked = []
  for (const assessment of ['self-guided', 'facilitator-led', 'aem-sites']) asked.push(await count(assessment))
  sharing = false
  asked.push(await count('self-guided'), await count(SELF))
  asked.forEach((reads) => expect(reads.assessment_questions || 0).toBe(0))
})

test('a key that was just thrown away isn\'t given out while lists are still behind', async () => {
  const behind = lagging(db, { ms: () => 60000, primary: true })
  withDb.mockImplementation((params, fn) => fn(behind))
  await create()
  await discard()
  expect(await create()).toContain('Its key is adobe-target-2')
})

test.each([[['Adobe Target', 'Adobe-Target assessment']], [['Adobe-Target assessment', 'Adobe Target']], [['Adobe Target', 'Adobe Target']]])('of two almost equal names made at once, %j, exactly one stays', async (names) => {
  const both = await Promise.all(names.map((name) => call('create_assessment', { name })))
  expect(both.filter((r) => !r.isError)).toHaveLength(1)
  expect(both.find((r) => r.isError).text).toMatch(/almost the same|with this name/)
  expect(db.list('content_versions').filter((d) => d.record === 'draft' && d.kind === 'assessment')).toHaveLength(1)
  expect((await ok('list_assessments')).match(/key: adobe-target/g)).toHaveLength(1)
})

test('of two people who publish at once, the second is told that it is live and by whom', async () => {
  await ready()
  const code = wholeOf(await status())
  const back = snapshot()
  const from = db.writes
  await ok('publish_assessment', { publish_code: code })
  const total = db.writes - from
  quickly()
  for (let at = 1; at <= total; at += 1) {
    back()
    const first = db.writes
    let other
    db.hook = (n) => {
      if (n - first !== at) return
      db.hook = null
      other = call('publish_assessment', { publish_code: code })
      return other.then(() => {})
    }
    const mine = await call('publish_assessment', { publish_code: code })
    db.hook = null
    const theirs = other && await other
    const refusals = [mine, theirs].filter((r) => r && r.isError)
    expect({ at, entry: parts().entry, both: refusals.length === 2 }).toEqual({ at, entry: true, both: false })
    refusals.forEach((r) => expect({ at, text: r.text }).toEqual({ at, text: expect.stringMatching(/already live: it was last published by you \(ada@example\.com\)|Someone else is publishing/) }))
  }
})

test('until the first publish nothing is called live, and drafts are mentioned', async () => {
  await create()
  expect(await ok('show_skill', { assessment: ID })).toMatch(/no live skill.*needs one/)
  await fill()
  await addSkill()
  await addTemplate()
  for (const tool of ['show_questions', 'show_skill', 'show_template']) {
    expect(await ok(tool, { assessment: ID })).toMatch(/There is a draft of (it|them), last changed by you \(ada@example\.com\), .*show_draft shows it/)
  }
  const KINDS = ['questions', 'skill', 'template', 'assessment']
  const look = async () => {
    const texts = []
    for (const what of KINDS) {
      texts.push(await ok('show_history', { what, assessment: ID }), await ok('show_draft', { what, assessment: ID }))
      texts.push(await ok('show_version', { what, assessment: ID, version: 1 }))
    }
    return texts
  }
  for (const text of await look()) {
    expect(text).not.toMatch(/LIVE NOW|what is live now|Compared with the live|COMPARED WITH WHAT IS LIVE|restore\.[\w-]/i)
  }
  expect(await ok('show_history', { what: 'questions', assessment: ID })).toContain('Start of the history (version 1: empty, never live)')
  expect(await no('update_skill', { assessment: ID, name: 'x', text: 'y' })).not.toMatch(/what is live|Publish this draft first/)

  await interruptedPublish()
  const history = await ok('show_history', { what: 'skill', assessment: ID })
  expect(history).toContain('Version 2, the first one with content (saved, but not live')
  expect(history).not.toContain('LIVE NOW')
  await publish()
  expect(await ok('show_history', { what: 'questions', assessment: ID })).toMatch(/Version 2, the first one with content \(LIVE NOW\)[\s\S]*There was nothing here yet/)
})

/* ---- a form sent before it went offline, attendees, and no trace of a score ---- */

test('who sent the form before it went offline can still start, and nobody else', async () => {
  await ready()
  await publish()
  const { submissionId } = await sendForm(SELF)
  const begun = await sendForm(SELF)
  expect((await respond('start', { assessment: SELF, leadRef: begun.submissionId })).status).toBe(201)
  const led = await sendForm(LED)
  const late = await sendForm(SELF)
  const cja = await sendForm('self-guided')
  await ok('set_assessment_availability', { assessment: ID, status: 'offline' })
  db.data.get('cja_assessments').find((d) => d.submissionId === late.submissionId).createdAt = new Date(Date.now() + 60000).toISOString()
  const tryWith = async (leadRef, assessment = SELF) => (await respond('start', { assessment, leadRef })).status
  expect(await tryWith(submissionId)).toBe(201)
  expect(await tryWith(led.submissionId, LED)).toBe(201)
  // one session for each form: a second one is a new start
  for (const other of [submissionId, begun.submissionId, led.submissionId, late.submissionId, cja.submissionId, '00000000-0000-4000-8000-000000000000', undefined]) expect(await tryWith(other)).toBe(400)
})

test('one form sent several times at once while offline gives one session', async () => {
  await ready()
  await publish()
  const { submissionId } = await sendForm(SELF)
  await ok('set_assessment_availability', { assessment: ID, status: 'offline' })
  const tries = await Promise.all([1, 2, 3].map(() => respond('start', { assessment: SELF, leadRef: submissionId })))
  expect(tries.map((t) => t.status).sort()).toEqual([201, 400, 400])
  expect(tries.find((t) => t.status === 400).errors.assessment).toBe(catalog.CLOSED)
  const mine = db.list('assessment_responses').filter((d) => d.submissionId === submissionId)
  expect(mine.map((d) => d.responseId)).toEqual([tries.find((t) => t.status === 201).responseId])

  // saved, but the answer got lost: that is still a start
  await ok('set_assessment_availability', { assessment: ID, status: 'online' })
  const other = await sendForm(SELF)
  await ok('set_assessment_availability', { assessment: ID, status: 'offline' })
  db.hook = (n, op, name) => (name === 'assessment_responses' ? () => { throw Error('Request timed out') } : null)
  expect((await respond('start', { assessment: SELF, leadRef: other.submissionId })).status).toBe(201)
  db.hook = null
})

test('attendees are for facilitators only', async () => {
  await ready()
  await publish()
  const attendees = [{ firstName: 'Bo', lastName: 'Ek', email: 'bo@example.com', role: 'Beekeeper' }]
  const save = async (assessment) => respond('save', { responseId: (await start(assessment)).responseId, attendees })
  expect(await save(SELF)).toMatchObject({ status: 400, error: expect.stringContaining('self-guided') })
  expect((await save(LED)).status).toBe(200)
  expect((await save('self-guided')).status).toBe(200) // as before
  const facts = (assessment) => JSON.stringify(ai.buildInput({ assessment, response: { assessment, sections: {}, attendees }, profile: PROFILE, sections: new Map() }))
  expect(facts(LED)).toContain('Beekeeper')
  expect(facts(SELF)).not.toMatch(/Beekeeper|attendee|joined/i)
})

test('no trace of a score is stored, sent or asked for, and a template that uses one is pointed out', async () => {
  await create()
  await fill()
  await addSkill()
  const changed = await ok('update_template', { assessment: ID, text: '<h1>{{headline}}</h1><p>{{computed.readinessPct}}</p>' })
  expect(changed).toContain('has no score, so computed.readinessPct')
  expect(await status()).toContain('BUT: This assessment has no score')
  await publish()
  const { responseId } = await start()
  await respond('complete', { responseId })
  const stored = db.list('assessment_responses').find((r) => r.responseId === responseId)
  expect(stored.status).toBe('completed')
  expect(stored).not.toHaveProperty('result')
  const facts = ai.computedFacts({ assessment: SELF, response: stored, profile: PROFILE })
  expect(Object.keys(facts).filter((k) => /readiness|band|engagement|capabilit/i.test(k))).toEqual([])
  expect(ai.computedFacts({ assessment: 'self-guided', response: {}, profile: PROFILE })).toMatchObject({ readinessPct: null, capabilityCount: 0 })
  const system = (assessment) => guide.prepare({ assessment, response: {}, profile: PROFILE, sections: [], skill: { text: 'x' }, template: { text: '<p>{{a}}</p>' } }).systemText
  expect(system(SELF)).not.toMatch(/readiness|capabilit|engagement/)
  expect(system('self-guided')).toContain('readiness score')
})

/* ---- the viewer ---- */

test('the viewer lists added assessments, and sends people to Copilot for one that isn\'t live', async () => {
  await ready()
  const list = async () => (await adminCall({ dataset: 'assessment-catalog' })).assessments.find((a) => a.id === ID)
  expect(await list()).toMatchObject({ name: 'Adobe Target', added: true, published: false, offline: false, questions: LED, audiences: [{ id: SELF }, { id: LED }] })
  expect((await adminCall({ __ow_method: 'post', op: 'skill-save', assessment: LED, skill: { name: 'x', text: 'y' } }))).toMatchObject({ status: 400, error: expect.stringContaining('Copilot') })
  const { draft } = await adminCall({ dataset: 'content-draft', kind: 'assessment', assessment: ID })
  expect((await adminCall({ __ow_method: 'post', op: 'content-discard', kind: 'assessment', assessment: ID, versionId: draft.versionId, revision: draft.revision })).status).toBe(400)
  expect(parts()).toEqual(NOTHING)
  await publish()
  expect(await list()).toMatchObject({ published: true })
  expect((await adminCall({ __ow_method: 'post', op: 'skill-save', assessment: LED, skill: { name: 'x', text: 'y' } })).status).toBe(200)
  expect((await adminCall({ __ow_method: 'post', op: 'template-save', assessment: LED, clear: true })).status).toBe(400)
  expect((await adminCall({ dataset: 'answers-export', assessment: 'nobody-knows-self-guided' })).status).toBe(400)
})

test('when the added assessments can\'t be read, the fixed ones keep working', async () => {
  await ready()
  await publish()
  db.readHook = (op, name) => { if (name === 'assessment_catalog') throw Error('connection lost') }
  expect((await start('self-guided')).status).toBe(201)
  expect((await questionsOf('facilitator-led')).status).toBe(200)
  expect((await start()).status).toBe(500)
  expect(await ok('list_assessments')).toContain('CJA')
  expect(await adminCall({ dataset: 'assessment-catalog' })).toMatchObject({ status: 200, unreadable: true, assessments: [{ id: 'cja' }, { id: 'aem' }] })
  expect((await call('create_assessment', { name: 'Another' })).isError).toBe(true)
  // a valid key gets a temporary error, not "invalid assessment"; the fixed ones work as usual
  const asks = (assessment) => [
    { dataset: 'questions', assessment }, { dataset: 'settings', assessment }, { dataset: 'answers-export', assessment }, { dataset: 'assessments', assessment },
    { dataset: 'content-history', kind: 'questions', assessment }
  ]
  for (const ask of asks(LED)) expect({ ask, ...await adminCall(ask) }).toMatchObject({ ask, status: 500, error: expect.stringContaining('try again') })
  for (const ask of asks('facilitator-led')) expect({ ask, ...await adminCall(ask) }).toMatchObject({ ask, status: 200 })
  db.readHook = null
  for (const ask of asks(LED)) expect({ ask, ...await adminCall(ask) }).toMatchObject({ ask, status: 200 })
})

/* ---- off ---- */

test.each([['shared-questions is off', true], ['content-mcp is off', false]])('when %s, none of this exists', async (name, mcp) => {
  await ready()
  await publish()
  if (mcp) sharing = false
  else process.env.__OW_NAMESPACE = env(false)
  const reads = []
  db.readHook = (op, collection) => { reads.push(collection) }
  expect(await start()).toMatchObject({ status: 400, errors: { assessment: expect.any(String) } })
  expect((await questionsOf(SELF)).status).toBe(400)
  expect((await page(SELF)).statusCode).toBe(mcp ? 400 : 404)
  expect((await adminCall({ dataset: 'assessment-catalog' })).status).toBe(404)
  expect(reads).not.toContain('assessment_catalog')
  if (mcp) {
    const names = (await rpc('tools/list', {})).tools.map((t) => t.name)
    for (const t of tools) expect(names).not.toContain(t.name)
    expect(await ok('list_assessments')).not.toContain('Adobe Target')
  }
})

test('the assistant is told about these tools', async () => {
  const { instructions } = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } })
  for (const t of tools) expect(instructions).toContain(t.name)
  expect(instructions).toContain('no score')
})

/* ---- wording and counts ---- */

test('before the first publish, the page, the downloads and the lists tell what is really there', async () => {
  await create()
  const nothing = await ok('show_page_preview', { assessment: ID, audience: 'self-guided' })
  expect(nothing).toMatch(/There is no page to show yet[\s\S]*Still missing before it can be published: .*skill/)
  expect(nothing).not.toMatch(/https:|newest version/)
  expect(await ok('list_question_downloads')).not.toMatch(/Adobe Target[^\n]*3 questions/)
  await fill()
  const listed = await ok('list_question_downloads')
  expect(listed).toMatch(/3 questions, in a draft that isn't live/)
  const row = listed.split('\n- ').find((l) => l.includes('Adobe Target'))
  const url = new URL(/https:\S+/.exec(row)[0].replace(/[).]+$/, ''))
  const file = await main({ clientSecret: 'client-secret', __ow_method: 'get', __ow_path: url.pathname.split('/mcp')[1], __ow_headers: {}, ...Object.fromEntries(url.searchParams) })
  expect(file.statusCode).toBe(200)
  expect(String(file.body)).toContain('How far along are you?')
  expect(await ok('list_assessments')).toMatch(/Adobe Target[\s\S]*Last changed: \d[^\n]*ada@example\.com \(its questions\)/)
  await expectUnknown()
})

test('after a publish that stopped halfway, the page and the downloads say that it isn\'t live and what to do', async () => {
  await ready()
  await interruptedPublish()
  expect(hasDraft('questions')).toBe(false)
  expect(await ok('list_question_downloads')).toMatch(/Adobe Target[^\n]*3 questions, saved but not live\]\(https/)
  const text = await ok('show_page_preview', { assessment: ID })
  expect(text).toMatch(/publishing it stopped halfway[\s\S]*publish_assessment/)
  expect(text).not.toMatch(/no page to show|no draft questions|https:/)
  await publish()
  expect(await ok('list_question_downloads')).toMatch(/Adobe Target[^\n]*3 questions\]/)
  expect(await ok('show_page_preview', { assessment: ID })).toContain('newest version')
})

test('a retired question that was never live is not counted as one', async () => {
  await create()
  const added = await fill()
  const text = await ok('retire_questions', { assessment: ID, draft: draftOf(added), questions: ['what-else-should-we-know'] })
  expect(await status()).toMatch(/2 questions[^\n]*plus 1 retired/)
  expect(await ok('show_draft', { draft: draftOf(text) })).toMatch(/What else should we know[^\n]*already retired, so not asked/)
})

test('throwing away a whole new assessment promises no copy that can be shown', async () => {
  await create()
  const { text } = await discard()
  expect(text).toContain("can't be shown or brought back")
  expect(text).not.toMatch(/history/)
})

test('refusals are in plain words', async () => {
  await create()
  const bad = await no('add_questions', { assessment: ID, questions: [{ title: 'How much?', type: 'slider', new_section: 'More' }] })
  expect(bad).toContain('The answer type of question 1 can be single choice (single), multiple choice (multiple) or free text (text).')
  const custom = db.list('assessment_questions').find((q) => q.assessment === 'facilitator-led' && !q.retired && q.display === 'sort')
  const copied = await no('copy_questions', { assessment: ID, from: 'cja', questions: [custom.questionId] })
  expect(copied).toContain('custom layout')
  expect(copied).not.toMatch(/layout \((single|multiple|text)\)/)
})

test('a template can use the name of the assessment, and is warned about a list without #each', async () => {
  await create()
  await fill()
  await addSkill()
  const text = await ok('update_template', { assessment: ID, text: '<h1>{{computed.assessmentName}}</h1><ul>{{next_steps}}</ul>{{#each next_steps}}<li>{{this}}</li>{{/each}}' })
  expect(text).toContain('computed.assessmentName')
  expect(text).toMatch(/next_steps[^\n]*#each/)
  await publish()
  const facts = (assessment) => ai.computedFacts({ assessment, response: { assessment, sections: {} }, profile: PROFILE })
  await catalog.withAssessments({}, async () => {
    expect(facts(SELF).assessmentName).toBe('Adobe Target')
    expect(facts('self-guided')).not.toHaveProperty('assessmentName')
  }, { all: true })
})

describe('the warning about a list that is placed as text', () => {
  const warningsOf = (text, assessment = SELF) => catalog.withAssessments({}, async () => checkTemplate(text, '', assessment).warnings.filter((w) => w.includes('is a list, but')), { all: true })
  const folder = path.join(__dirname, '..', 'templates')

  test('no template we ship gets it, for any assessment', async () => {
    await create()
    const files = fs.readdirSync(folder).filter((f) => f.endsWith('.html'))
    expect(files).toContain('analytics-modernization-deck.html')
    for (const file of files) {
      const text = fs.readFileSync(path.join(folder, file), 'utf8')
      for (const id of [...ADMIN_ASSESSMENT_IDS, SELF, LED]) expect([file, id, await warningsOf(text, id)]).toEqual([file, id, []])
    }
  })

  test.each([
    ['the same name in another list', '{{#each a}}{{#each items}}{{this}}{{/each}}{{/each}}{{#each b}}{{items}}{{/each}}'],
    ['the same name outside the list', '{{#with a}}{{#each items}}{{this}}{{/each}}{{/with}}{{items}}'],
    ['in a comment', '{{#each items}}{{this}}{{/each}}{{!-- not {{items}} here --}}{{! items }}'],
    ['a block parameter', '{{#each items}}{{this}}{{/each}}{{#each rows as |items|}}{{items}}{{/each}}'],
    ['a field one level up', '{{#each items}}{{#each this.items}}{{this}}{{/each}}{{../items}}{{/each}}'],
    ['a list one level up', '{{#with a}}{{#each ../items}}{{items}}{{/each}}{{/with}}{{#each items}}{{this}}{{/each}}']
  ])('not for %s', async (name, text) => expect(await warningsOf(text)).toEqual([]))

  test.each([
    ['items', '{{#each items}}{{this}}{{/each}}{{#if items}}{{items}}{{/if}}'],
    ['items', '{{#each a}}{{#each items}}{{this}}{{/each}}{{items}}{{/each}}'],
    ['a.items', '{{#with a}}{{#each items}}{{this}}{{/each}}{{/with}}{{a.items}}'],
    ['items', '{{#each a}}{{x}}{{else}}{{items}}{{/each}}{{#each items}}{{this}}{{/each}}'],
    ['computed.attendees', '{{headline}}{{computed.attendees}}']
  ])('for %s in %s', async (field, text) => {
    expect(await warningsOf(text)).toEqual([expect.stringContaining(`"${field}" is a list`)])
  })

  test('a score field in a comment is not one that is used', async () => {
    expect(await catalog.withAssessments({}, async () => checkTemplate('{{headline}}{{!-- not {{computed.readinessPct}} --}}', '', SELF).warnings, { all: true })).toEqual([])
  })
})
