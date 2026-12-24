// The "shared-questions" feature: an assessment has one set of questions, used by all its audiences. It is off in every org
// until the self-guided page can show the whole list, so these tests switch it on themselves.
jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const { withDb } = require('../actions/lib/db')
const admin = require('../actions/assessments-admin')
const gd = require('../actions/guided-discovery')
const features = require('../actions/lib/features')
const bank = require('../actions/lib/questions')
const { ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')
const { createStore } = require('../actions/lib/versions')
const { updateQuestion } = require('../actions/lib/versions-questions')
const { main } = require('../actions/mcp')
const { compareSets, sectionProblems, draftProblems } = require('../scripts/compare-question-sets')
const RULES = require('../actions/lib/scoring-rules')
const settings = require('../actions/lib/settings')
const guide = require('../actions/lib/guide')
const { checkSetInUse } = require('../scripts/lib/question-set')
const { fakeDb } = require('./fixtures/versions-db')
const { contentData, feedbackQuestions } = require('./fixtures/content-db')
const { environments, hasFeature } = require('../environments')

const ADA = 'ada@example.com'
const [SG, FL, AEM] = ['self-guided', 'facilitator-led', 'aem-sites']
const saved = { ns: process.env.__OW_NAMESPACE, fetch: global.fetch }
let db
let sharing
beforeEach(() => {
  const data = contentData(ADA)
  data.assessment_questions.push(...feedbackQuestions('2026-02-01T10:00:00.000Z'))
  db = fakeDb(data)
  sharing = true
  const { enabled } = features
  jest.spyOn(features, 'enabled').mockImplementation((name, ...rest) => (name === features.SHARED_QUESTIONS ? sharing : enabled(name, ...rest)))
  ADMIN_ASSESSMENT_IDS.forEach((id) => bank.forget(id))
  withDb.mockReset().mockImplementation((params, fn) => fn(db.client))
  process.env.__OW_NAMESPACE = environments().find((e) => hasFeature(e.org, 'content-mcp')).namespace
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ sub: ADA, name: ADA, email: ADA }) }))
})
afterEach(() => {
  jest.restoreAllMocks()
  if (saved.ns === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = saved.ns
  global.fetch = saved.fetch
})
async function rpc (method, params) {
  const r = await main({
    clientSecret: 'client-secret',
    __ow_method: 'post',
    __ow_path: '',
    __ow_headers: { authorization: 'Bearer x' },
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
  expect(r.text).not.toMatch(/—|undefined|github|database/i)
  return r.text
}
const no = async (name, args) => {
  const r = await call(name, args)
  expect(r).toMatchObject({ isError: true })
  return r.text
}
const codeIn = (type) => (text) => new RegExp(`${type}\\.[\\w-]+\\.[0-9a-f]{8}`).exec(text)[0]
const [draftOf, restoreOf] = ['draft', 'restore'].map(codeIn)
const BOTH = 'This changes the CJA questions for both audiences: self-guided and facilitator-led.'
const set = (key) => db.list('assessment_questions').filter((q) => q.assessment === key)
const reword = (assessment, title, more) => ok('update_questions', { assessment, changes: [{ question: 'needs', title }], ...more })

/* ---- the assistant ---- */

test('two assessments, each with one list of questions and its audiences', async () => {
  const list = await ok('list_assessments')
  expect(list).toContain('There are 2 assessments.')
  expect(list).toContain('CJA assessment (Customer Journey Analytics), key: cja\n- Questions: 42 in 7 sections, the same for both audiences\n- Audiences: self-guided and facilitator-led.')
  expect(list).toMatch(/AEM Sites assessment \(.+\), key: aem\n- Questions: 118 in 10 sections\n- Audiences: facilitator-led\. It has no self-guided audience/)
  const { instructions } = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } })
  expect(instructions).toContain('Never ask which audience a question change is for')
  expect(instructions).not.toContain('a product plus a type')
})

