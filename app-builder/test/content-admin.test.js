// The admin action's saves and history operations on top of the content store. Orgs without the content-mcp feature
// must save as before, without any history.
jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const { withDb } = require('../actions/lib/db')
const admin = require('../actions/assessments-admin')
const ai = require('../actions/lib/ai')
const questions = require('../actions/lib/questions')
const { createStore, COLLECTION } = require('../actions/lib/versions')
const { environments, hasFeature } = require('../environments')
const { fakeDb, seedBank, question, copy, SG } = require('./fixtures/versions-db')
const { storedIn } = require('./fixtures/features')

const EDITOR = 'ann@example.com'
const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const M = '00000000-0000-4000-8000-00000000000c'
const TEMPLATE = '<h1>{{headline}}</h1>'
const at = '2026-01-01T00:00:00.000Z'
const seed = () => ({
  ...seedBank(),
  app_settings: [
    { key: 'ai', provider: 'bedrock', apiKey: { alg: 'x', data: 'secret' }, apiKeyHint: '1234' },
    { key: 'skill', name: 'Shared', text: 'Shared words', files: [], createdAt: at, updatedAt: at, updatedBy: 'bob' },
    { key: 'template', text: TEMPLATE, createdAt: at, updatedAt: at, updatedBy: 'bob' }
  ],
  ai_prompts: [{ promptId: M, name: 'Main', text: 'Do it', createdAt: at, updatedAt: at, updatedBy: 'bob' }]
})

const namespaceWas = process.env.__OW_NAMESPACE
const feature = (on) => { process.env.__OW_NAMESPACE = environments().find((e) => hasFeature(e.org, 'content-mcp') === on).namespace }
let db
let opened
function use (data = seed()) {
  db = fakeDb(data)
  opened = []
  const client = { collection: (name) => { opened.push(name); return db.client.collection(name) } }
  withDb.mockImplementation((params, fn) => fn(client))
  return createStore(db.client)
}
const run = async (params) => { const { statusCode, body } = await admin.main(params); return { status: statusCode, ...body } }
const post = (op, params) => run({ __ow_method: 'post', op, editor: EDITOR, ...params })
const get = (dataset, params) => run({ dataset, ...params })
const history = async (kind, assessment) => (await get('content-history', { kind, assessment })).items

beforeEach(() => {
  feature(true)
  ;[SG, 'facilitator-led', 'aem-sites'].forEach(questions.forget)
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())
afterAll(() => { process.env.__OW_NAMESPACE = namespaceWas })

const options = [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }]
const q1 = { questionId: 'q1', update: true, title: 'Reworded', required: true, options }
const SAVES = [
  ['question-save', { assessment: SG, question: q1 }, 200],
  ['question-save', { assessment: SG, question: { ...q1, options: options.slice(1) } }, 400],
  ['question-save', { assessment: SG, question: { ...q1, update: false } }, 400],
  ['question-save', { assessment: SG, question: { ...q1, questionId: 'nope' } }, 404],
  ['question-save', { assessment: SG, question: { questionId: 'New One', section: 'one', title: '', type: 'odd' } }, 400],
  ['question-save', { assessment: SG, question: { questionId: 'fresh', section: 'one', title: 'Fresh', type: 'text' } }, 201],
  ['question-save', { assessment: SG, question: { questionId: 'later', section: 'three', title: 'Later', type: 'single', options } }, 400],
  ['question-save', { assessment: SG, question: { questionId: 'later', section: 'three', sectionTitle: 'Three', title: 'Later', type: 'single', options } }, 201],
  ['skill-save', { skill: { name: 'Shared', text: 'New shared words' } }, 200],
  ['skill-save', { assessment: SG, skill: { name: 'Own', text: 'Own words', files: [{ path: 'a.md', text: 'A' }] } }, 200],
  ['skill-save', { assessment: SG, skill: { name: '', text: '' } }, 400],
  ['template-save', { assessment: SG, template: { text: '<p>{{summary}}</p>' } }, 200],
  ['template-save', { assessment: SG, template: { text: '' } }, 400],
  ['template-save', { assessment: SG, clear: true }, 200],
  ['template-save', { assessment: SG, clear: true }, 200],
  ['template-save', { clear: true }, 200],
  ['prompt-save', { prompt: { promptId: M, name: 'Main', text: 'Do it well' } }, 200],
  ['prompt-save', { prompt: { name: 'Zebra', text: 'Unused' } }, 201],
  ['prompt-save', { prompt: { name: '', text: '' } }, 400],
  ['prompt-save', { prompt: { promptId: A, name: 'Gone', text: 'x' } }, 404],
  ['prompt-delete', { promptId: M }, 200],
  ['prompt-delete', { promptId: M }, 404],
  ['prompt-delete', { promptId: 'x' }, 400]
]

