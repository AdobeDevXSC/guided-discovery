// Everything outside the content store that decides, or fills a form, from a list. On the real service a list can be a
// moment old (see lagging in the fixture); here it is always older than what a test just saved.
jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
jest.mock('openwhisk', () => () => ({ actions: { invoke: async () => ({}) } }))
const { withDb } = require('../actions/lib/db')
const admin = require('../actions/assessments-admin')
const ai = require('../actions/lib/ai')
const guide = require('../actions/lib/guide')
const downloads = require('../actions/mcp/downloads')
const { loadQuestions } = require('../actions/mcp/content')
const showPrompt = require('../actions/mcp/tools').find((t) => t.name === 'show_prompt')
const imports = require('../actions/mcp/import/store')
const bank = require('../actions/lib/questions')
const profileQuestions = require('../actions/lib/profile-questions')
const { COLLECTION: RESPONSES } = require('../actions/guided-discovery/schema')
const { createStore } = require('../actions/lib/versions')
const { environments, hasFeature } = require('../environments')
const { fakeDb, lagging, seedBank, SG } = require('./fixtures/versions-db')

const uuid = (n) => `00000000-0000-4000-8000-00000000000${n}`
const [MAIN, RESPONSE] = [uuid(1), uuid(2)]
const at = '2026-01-01T00:00:00.000Z'
const LAG_MS = 60000
const namespaceWas = process.env.__OW_NAMESPACE
const feature = (on) => { process.env.__OW_NAMESPACE = environments().find((e) => hasFeature(e.org, 'content-mcp') === on).namespace }
let db
let client
let lag
let reads
let refuse // the reads that fail: a pattern for the filter as JSON