test('with the feature off, nothing of this shows and each set is its own', async () => {
  sharing = false
  const list = await ok('list_assessments')
  expect(list).toContain('There are 3 assessments. An assessment is a product plus a type')
  const { instructions } = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } })
  expect(instructions).not.toMatch(/audience/)
  const { tools } = await rpc('tools/list', {})
  expect(JSON.stringify(tools.map((t) => t.inputSchema.properties))).not.toMatch(/"cja"|"audience"/)
  const other = JSON.stringify(set(FL))
  const reply = await ok('publish_draft', { draft: draftOf(await reword(SG, 'Only here')) })
  expect(reply).not.toContain('both audiences')
  expect(db.live('needs', SG).title).toBe('Only here')
  expect(JSON.stringify(set(FL))).toBe(other)
})

test.each(['cja', SG, FL])('a question change asked for as %s is one draft, and goes live for both audiences', async (name) => {
  const old = JSON.stringify(set(SG))
  const draft = await reword(name, 'One')
  expect(draft).toContain(BOTH)
  // whichever name is used, it is the same draft
  for (const other of ['cja', SG, FL]) expect(draftOf(await ok('show_draft', { assessment: other, what: 'questions' }))).toBe(draftOf(draft))
  expect(await no('update_questions', { assessment: FL, changes: [{ question: 'focus', title: 'Two' }] })).toContain('already')
  const more = await ok('update_questions', { assessment: SG, changes: [{ question: 'focus', title: 'Two' }], draft: draftOf(draft) })
  const published = await ok('publish_draft', { draft: draftOf(more) })
  expect(published).toContain(BOTH)
  expect(published).toMatch(/assessment=self-guided[\s\S]*assessment=facilitator/)
  expect([db.live('needs', FL).title, db.live('focus', FL).title]).toEqual(['One', 'Two'])
  const version = await ok('show_version', { assessment: name, what: 'questions', version: 1 })
  expect(version).toContain(BOTH)
  expect(await ok('restore_version', { restore_code: restoreOf(version) })).toContain(BOTH)
  expect(db.live('needs', FL).title).toBe('What\'s really driving this?')
  // the list that self-guided had is kept as it was, to be able to go back
  expect(JSON.stringify(set(SG))).toBe(old)
})

test('question tools never ask for an audience, and don\'t take one', async () => {
  const questions = [
    ['show_questions', {}],
    ['add_questions', { questions: [{ title: 'Fresh?', type: 'text', section: 'discovery' }] }],
    ['get_question_upload_link', {}],
    ['show_history', { what: 'questions' }]
  ]
  for (const [name, args] of questions) {
    expect(await ok(name, { assessment: 'cja', ...args })).toMatch(/CJA assessment/)
  }
  const { tools } = await rpc('tools/list', {})
  const takes = tools.filter((t) => t.inputSchema.properties.audience).map((t) => t.name).sort()
  expect(takes).toEqual(['explain_scoring', 'show_draft', 'show_history', 'show_page_preview', 'show_skill', 'show_template', 'show_template_preview', 'show_version', 'start_test_guide', 'update_skill', 'update_template'])
})

test('tools about a page, skill or template ask which audience for CJA only', async () => {
  const own = 'this_assessment_only'
  for (const [name, args] of [
    ['show_skill', {}], ['show_template', {}], ['show_template_preview', {}], ['start_test_guide', {}],
    ['show_history', { what: 'skill' }], ['update_skill', { applies_to: own, text: 'New' }]
  ]) {
    expect(await no(name, { assessment: 'cja', ...args })).toContain('CJA has 2 audiences: self-guided and facilitator-led. Ask the person which one')
  }
  expect(await ok('show_skill', { assessment: 'cja', audience: SG })).toContain('CJA assessment (self-guided audience)')
  expect(await ok('show_skill', { assessment: SG })).toContain('CJA assessment (self-guided audience)')
  expect(await ok('show_skill', { assessment: 'aem' })).toContain('AEM skill text')
  expect(await ok('explain_scoring', { assessment: 'cja' })).toContain('It is the same for both audiences')
  expect(await ok('update_skill', { assessment: 'cja', applies_to: 'shared', text: 'New' })).toContain('the shared skill')
  expect(await ok('show_page_preview', { assessment: 'cja' })).toMatch(/=self-guided\)[\s\S]*=facilitator-attendees&/)
  expect(await no('show_skill', { assessment: 'aem', audience: SG })).toContain('AEM Sites has no self-guided audience yet, only facilitator-led')
  expect(await no('show_skill', { assessment: SG, audience: FL })).toContain('Nothing was done')
})