test('saves reply and store the same with and without history; without it, the history is never opened', async () => {
  // where the audiences share their questions, only the name they are stored under differs
  const same = (v, set) => JSON.parse(JSON.stringify(v, (k, x) => (k === '_id' ? undefined : x && x.questionId && x.assessment === set ? { ...x, assessment: SG } : x))
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'time').replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, (id) => (id === M ? id : 'id')))
  const results = []
  for (const on of [false, true]) {
    feature(on)
    use()
    const replies = []
    for (const [op, params, status] of SAVES) {
      const res = await post(op, copy(params))
      expect([op, params, res.status]).toEqual([op, params, status])
      replies.push(res)
    }
    expect(opened.includes(COLLECTION)).toBe(on)
    expect(db.data.has(COLLECTION)).toBe(on)
    results.push(same({ replies, live: ['assessment_questions', 'app_settings', 'ai_prompts'].map(db.list) }, storedIn(SG)))
  }
  expect(results[1]).toEqual(results[0])
})

test('every save is a version with its editor', async () => {
  use()
  for (const [op, params] of SAVES.slice(0, 17)) await post(op, copy(params))
  const brief = async (kind, assessment) => (await history(kind, assessment)).map((v) => [v.version, v.source, v.editor])
  expect(await brief('questions', SG)).toEqual([[4, 'save', EDITOR], [3, 'save', EDITOR], [2, 'save', EDITOR], [1, 'first', 'before@example.com']])
  expect(await brief('skill')).toEqual([[2, 'save', EDITOR], [1, 'first', 'bob']])
  expect(await brief('skill', SG)).toEqual([[2, 'save', EDITOR], [1, 'first', '']])
  expect((await history('template', SG)).map((v) => v.none)).toEqual([true, false, true])
  expect((await history('template')).map((v) => v.none)).toEqual([true, false])
  expect(await brief('prompt')).toEqual([[2, 'save', EDITOR], [1, 'first', 'bob']])
  expect(JSON.stringify(db.list(COLLECTION))).not.toMatch(/secret|1234/)
})

test('the shared skill can be restored without touching an assessment’s own', async () => {
  use()
  await post('skill-save', { assessment: SG, skill: { name: 'Own', text: 'Own words' } })
  await post('skill-save', { skill: { name: 'Shared', text: 'Changed' } })
  expect(await post('content-restore', { kind: 'skill', version: 1 })).toMatchObject({ status: 200, version: { version: 3, assessment: null, shared: true, restoredFrom: 1 } })
  expect(db.setting('skill').text).toBe('Shared words')
  expect(db.setting(`skill:${SG}`).text).toBe('Own words')
})