beforeEach(() => {
  feature(true)
  bank.forget(SG)
  lag = LAG_MS
  reads = {}
  refuse = null
  db = fakeDb({
    ...seedBank(),
    app_settings: [{ key: 'ai', provider: 'bedrock', apiKey: { data: 'x' } }, { key: 'skill', name: 'Shared', text: 'Shared words', files: [] }],
    ai_prompts: [{ promptId: MAIN, name: 'Main', text: 'Do it', createdAt: at, updatedAt: at }],
    profile_questions: profileQuestions.defaults(at),
    [ai.ANALYSES_COLLECTION]: [],
    [RESPONSES]: [{ responseId: RESPONSE, assessment: SG, status: 'completed', completedAt: at, sections: {} }]
  })
  const slow = lagging(db, { ms: () => lag, reads, primary: true })
  client = {
    collection: (name) => {
      const col = slow.collection(name)
      return {
        ...col,
        findOne: async (filter) => {
          if (refuse && refuse.test(JSON.stringify(filter))) throw Error('unknown operator')
          return col.findOne(filter)
        }
      }
    }
  }
  withDb.mockImplementation((params, fn) => fn(client))
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())
afterAll(() => {
  if (namespaceWas === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = namespaceWas
})

const run = async (params) => { const { statusCode, body } = await admin.main(params); return { status: statusCode, ...body } }
const post = (op, params) => run({ __ow_method: 'post', op, editor: 'ann@example.com', ...params })
const get = (dataset, params) => run({ dataset, ...params })
const savePrompt = (name, text, promptId) => post('prompt-save', { prompt: { name, text, promptId } })
const used = async () => (await guide.loadConfiguration(client, SG)).prompt
const reword = (title) => post('question-save', { assessment: SG, question: { questionId: 'q1', update: true, title, required: true, options: [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }] } })
const titleIn = (docs) => docs.find((q) => q.questionId === 'q1').title

describe.each([['with', true], ['without', false]])('prompts in an org %s the content tools', (_, on) => {
  beforeEach(() => feature(on))

  test('a prompt that was just added can be edited and deleted, and the form shows it', async () => {
    const { status, prompt } = await savePrompt('Zebra', 'Second')
    expect(status).toBe(201)
    expect(await savePrompt('Zebra', 'Better', prompt.promptId)).toMatchObject({ status: 200 })
    expect((await get('settings')).prompts.map((p) => p.text)).toEqual(['Do it', 'Better'])
    expect(await post('prompt-delete', { promptId: prompt.promptId })).toMatchObject({ status: 200 })
    expect((await get('settings')).prompts.map((p) => p.promptId)).toEqual([MAIN])
  })

  test('a guide uses the prompt that is first now: just reworded, added, renamed or deleted', async () => {
    await savePrompt('Main', 'Do it well', MAIN)
    expect((await used()).text).toBe('Do it well')
    const { prompt } = await savePrompt('Another', 'Comes first')
    expect((await used()).text).toBe('Comes first')
    await savePrompt('Zebra', 'Comes last', prompt.promptId)
    expect((await used()).promptId).toBe(MAIN)
    await post('prompt-delete', { promptId: MAIN })
    expect((await used()).promptId).toBe(prompt.promptId)
  })

  test('a guide still gets its prompt when the database can’t look for new ones', async () => {
    await savePrompt('Main', 'Do it well', MAIN)
    refuse = /\$nin/
    expect((await used()).text).toBe('Do it well')
  })

  test('a prompt that can’t be read again is used and shown as listed, but not saved or deleted', async () => {
    refuse = /promptId/
    expect((await used()).text).toBe('Do it')
    expect((await get('settings')).prompts.map((p) => p.text)).toEqual(['Do it'])
    expect(await showPrompt.handler({ client, args: {} })).toContain('Do it')
    await expect(guide.currentPrompts(client, [MAIN])).rejects.toThrow('unknown operator')
    if (!on) return // there both go by the id alone, without reading the prompts first
    expect((await savePrompt('Main', 'Do it well', MAIN)).status).toBe(500)
    expect((await post('prompt-delete', { promptId: MAIN })).status).toBe(500)
    expect(db.list('ai_prompts')).toMatchObject([{ promptId: MAIN, text: 'Do it' }])
  })
})

test('deleting the first prompt right after adding another one leaves that one in use, with a correct history', async () => {
  const { prompt } = await savePrompt('Zebra', 'Second')
  expect(await post('prompt-delete', { promptId: MAIN })).toMatchObject({ status: 200 })
  const { live, draft } = await createStore(client).getState('', 'prompt')
  expect({ content: live.content, draft }).toMatchObject({ content: { promptId: prompt.promptId, text: 'Second' }, draft: null })
  expect(await showPrompt.handler({ client, args: {} })).toContain('Second')
})

test('forms, copies and files of questions have what was just saved, published or restored', async () => {
  const everywhere = async () => {
    const list = await get('questions', { assessment: SG })
    const params = { clientSecret: 'test-secret' }
    const path = downloads.linkTo(SG, params).replace(/.*(?=\/downloads\/)/, '')
    return [titleIn(list.items), titleIn(await loadQuestions(client, SG)), (await downloads.serve({ ...params, __ow_path: path })).body]
  }
  const shows = async (title) => {
    const [form, copy, file] = await everywhere()
    expect([form, copy]).toEqual([title, title])
    expect(file).toContain(title)
  }
  await reword('Second wording')
  await shows('Second wording')
  expect(await post('question-save', { assessment: SG, question: { questionId: 'new', section: 'two', title: 'Brand new', type: 'text' } })).toMatchObject({ status: 201 })
  const { items } = await get('questions', { assessment: SG })
  expect(items.map((q) => q.questionId)).toEqual(['q1', 'q2', 'q3', 'new'])
  expect(items[0]).toMatchObject({ updatedBy: 'ann@example.com' })

  const store = createStore(client)
  const { live } = await store.getState(SG, 'questions')
  await post('content-restore', { assessment: SG, kind: 'questions', version: 1, seen: { version: live.version, hash: live.hash } })
  await shows('Title q1')
})

test('questions are only read one by one when a list is behind', async () => {
  const readsOf = async (fn) => { reads.assessment_questions = 0; await fn(); return reads.assessment_questions }
  const look = () => createStore(client).getState(SG, 'questions')
  const form = () => get('questions', { assessment: SG })
  expect(await readsOf(form)).toBe(await readsOf(look))
  await reword('Second wording')
  expect(await readsOf(form)).toBe(await readsOf(look) + 1)
  lag = 0
  expect(await readsOf(form)).toBe(await readsOf(look))
})

test.each(['$nin', '$gt'])('questions are still shown when the database refuses %s, but not saved, published or copied', async (operator) => {
  const store = createStore(client)
  const draft = await store.startDraft(SG, 'questions', { editor: 'ann' })
  lag = 0
  // the documents are not in page order
  db.data.get('assessment_questions').reverse()
  const before = db.list('assessment_questions')
  refuse = operator === '$nin' ? /\$nin/ : /\$gt"/
  const { status, items } = await get('questions', { assessment: SG })
  expect({ status, keys: items.map((q) => q.questionId) }).toEqual({ status: 200, keys: ['q1', 'q2', 'q3'] })
  for (const name of ['show_questions', 'list_assessments', 'explain_scoring', 'list_question_downloads']) {
    const tool = require('../actions/mcp/tools').find((t) => t.name === name)
    expect(await tool.handler({ client, args: { assessment: SG }, params: { clientSecret: 's' }, user: {} })).toEqual(expect.anything())
  }
  const path = downloads.linkTo(SG, { clientSecret: 's' }).replace(/.*(?=\/downloads\/)/, '')
  expect((await downloads.serve({ clientSecret: 's', __ow_path: path })).body).toContain('Title q1')

  expect((await reword('Second wording')).status).toBe(500)
  await expect(store.publish(SG, 'questions', { versionId: draft.versionId, revision: draft.revision, editor: 'ann' })).rejects.toThrow()
  await expect(loadQuestions(client, SG)).rejects.toThrow('unknown operator')
  expect(db.list('assessment_questions')).toEqual(before)
})

test('RFI fields show what was just saved', async () => {
  const [{ questionId, options }] = (await get('profile-questions')).items
  const question = { questionId, update: true, title: 'New label', options }
  expect(await post('profile-question-save', { question })).toMatchObject({ status: 200 })
  const { items } = await get('profile-questions')
  expect(items).toHaveLength(profileQuestions.defaults().length)
  expect(items.find((q) => q.questionId === questionId).title).toBe('New label')
})

test('a response is sent to Claude once at a time, and again when that one is done', async () => {
  const send = () => post('ai-send', { responseId: RESPONSE })
  const first = await send()
  expect(first.status).toBe(201)
  const again = () => post('llm-rerun', { analysisId: first.analysis.analysisId })
  expect([(await send()).status, (await again()).status]).toEqual([409, 409])
  await client.collection(ai.ANALYSES_COLLECTION).updateOne({ analysisId: first.analysis.analysisId }, { $set: { status: 'running' } })
  expect((await send()).status).toBe(409)
  await client.collection(ai.ANALYSES_COLLECTION).updateOne({ analysisId: first.analysis.analysisId }, { $set: { status: 'done' } })
  expect((await again()).status).toBe(201)
  expect(db.list(ai.ANALYSES_COLLECTION)).toHaveLength(2)
})

test('an analysis that a list still shows as running doesn’t block the next one', async () => {
  lag = 0
  const { analysis } = await post('ai-send', { responseId: RESPONSE })
  lag = LAG_MS
  await client.collection(ai.ANALYSES_COLLECTION).updateOne({ analysisId: analysis.analysisId }, { $set: { status: 'done' } })
  expect((await post('ai-send', { responseId: RESPONSE })).status).toBe(201)
})

test.each([
  ['and the times can be compared', null, 409],
  ['as before when times can’t be compared', /\$gte/, 201]
])('a stuck analysis doesn’t hide one that was just queued, %s', async (_, refused, expected) => {
  db.data.get(ai.ANALYSES_COLLECTION).push({ analysisId: uuid(3), responseId: RESPONSE, status: 'queued', createdAt: at })
  expect((await post('ai-send', { responseId: RESPONSE })).status).toBe(201)
  refuse = refused
  expect((await post('ai-send', { responseId: RESPONSE })).status).toBe(expected)
})

test('without comparing times, a running analysis still blocks the next one', async () => {
  refuse = /\$gte/
  expect((await post('ai-send', { responseId: RESPONSE })).status).toBe(201)
  expect((await post('ai-send', { responseId: RESPONSE })).status).toBe(409)
})

describe('imports in quick succession', () => {
  const owner = 'owner-1'
  const upload = (id) => imports.addUpload(client, { id, owner, assessment: SG, table: [['a', id]] })
  const kept = (field) => db.list(imports.COLLECTION).filter((d) => d[field]).map((d) => d._id)
  // each is stored a moment after the one before it
  const clock = () => {
    let now = Date.now()
    jest.spyOn(Date, 'now').mockImplementation(() => { now += 10; return now })
  }

  test('no more than the latest few uploads and previews are kept, and a link works once', async () => {
    clock()
    const ids = Array.from({ length: imports.KEEP_LATEST + 4 }, (_, i) => `u${i}`)
    for (const id of ids) expect(await upload(id)).toBe(true)
    expect(kept('table')).toEqual(ids.slice(-imports.KEEP_LATEST).map((id) => `upload:${id}`))
    expect([await upload('u0'), await upload(ids[ids.length - 1])]).toEqual([false, false])
    const previews = []
    for (let i = 0; i < imports.KEEP_LATEST + 4; i += 1) previews.push(await imports.addPreview(client, { owner, assessment: SG, plan: { i } }))
    expect(kept('plan')).toEqual(previews.slice(-imports.KEEP_LATEST).map((id) => `preview:${id}`))
  })

  test('an upload that was just used doesn’t push out one that is still waiting', async () => {
    clock()
    lag = 0
    for (let i = 0; i < imports.KEEP_LATEST; i += 1) await upload(`u${i}`)
    lag = LAG_MS
    await imports.finish(client, 'none', 'u4')
    await upload('u5')
    expect(kept('table')).toEqual(['upload:u0', 'upload:u1', 'upload:u2', 'upload:u3', 'upload:u5'])
  })
})

test('an org without the content tools reads its questions as before, without a history', async () => {
  feature(false)
  db.data.set('assessment_questions', seedBank().assessment_questions)
  lag = 0
  const opened = jest.spyOn(client, 'collection')
  expect(await reword('Second wording')).toMatchObject({ status: 200 })
  reads.assessment_questions = 0
  const { items } = await get('questions', { assessment: SG })
  expect(reads.assessment_questions).toBe(0)
  expect(items).toEqual(db.list('assessment_questions').filter((q) => q.assessment === SG))
  await get('settings')
  await guide.loadConfiguration(client, SG)
  expect(opened.mock.calls.flat()).not.toContain('content_versions')
})