test('an own skill is saved for the audience that was asked for', async () => {
  const draft = await ok('update_skill', { assessment: 'cja', audience: SG, applies_to: 'this_assessment_only', text: 'Only self-guided' })
  await ok('publish_draft', { draft: draftOf(draft) })
  expect(db.setting(`skill:${SG}`).text).toBe('Only self-guided')
  expect([db.setting('skill').text, db.setting(`skill:${FL}`)]).toEqual(['Shared skill text', undefined])
})

test('the list that self-guided had before is mentioned in the history, and only when it has versions', async () => {
  const before = 'had a separate list of questions until both audiences got this one'
  expect(await ok('show_history', { assessment: 'cja', what: 'questions' })).not.toContain(before)
  sharing = false
  await ok('publish_draft', { draft: draftOf(await reword(SG, 'Old list')) })
  sharing = true
  const history = await ok('show_history', { assessment: 'cja', what: 'questions' })
  expect(history).toContain(`The CJA assessment (self-guided audience) ${before}`)
  expect(history).not.toContain('Version 2')
})

/* ---- drafts, admin viewer and history ---- */

test('the admin viewer shows and saves the shared list under either name, and says who shares it', async () => {
  const run = async (params) => (await admin.main(params)).body
  const shown = await run({ dataset: 'questions', assessment: SG })
  expect([shown.total, shown.audiences]).toEqual([42, [SG, FL]])
  expect((await run({ dataset: 'questions', assessment: AEM })).audiences).toBeUndefined()
  const q = db.live('needs', FL)
  const question = { questionId: 'needs', update: true, title: 'From the viewer', required: true, help: q.help, options: q.options.map((o) => ({ key: o.id, label: o.label })) }
  expect(await run({ __ow_method: 'post', dataset: 'questions', op: 'question-save', editor: ADA, assessment: SG, question })).toMatchObject({ ok: true })
  expect(db.live('needs', FL).title).toBe('From the viewer')
  expect(db.live('needs', SG).title).toBe('What\'s really driving this?')
  expect(await ok('show_history', { assessment: 'cja', what: 'questions' })).toContain('Version 2 (LIVE NOW)')
  sharing = false
  expect(await run({ dataset: 'questions', assessment: SG })).toMatchObject({ total: 23 })
  expect((await run({ dataset: 'questions', assessment: SG })).audiences).toBeUndefined()
})

test('an option that either audience chose while a publish failed is kept', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  const store = createStore(db.client)
  const { draft: started } = await store.startDraft(FL, 'questions', { editor: ADA })
  const focus = started.content.questions.find((q) => q.questionId === 'focus')
  let content = updateQuestion(started.content, 'focus', { options: [...focus.options.map((o) => ({ key: o.id, label: o.label })), 'Maybe'] }).content
  content = updateQuestion(content, 'needs', { title: 'Two' }).content
  const at = ({ versionId, revision }) => ({ versionId, revision, editor: ADA })
  const { draft } = await store.saveDraft(FL, 'questions', content, at(started))
  let writes = 0
  db.hook = async (n, op, name) => {
    if (name !== 'assessment_questions' || op !== 'update' || ++writes !== 2) return
    await db.client.collection('assessment_responses').insertOne({
      responseId: 'r-new', assessment: SG, sections: { discovery: { answers: { focus: ['maybe'] } } }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    })
    throw Error('write failed')
  }
  await expect(store.publish(SG, 'questions', at(draft))).rejects.toMatchObject({ code: 'publish_failed' })
  db.hook = null
  expect(db.live('needs', FL).title).toBe('What\'s really driving this?')
  expect(db.live('focus', FL).options.map((o) => o.id)).toContain('maybe')
})