describe('changes to which prompt is first', () => {
  const prompts = () => db.list('ai_prompts').map((p) => p.name).sort()

  test('adding, renaming and deleting are recorded as outside changes, and saves go on from there', async () => {
    use()
    await post('prompt-save', { prompt: { promptId: M, name: 'Main', text: 'v2' } })
    const { prompt: added } = await post('prompt-save', { prompt: { name: 'Alpha', text: 'alpha' } })
    let list = await history('prompt')
    expect(list[0]).toMatchObject({ version: 3, source: 'outside', editor: EDITOR })
    await post('prompt-save', { prompt: { promptId: added.promptId, name: 'Zulu', text: 'alpha' } })
    await post('prompt-delete', { promptId: M })
    list = await history('prompt')
    expect(list.map((v) => [v.version, v.source])).toEqual([[5, 'outside'], [4, 'outside'], [3, 'outside'], [2, 'save'], [1, 'first']])
    expect((await get('content-history', { kind: 'prompt', version: 5 })).version.content).toMatchObject({ promptId: added.promptId, name: 'Zulu' })
    expect((await post('prompt-save', { prompt: { promptId: added.promptId, name: 'Zulu', text: 'last' } })).status).toBe(200)
    expect((await history('prompt'))[0]).toMatchObject({ version: 6, source: 'save' })
    expect(prompts()).toEqual(['Zulu'])
  })

  test('a prompt that isn’t first is saved without a new version', async () => {
    use()
    const { prompt } = await post('prompt-save', { prompt: { name: 'Zebra', text: 'z' } })
    await post('prompt-save', { prompt: { promptId: prompt.promptId, name: 'Zebra', text: 'zz' } })
    expect((await history('prompt')).map((v) => v.version)).toEqual([1])
  })

  test('a save based on a prompt that stopped being the first one meanwhile is refused', async () => {
    use()
    db.hook = (n, op, name) => {
      if (name !== COLLECTION) return
      db.hook = null
      db.data.get('ai_prompts').push({ promptId: B, name: 'Alpha', text: 'theirs' })
    }
    expect(await post('prompt-save', { prompt: { promptId: M, name: 'Main', text: 'mine' } })).toMatchObject({ status: 409, code: 'conflict' })
    expect(db.list('ai_prompts').map((p) => p.text)).toEqual(['Do it', 'theirs'])
  })
})

test('a save that can’t be stored is undone and says so', async () => {
  use()
  db.hook = (n, op, name) => { if (name === 'app_settings') { db.hook = null; throw Error('write refused') } }
  const res = await post('skill-save', { skill: { name: 'Shared', text: 'Changed' } })
  expect(res).toMatchObject({ status: 500, code: 'publish_failed', details: { restored: true } })
  expect(res.error).toMatch(/back as it was/)
  expect(db.setting('skill').text).toBe('Shared words')
})

test('a key that was used before is refused in the question form’s own fields', async () => {
  const store = use()
  const { draft } = await store.startDraft(SG, 'questions', { editor: 'bob' })
  const old = question('used', 'one', 0, 2, { display: 'text', options: [] })
  ;['assessment', 'createdAt', 'updatedAt', 'updatedBy'].forEach((k) => delete old[k])
  const saved = await store.saveDraft(SG, 'questions', { questions: [...draft.content.questions, old] }, { versionId: draft.versionId, revision: 1 })
  await store.discardDraft(SG, 'questions', { versionId: draft.versionId, revision: saved.draft.revision })
  expect(await post('question-save', { assessment: SG, question: { questionId: 'used', section: 'one', title: 'Something else', type: 'text' } }))
    .toMatchObject({ status: 400, errors: { questionId: 'this key is already used' } })
})