test('a publish of the old self-guided list that was interrupted before the switch is still undone', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  sharing = false
  const store = createStore(db.client)
  const { draft: started } = await store.startDraft(SG, 'questions', { editor: ADA })
  const content = ['focus', 'needs'].reduce((c, id) => updateQuestion(c, id, { title: 'Two' }).content, started.content)
  const { draft } = await store.saveDraft(SG, 'questions', content, { versionId: started.versionId, revision: started.revision, editor: ADA })
  let writes = 0
  db.hook = (n, op, name) => {
    if (name !== 'assessment_questions' || ++writes !== 2) return
    db.dead = true
    throw Error('process died')
  }
  await store.publish(SG, 'questions', { versionId: draft.versionId, revision: draft.revision, editor: ADA }).catch(() => {})
  db.hook = null
  db.dead = false
  expect(db.live('focus', SG).title).toBe('Two')
  sharing = true
  await createStore(db.client, { now: () => new Date(Date.now() + 61000) }).recover()
  expect(db.live('focus', SG).title).toBe('Where\'s your focus?')
  expect(set(FL).filter((q) => q.title === 'Two')).toEqual([])
})

/* ---- the public API ---- */

const api = async (params, status = 200) => {
  const r = await gd.main({ __ow_headers: {}, ...params })
  expect({ status: r.statusCode, errors: r.body.errors }).toEqual({ status, errors: undefined })
  return r.body
}
const post = (op, params, status) => api({ __ow_method: 'post', op, ...params }, status)

// an older self-guided page, which knows only its own 23 questions
const pick = (q) => {
  const ids = (q.options || []).map((o) => o.id)
  if (q.display === 'text') return ['Some text']
  if (q.display === 'sort') return ids.map((id) => `${id}:${q.choices[0].id}`)
  if (['owner-cards', 'per-item'].includes(q.display)) return []
  return q.questionId === 'tracked' ? ids.slice(0, 15) : ids.slice(0, 1)
}
async function finish () {
  const { responseId } = await post('start', { assessment: SG, source: {}, contentVersion: 'old page' }, 201)
  for (const section of new Set(set(SG).map((q) => q.section))) {
    const answers = Object.fromEntries(set(SG).filter((q) => q.section === section).map((q) => [q.questionId, pick(q)]))
    await post('save', { responseId, section, rev: 1, data: { answers } })
  }
  const { computedAt, ...result } = (await post('complete', { responseId })).result
  return result
}

test('the self-guided API gives the shared list, under its own name', async () => {
  const count = (r) => Object.values(r.sections).flatMap((s) => s.questions).length
  const shown = await api({ __ow_method: 'get', op: 'questions', assessment: SG })
  expect([shown.assessment, count(shown)]).toEqual([SG, 42])
  sharing = false
  bank.forget(SG)
  expect(count(await api({ __ow_method: 'get', op: 'questions', assessment: SG }))).toBe(23)
})

test('an old self-guided page that sends only its 23 questions saves, finishes and scores the same', async () => {
  const now = await finish(SG)
  sharing = false
  bank.forget(SG)
  expect(await finish(SG)).toEqual(now)
  expect(now.readinessPct).toBeGreaterThan(0.5)
})

test('a self-guided answer to one of the added questions is saved', async () => {
  const { responseId } = await post('start', { assessment: SG, source: {}, contentVersion: 'x' }, 201)
  await post('save', { responseId, section: 'discovery', rev: 1, data: { answers: { 'business-segment': ['b2b'] } } })
  expect(db.list('assessment_responses').find((r) => r.responseId === responseId).sections.discovery.answers).toEqual({ 'business-segment': ['b2b'] })
})

/* ---- what the page of a response asked ---- */

const NEW_PAGE = 'app-builder:/self-guided-shared.html'
const OLD_PAGE = 'aem-eds:/acs/cja-migration-assessment'
const titleIn = (id) => db.live(id, FL).title
// a finished response as stored; the added owner option is one the older page doesn't have
async function saveRun (assessment, source, extraAnswers = {}) {
  const owners = db.data.get('assessment_questions').find((q) => q.assessment === FL && q.questionId === 'owners')
  if (!owners.options.some((o) => o.id === 'added')) owners.options.push({ id: 'added', label: 'Added owner role' }, { id: 'added-too', label: 'Second added role' })
  bank.forget(assessment)
  const id = `00000000-0000-4000-8000-${String(db.list('assessment_responses').length).padStart(12, '0')}`
  const sections = {}
  for (const q of set(SG)) {
    const values = pick(q)
    if (!values.length || q.questionId === 'needs') continue
    sections[q.section] = sections[q.section] || { answers: {} }
    sections[q.section].answers[q.questionId] = values
  }
  sections[owners.section] = sections[owners.section] || { answers: {} }
  sections[owners.section].answers.owners = [`${owners.options[0].id}=Ada`]
  for (const [ref, values] of Object.entries(extraAnswers)) {
    const [section, question] = ref.split('.')
    sections[section].answers[question] = values
  }
  await db.client.collection('assessment_responses').insertOne({
    responseId: id, submissionId: id, assessment, status: 'completed', ...(source ? { source: { source } } : {}), sections, progress: { completed: Object.keys(sections) }, createdAt: '2026-04-01T10:00:00.000Z', updatedAt: '2026-04-01T10:00:00.000Z', completedAt: '2026-04-01T10:00:00.000Z'
  })
  await db.client.collection('cja_assessments').insertOne({ submissionId: id, assessment, createdAt: '2026-04-01T10:00:00.000Z' })
  return id
}
// the text Claude gets, from the page's own wrap-up and from the one an admin starts
async function inputs (id) {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(settings, 'hasKey').mockReturnValue(true)
  const prepare = jest.spyOn(guide, 'prepare')
  await gd.main({ __ow_headers: {}, __ow_method: 'post', op: 'wrapup-send', responseId: id })
  db.data.set('ai_analyses', [])
  await admin.main({ __ow_method: 'post', op: 'ai-send', dataset: 'ai-analyses', responseId: id, editor: ADA })
  expect(prepare).toHaveBeenCalledTimes(2)
  const texts = prepare.mock.results.map((r) => r.value.input)
  prepare.mockRestore()
  return texts
}

test.each([
  ['an old self-guided page', SG, OLD_PAGE],
  ['a page that sent no name', SG, undefined],
  ['a page with an unknown name', SG, 'https://landing.adobe.com/x'],
  ['the plain facilitator page', FL, 'app-builder:/facilitator.html']
])('for %s, the guide gets no gaps for what it never asked', async (name, assessment, source) => {
  const id = await saveRun(assessment, source)
  for (const text of await inputs(id)) {
    expect(text).not.toContain(titleIn('business-segment'))
    expect(text).not.toMatch(/Added owner role|Second added role/)
    // what it did ask and got no answer to is still a gap
    expect(text).toContain(`Question: ${titleIn('needs')}\nHelp text: ${db.live('needs', FL).help}\nAnswer: Not answered`)
    expect(text).toMatch(/Not selected:/)
  }
})