describe('drafts and history', () => {
  async function withDraft () {
    const store = use()
    const { draft } = await store.startDraft(SG, 'questions', { editor: 'bob', note: 'Clearer words' })
    const content = copy(draft.content)
    content.questions[1].title = 'From the draft'
    return (await store.saveDraft(SG, 'questions', content, { versionId: draft.versionId, revision: 1, editor: 'bob' })).draft
  }
  const about = { assessment: SG, kind: 'questions' }

  test('a draft is shown with its changes, and published', async () => {
    use()
    expect(await get('content-draft', about)).toMatchObject({ status: 200, draft: null, diff: null, live: { version: null } })
    const { versionId, revision } = await withDraft()
    const shown = await get('content-draft', about)
    expect(shown).toMatchObject({ shared: false, conflict: false, draft: { versionId, revision: 2, editor: 'bob', note: 'Clearer words' }, diff: { changed: [{ question: 'q2' }] }, live: { version: 1 } })
    expect(shown.live).not.toHaveProperty('content')
    expect(shown.draft).not.toHaveProperty('content')
    expect(await post('content-publish', { ...about, versionId: A, revision })).toMatchObject({ status: 409, details: { reason: 'draft_replaced' } })
    expect(await post('content-publish', { ...about, versionId, revision })).toMatchObject({ status: 200, version: { version: 2, publishedBy: EDITOR } })
    expect(db.live('q2').title).toBe('From the draft')
    expect((await get('content-draft', about)).draft).toBeNull()
  })

  test('after a direct save, publishing needs the live version that was seen', async () => {
    const { versionId, revision } = await withDraft()
    await post('question-save', { assessment: SG, question: q1 })
    expect(await get('content-draft', about)).toMatchObject({ conflict: true, liveChanges: { changed: [{ question: 'q1' }] } })
    const refused = await post('content-publish', { ...about, versionId, revision })
    expect(refused).toMatchObject({ status: 409, code: 'conflict', details: { reason: 'live_changed', liveVersion: 2, liveEditor: EDITOR } })
    const overwrite = { version: refused.details.liveVersion, hash: refused.details.liveHash }
    expect((await post('content-publish', { ...about, versionId, revision, overwrite })).status).toBe(200)
  })

  describe.each(['skill', 'template'])('a draft of an own %s made from the shared one', (kind) => {
    const own = { assessment: SG, kind }
    const key = `${kind}:${SG}`
    const saved = () => db.data.get('app_settings').find((d) => d.key === key)
    const words = (text) => (kind === 'skill' ? { name: 'Shared', text, files: [] } : { text: `<p>${text}</p>` })
    const saveShared = (text) => post(`${kind}-save`, { [kind]: words(text) })
    async function ownDraft () {
      const store = use()
      const { draft } = await store.startDraft(SG, kind)
      const { versionId, revision } = (await store.saveDraft(SG, kind, words('Our words'), { versionId: draft.versionId, revision: 1 })).draft
      return { ...own, versionId, revision }
    }

    test('is published with the shared hash from the reply', async () => {
      const id = await ownDraft()
      const shown = await get('content-draft', own)
      expect(shown.sharedHash).toMatch(/^[0-9a-f]{64}$/)
      expect(shown.sharedHash).toBe(shown.draft.baseSharedHash)
      expect(shown.draft.sharedChanged).toBeUndefined()
      expect((await post('content-publish', { ...id, seenShared: shown.sharedHash })).status).toBe(200)
      expect(saved().text).toContain('Our words')
      expect((await get('content-draft', own)).sharedHash).toBeNull()
    })

    test('is refused when the shared one changed since it was seen, until that is seen too', async () => {
      const id = await ownDraft()
      const before = await get('content-draft', own)
      await saveShared('Newer')
      const refused = await post('content-publish', { ...id, seenShared: before.sharedHash })
      expect(refused).toMatchObject({ status: 409, ok: false, code: 'conflict', details: { reason: 'shared_changed' } })
      expect(saved()).toBeUndefined()
      const now = await get('content-draft', own)
      expect(now).toMatchObject({ conflict: false, comparedWith: 'shared', sharedHash: refused.details.sharedHash, draft: { sharedChanged: true, baseSharedHash: before.sharedHash } })
      await saveShared('Newer still')
      expect((await post('content-publish', { ...id, seenShared: now.sharedHash })).details.reason).toBe('shared_changed')
      expect((await post('content-publish', { ...id, seenShared: (await get('content-draft', own)).sharedHash })).status).toBe(200)
      expect(saved().text).toContain('Our words')
    })

    test('is refused with a shared hash that isn’t one', async () => {
      const id = await ownDraft()
      const writes = db.writes
      for (const seenShared of ['', 'abc', 7, {}]) {
        expect(await post('content-publish', { ...id, seenShared })).toMatchObject({ status: 400, errors: { seenShared: expect.any(String) } })
      }
      expect(db.writes).toBe(writes)
    })
  })

  test('a draft is discarded only at the revision that was seen', async () => {
    const { versionId, revision } = await withDraft()
    expect((await post('content-discard', { ...about, versionId, revision: 1 })).status).toBe(409)
    expect((await post('content-discard', { ...about, versionId })).status).toBe(400)
    expect(await post('content-discard', { ...about, versionId, revision })).toMatchObject({ status: 200, discarded: { status: 'discarded' } })
    expect((await post('content-discard', { ...about, versionId, revision })).status).toBe(404)
  })

  test('an earlier version is explained and restored, unless live content is no longer what was seen', async () => {
    use()
    await post('question-save', { assessment: SG, question: q1 })
    await post('question-save', { assessment: SG, question: { questionId: 'fresh', section: 'one', title: 'Fresh', type: 'text' } })
    const old = await get('content-history', { ...about, version: '1' })
    expect(old).toMatchObject({ version: { version: 1 }, changes: null, diff: { changed: [{ question: 'q1' }], retired: [{ question: 'fresh' }] }, live: { version: 3 } })
    expect(old.version.content.questions).toHaveLength(3)
    expect((await get('content-history', { ...about, version: '2' })).changes.changed[0].fields[0]).toMatchObject({ field: 'title', after: 'Reworded' })
    expect(await post('content-restore', { ...about, version: 1, seen: { version: 2, hash: old.live.hash } })).toMatchObject({ status: 409 })
    expect((await post('content-restore', { ...about, version: 1, seen: old.live })).status).toBe(200)
    expect(db.live('fresh').retired).toBe(true)
    const page = await get('content-history', { ...about, limit: '2', offset: '1' })
    expect(page.items.map((v) => v.version)).toEqual([3, 2])
    expect(page.nextOffset).toBe(3)
  })

  test('very large content is left out of the reply', async () => {
    use()
    const files = (c) => Array.from({ length: 13 }, (_, i) => ({ path: `${i}.md`, text: `${c.repeat(299)}\n`.repeat(100) }))
    await post('skill-save', { assessment: SG, skill: { name: 'Big', text: 'x', files: files('é') } })
    expect((await post('skill-save', { assessment: SG, skill: { name: 'Big', text: 'x', files: files('è') } })).status).toBe(200)
    const res = await get('content-history', { assessment: SG, kind: 'skill', version: 2 })
    expect(Buffer.byteLength(JSON.stringify(res))).toBeLessThan(910000)
    expect(res.version).toMatchObject({ version: 2, contentTooLarge: true })
    expect(res.diff.files.changed[0].text).toMatchObject({ added: 100, removed: 100, truncated: true })
  })

  test('second review 2. restoring from the screen’s own reply never replaces a change nobody has seen', async () => {
    use()
    await post('question-save', { assessment: SG, question: q1 })
    db.data.get('assessment_questions')[0].title = 'By a script'
    const { live } = await get('content-history', { ...about, version: '1' })
    expect(live).toEqual({ version: null, hash: expect.any(String) })
    db.data.get('assessment_questions')[0].title = 'By a colleague'
    expect((await post('content-restore', { ...about, version: 1, seen: live })).status).toBe(409)
    expect(db.live('q1').title).toBe('By a colleague')
    const again = await get('content-history', { ...about, version: '1' })
    expect((await post('content-restore', { ...about, version: 1, seen: again.live })).status).toBe(200)
  })

  test('second review 3. a GET never changes anything, whatever its op', async () => {
    const { versionId, revision } = await withDraft()
    await post('question-save', { assessment: SG, question: q1 })
    const before = copy([...db.data])
    const writes = db.writes
    const ask = { ...about, versionId, revision, version: 1 }
    expect(await get('content-history', { ...ask, op: 'content-restore' })).toMatchObject({ status: 200, version: { version: 1 }, live: { version: 2 } })
    expect(await get('content-draft', { ...ask, op: 'content-discard' })).toMatchObject({ status: 200, draft: { versionId } })
    expect(await get('content-draft', { ...ask, op: 'content-publish' })).toMatchObject({ status: 200, conflict: true })
    const inputs = { ...ask, question: { ...q1, title: 'By GET' }, skill: { name: 'x', text: 'x' }, template: TEMPLATE, prompt: { name: 'x', text: 'x' }, promptId: M, id: A, responseId: A, analysisId: A, errorId: A, add: { email: 'x@example.com' } }
    for (const op of ['question-save', 'settings-save', 'prompt-save', 'prompt-delete', 'skill-save', 'template-save', 'mcp-access-save', 'llm-delete', 'llm-rerun', 'ai-send', 'answer-error-delete', 'delete']) {
      await run({ ...inputs, op })
      for (const dataset of ['questions', 'settings', 'assessments', 'answer-errors', 'content-history', 'mcp-access', 'llm-log', 'ai-analyses']) await get(dataset, { ...inputs, op })
    }
    expect(db.writes).toBe(writes)
    expect(copy([...db.data]).filter(([, docs]) => docs.length)).toEqual(before)
  })

  test('second review 5. replies about a very large question bank fit, and say what they leave out', async () => {
    const long = (c, n) => `${c} `.repeat(n / 2).trim()
    const bankOf = (c) => Array.from({ length: 1000 }, (_, i) => question(`q${i}`, `s${i % 40}`, i % 40, i, {
      title: long(c, 480), options: Array.from({ length: 12 }, (x, n) => ({ id: `o${n}`, label: long(c, 100) }))
    }))
    const content = (c) => ({ questions: bankOf(c).map(({ assessment, createdAt, updatedAt, updatedBy, ...q }) => q) })
    const store = use({ ...seed(), assessment_questions: bankOf('a') })
    const { draft } = await store.startDraft(SG, 'questions')
    const saved = (await store.saveDraft(SG, 'questions', content('b'), { versionId: draft.versionId, revision: 1 })).draft
    const fits = (res, status) => {
      expect(res.status).toBe(status)
      expect(Buffer.byteLength(JSON.stringify(res))).toBeLessThan(1000000)
      return res
    }
    const cut = { summary: '1000 questions changed', truncated: true }
    expect(fits(await get('content-draft', about), 200).diff).toMatchObject(cut)
    await store.saveLive(SG, 'questions', content('c'))
    const shown = fits(await get('content-draft', about), 200)
    expect(shown).toMatchObject({ diff: cut, liveChanges: cut, conflict: true })
    expect(shown.diff.changed.length).toBeGreaterThan(0)
    const id = { ...about, versionId: saved.versionId, revision: saved.revision }
    const refused = fits(await post('content-publish', id), 409)
    expect(refused.details.diff).toMatchObject(cut)
    expect(fits(await post('content-publish', { ...id, overwrite: { version: refused.details.liveVersion, hash: refused.details.liveHash } }), 200).diff).toMatchObject(cut)
    expect(fits(await get('content-history', { ...about, version: '1' }), 200)).toMatchObject({ diff: cut, version: { contentTooLarge: true } })
    expect(fits(await post('content-restore', { ...about, version: 1 }), 200).diff).toMatchObject(cut)
    // a small change to a large bank is shown in full
    await post('question-save', { assessment: SG, question: { ...q1, options: bankOf('a')[1].options.map((o) => ({ key: o.id, label: o.label })), title: 'Short' } })
    expect((await get('content-history', { ...about, version: '5' })).changes).toEqual(expect.not.objectContaining({ truncated: true }))
  }, 60000)

  test('wrong requests are refused, and without the feature it is all a 404 that opens nothing', async () => {
    use()
    expect((await get('content-history', { assessment: SG, kind: 'ai' })).status).toBe(400)
    expect((await get('content-history', { kind: 'questions' })).status).toBe(400)
    expect((await get('content-draft', { assessment: 'nope', kind: 'skill' })).status).toBe(400)
    expect((await get('content-history', { ...about, version: '9' })).status).toBe(404)
    expect((await run({ ...about, op: 'content-restore', version: 1 })).status).toBe(400)
    feature(false)
    opened = []
    for (const dataset of ['content-history', 'content-draft']) expect((await get(dataset, about)).status).toBe(404)
    for (const op of ['content-restore', 'content-publish', 'content-discard']) expect((await post(op, about)).status).toBe(404)
    expect(opened).toEqual([])
  })
})