test.each([
  ['the new self-guided page', SG, NEW_PAGE],
  ['the attendees page', FL, 'app-builder:/facilitator-attendees.html']
])('for %s, the guide gets every question', async (name, assessment, source) => {
  for (const text of await inputs(await saveRun(assessment, source))) {
    expect(text).toContain(`Question: ${titleIn('business-segment')}`)
    expect(text).toContain('- Added owner role')
  }
})

test('what someone answered is always in the guide, also when an old page is said to have sent it', async () => {
  const { section } = db.live('owners', FL)
  const id = await saveRun(SG, OLD_PAGE, { 'discovery.business-segment': ['b2b'], [`${section}.owners`]: ['added=Grace'] })
  for (const text of await inputs(id)) {
    expect(text).toContain(`Question: ${titleIn('business-segment')}\nAnswer: `)
    expect(text).toContain('Added owner role: Grace')
    expect(text).not.toContain('Second added role')
  }
})

test('with the feature off, every page gets its whole own set', async () => {
  sharing = false
  for (const text of await inputs(await saveRun(FL, 'app-builder:/facilitator.html'))) {
    expect(text).toContain(`Question: ${titleIn('business-segment')}`)
    expect(text).toContain('- Added owner role')
  }
})

test('the viewer counts progress over what the page asked', async () => {
  const old = await saveRun(SG, OLD_PAGE)
  const fresh = await saveRun(SG, NEW_PAGE)
  const { profiles, items, submissions } = (await admin.main({ assessment: SG })).body
  const run = (id) => (profiles || items || submissions).find((i) => i.submissionId === id).run
  expect(run(old).totalQuestions).toBe(23)
  expect(run(fresh).totalQuestions).toBe(42)
  expect(run(old).answered).toBe(run(fresh).answered)
  const sheet = async (id) => (await admin.main({ dataset: 'profile-answers', submissionId: id })).body.runs[0].sections.flatMap((s) => s.questions).length
  expect([await sheet(old), await sheet(fresh)]).toEqual([23, 42])
})

test('the export has a column for an answer to a question that isn\'t in the shared set', async () => {
  const id = await saveRun(SG, OLD_PAGE, { 'discovery.gone': ['some-value'] })
  const read = async () => (await admin.main({ dataset: 'answers-export', assessment: SG })).body
  const { columns, rows } = await read()
  expect(columns.filter((c) => c.question === 'gone')).toEqual([{ key: 'discovery.gone', section: 'discovery', sectionTitle: 'discovery', question: 'gone', text: 'gone (not in the current questions)' }])
  expect(rows[id].answers['discovery.gone']).toBe('some-value')
  sharing = false
  bank.forget(SG)
  expect((await read()).columns).toHaveLength(23)
})

/* ---- codes and links from before the switch ---- */

test('a draft of the older list isn\'t said to be gone', async () => {
  sharing = false
  await ok('publish_draft', { draft: draftOf(await reword(SG, 'Published')) })
  const code = draftOf(await reword(SG, 'Old list'))
  const version = restoreOf(await ok('show_version', { assessment: SG, what: 'questions', version: 1 }))
  sharing = true
  for (const [name, args] of [
    ['show_draft', { draft: code }], ['publish_draft', { draft: code }], ['discard_draft', { draft: code }],
    ['update_questions', { assessment: 'cja', draft: code, changes: [{ question: 'needs', title: 'x' }] }],
    ['restore_version', { restore_code: version }]
  ]) {
    const text = await no(name, args)
    expect(text).toContain('belongs to the older, separate list of questions of the CJA assessment (self-guided audience)')
    expect(text).toContain('still saved unless someone discarded it')
    expect(text).not.toMatch(/—|undefined|no longer exists/)
  }
  expect(db.list('content_versions').filter((r) => r.status === 'draft' && r.assessment === SG)).toHaveLength(1)
  // a skill is still of one audience, so its codes work
  const skill = draftOf(await ok('update_skill', { assessment: 'cja', audience: SG, applies_to: 'this_assessment_only', text: 'Own' }))
  expect(await ok('show_draft', { draft: skill })).toContain('self-guided audience')
})

test('an upload link from before the switch fills the shared list', async () => {
  sharing = false
  const text = await ok('get_question_upload_link', { assessment: SG })
  sharing = true
  const link = /https:\S+/.exec(text)[0]
  const open = (more) => main({ __ow_path: link.slice(link.indexOf('/uploads/')), __ow_headers: { 'content-type': 'application/octet-stream' }, clientSecret: 'client-secret', ...more })
  const page = (await open({ __ow_method: 'get' })).body
  expect(page).toContain('Upload questions for CJA assessment')
  expect(page).not.toContain('audience)')
  const r = await open({ __ow_method: 'post', __ow_body: Buffer.from('Section,Question,Question key,Answer type\nStart here,From a file,needs,Multiple choice\n').toString('base64') })
  expect(r.statusCode).toBe(200)
  const uploads = [...db.data].flatMap(([, docs]) => docs).filter((d) => d.table)
  expect(uploads.map((u) => u.assessment)).toEqual([FL])
  sharing = false
  expect((await open({ __ow_method: 'get' })).body).toContain('Upload questions for CJA self-guided assessment')
})

test('applies_to is about one audience', async () => {
  const about = async () => (await rpc('tools/list', {})).tools.filter((t) => ['update_skill', 'update_template'].includes(t.name)).map((t) => t.inputSchema.properties.applies_to.description)
  for (const text of await about()) {
    expect(text).toContain('only for this audience;')
    expect(text).not.toContain('this assessment;')
  }
  sharing = false
  for (const text of await about()) expect(text).toContain('only for this assessment;')
})

/* ---- the scripts and the catalog ---- */

test('a script can\'t change a set that nothing uses', () => {
  expect(() => checkSetInUse(SG, 'some-namespace')).toThrow('stored under "facilitator-led"')
  for (const key of [FL, AEM]) expect(() => checkSetInUse(key, 'some-namespace')).not.toThrow()
  sharing = false
  expect(() => checkSetInUse(SG, 'some-namespace')).not.toThrow()
})

test('the comparison before switching finds what the shared list lacks', () => {
  expect(compareSets(set(SG), set(FL))).toEqual({ problems: [], wording: [] })
  const shared = JSON.parse(JSON.stringify(set(FL)))
  const of = (id) => shared.find((q) => q.questionId === id)
  of('needs').title = 'Else'
  of('focus').options.pop()
  of('focus').options[0].label = 'Else'
  of('tracked').retired = true
  const { problems, wording } = compareSets(set(SG), shared.filter((q) => q.questionId !== 'goals'))
  expect(problems).toEqual(expect.arrayContaining(['focus: options missing from the shared set: both', 'tracked: retired in the shared set']))
  expect(wording.sort()).toEqual(['focus: option analysis', 'needs: title'])
})

test.each([
  ['a capability of an option', (of) => { of('ai-picks').options[0].capabilities = [] }, /^ai-picks: options with other capabilities/],
  ['a capability of an answer choice', (of) => { of('quantity').choices[0].capabilities = ['connected-data'] }, /^quantity: answer choices with other capabilities/],
  ['the bucket', (of) => { of('focus').bucket = 'x' }, /^focus: has another bucket/],
  ['the items of a question', (of) => { of('quantity').itemsFrom = 'prioritized' }, /^quantity: takes its items/],
  ['what a question is compared with', (of) => { delete of('identity-target').upgradeFrom }, /^identity-target: is compared/],
  ['what a comparison counts for', (of) => { of('identity-target').upgradeCapabilities = [] }, /^identity-target: other upgradeCapabilities/],
  ['the order of a compared question', (of) => { of('identity-target').options.reverse() }, /^identity-target: its options are in another order/],
  ['the order of the one it is compared with', (of) => { of('identity-current').options.reverse() }, /^identity-current: its options are in another order/],
  ['the number of options readiness is counted from', (of) => { of('tracked').options.push({ id: 'extra', label: 'Extra' }) }, /^tracked: 1 more options .* score lower: extra$/],
  ['options that became answer choices', (of) => { const q = of('focus'); q.choices = [q.options.pop()] }, /^focus: options that are answer choices/]
])('the comparison reports %s', (name, change, line) => {
  const shared = JSON.parse(JSON.stringify(set(FL)))
  change((id) => shared.find((q) => q.questionId === id))
  const { problems } = compareSets(set(SG), shared, RULES[SG])
  expect(problems).toEqual([expect.stringMatching(line)])
})