test.each([
  ['nothing has a title or order', () => true, { sectionOrder: 0, order: 2 }],
  ['only this section has none', (q) => q.section === 'one', { sectionOrder: 0, order: 2 }],
  ['one question has none', (q) => q.questionId === 'q1', { sectionOrder: 0, order: 2 }]
])('second review 4. a question can be added when %s', async (what, bare, place) => {
  const add = { assessment: SG, question: { questionId: 'fresh', section: 'one', title: 'Fresh', type: 'text' } }
  for (const on of [false, true]) {
    feature(on)
    const data = seed()
    data.assessment_questions.filter((q) => q.assessment === storedIn(SG) && bare(q)).forEach((q) => ['sectionTitle', 'sectionOrder', 'order'].forEach((k) => delete q[k]))
    use(data)
    questions.forget(SG)
    expect(await post('question-save', add)).toMatchObject({ status: 201, created: true, question: { questionId: 'fresh' } })
    const sections = questions.publicSections(await questions.sectionsOf(db.client, SG))
    expect(sections.map((s) => s.questions.map((q) => q.question))).toEqual([['q1', 'q2', 'fresh'], ['q3']])
    if (on) expect(db.live('fresh')).toMatchObject(place)
  }
})

test('second review 6. responses get an index for the answer check only where there is a history', async () => {
  for (const on of [false, true]) {
    feature(on)
    use()
    // indexes are made once per process, so with modules that have made none yet
    jest.resetModules()
    require('../actions/lib/db').withDb.mockImplementation((params, fn) => fn(db.client))
    expect((await require('../actions/assessments-admin').main({ __ow_method: 'post', op: 'question-save', assessment: SG, question: q1 })).statusCode).toBe(200)
    const made = db.indexes.filter((i) => JSON.stringify(i.spec) === JSON.stringify({ assessment: 1, updatedAt: -1 })).map((i) => i.name)
    expect(made).toEqual(on ? [require('../actions/guided-discovery/schema').COLLECTION, require('../actions/assessments/schema').COLLECTION] : [])
  }
})

test('retired questions count in a profile’s progress and go to Claude only when they were answered', async () => {
  // the source is a page that asks every question of the set, so what is left out is left out because it is retired
  const response = (answers) => ({ responseId: A, submissionId: B, assessment: SG, source: { source: 'app-builder:/self-guided-shared.html' }, status: 'in_progress', createdAt: at, updatedAt: at, progress: { completed: [] }, sections: { one: { answers } } })
  const load = async (answers) => {
    const data = seedBank()
    data.assessment_questions[1].retired = true
    data.assessment_questions[2].retired = true
    use({ ...data, assessments: [], [require('../actions/assessments/schema').COLLECTION]: [{ submissionId: B, assessment: SG, createdAt: at }], [require('../actions/guided-discovery/schema').COLLECTION]: [response(answers)] })
    questions.forget(SG)
    const input = ai.buildInput({ assessment: SG, response: response(answers), sections: await questions.sectionsOf(db.client, SG) })
    return { run: (await get('assessments')).items[0].run, input }
  }
  const without = await load({ q1: ['yes'] })
  expect(without.run).toMatchObject({ answered: 1, totalQuestions: 1, totalSections: 1 })
  expect(without.input).not.toMatch(/Title q2|Section two/)
  const answered = await load({ q1: ['yes'], q2: ['no'] })
  expect(answered.run).toMatchObject({ answered: 2, totalQuestions: 2, totalSections: 1 })
  expect(answered.input).toContain('Title q2')
})