test('the comparison covers retired questions, an empty old set and open drafts', async () => {
  const [own, shared] = [SG, FL].map((key) => JSON.parse(JSON.stringify(set(key))))
  own.find((q) => q.questionId === 'needs').retired = true
  expect(compareSets(own, shared, RULES[SG]).problems).toEqual(['needs: retired, but still asked in the shared set'])
  expect(compareSets(own, shared.filter((q) => q.questionId !== 'needs'), RULES[SG]).problems).toEqual([expect.stringContaining('needs: retired, but still needed')])
  expect(compareSets([], shared, RULES[SG]).problems).toEqual([expect.stringContaining('no questions stored')])
  sharing = false
  await reword(SG, 'Old list')
  expect(draftProblems(db.list('content_versions'), SG)).toEqual([expect.stringContaining(`an open draft of these questions, last changed by ${ADA}`)])
  expect(draftProblems(db.list('content_versions'), FL)).toEqual([])
})

test('the comparison finds a section whose questions have different section numbers', () => {
  const shared = JSON.parse(JSON.stringify(set(FL)))
  expect(sectionProblems(shared)).toEqual([])
  const moved = shared.find((q) => q.section === 'identity')
  moved.sectionOrder += 2
  expect(sectionProblems(shared)).toEqual([expect.stringMatching(/^the section identity has questions with different section numbers \(sectionOrder \d+, \d+\)/)])
  moved.retired = true
  expect(sectionProblems(shared)).toEqual([])
})

test('a second audience for AEM Sites needs only its entry in the catalog to get the same questions', () => {
  jest.isolateModules(() => {
    const catalog = JSON.parse(JSON.stringify(jest.requireActual('../actions/assessments/catalog.json')))
    catalog.assessments.find((a) => a.id === 'aem').audiences.unshift({ id: 'aem-self-guided', type: SG, title: 'x' })
    jest.doMock('../actions/assessments/catalog.json', () => catalog)
    jest.doMock('../actions/lib/features', () => ({ ...jest.requireActual('../actions/lib/features'), enabled: () => true }))
    const sets = require('../actions/lib/question-sets')
    expect([sets.questionSetOf('aem-self-guided'), sets.audiencesOf(AEM)]).toEqual([AEM, ['aem-self-guided', AEM]])
  })
  jest.dontMock('../actions/assessments/catalog.json')
  jest.dontMock('../actions/lib/features')
})

test('the feature is on exactly where environments.json says so, and needs the facilitator page with every question', () => {
  jest.restoreAllMocks()
  const { orgs } = jest.requireActual('../environments.json')
  const known = ['content-mcp', 'facilitator-attendees', features.SHARED_QUESTIONS]
  for (const { features: list = [] } of Object.values(orgs)) {
    expect(known).toEqual(expect.arrayContaining(list))
    expect(new Set(list).size).toBe(list.length)
    // without it the facilitator link opens the page that lacks the added questions
    if (list.includes(features.SHARED_QUESTIONS)) expect(list).toContain('facilitator-attendees')
  }
  for (const { org, namespace } of environments()) expect(features.enabled(features.SHARED_QUESTIONS, namespace)).toBe(hasFeature(org, features.SHARED_QUESTIONS))
})
