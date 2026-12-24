const { createStore, ContentError, COLLECTION, MAX_NOTE } = require('../actions/lib/versions')
const bank = require('../actions/lib/versions-questions')
const questions = require('../actions/lib/questions')
const guide = require('../actions/lib/guide')
const { validateStructured } = require('../actions/guided-discovery/schema')
const diffs = require('../actions/lib/versions-diff')
const { diffText } = require('../actions/lib/versions-diff')
const { fakeDb, question, seedBank, copy, SG } = require('./fixtures/versions-db')
const FIXTURE = require('./fixtures/self-guided-questions.json')

function setup (seed = seedBank(), dbOptions = {}, storeOptions = {}) {
  const db = fakeDb(seed, dbOptions)
  let time = Date.parse('2026-10-01T10:00:00.000Z')
  let n = 0
  // a caller sends the versionId of the draft it has seen: the last one, unless a test gives another
  const seen = {}
  const withDraftId = (store) => {
    const draftId = (assessment, kind) => {
      const draft = db.list(COLLECTION).find((d) => d.record === 'draft' && d.kind === kind && [assessment, '*'].includes(d.assessment))
      if (draft) seen[kind] = draft.versionId
      return seen[kind]
    }
    const { saveDraft, publish, discardDraft } = store
    return {
      ...store,
      saveDraft: (a, k, content, opts) => saveDraft(a, k, content, { versionId: draftId(a, k), ...opts }),
      publish: (a, k, opts) => publish(a, k, { versionId: draftId(a, k), ...opts }),
      discardDraft: (a, k, opts) => discardDraft(a, k, { versionId: draftId(a, k), ...opts })
    }
  }
  const make = (more = {}) => withDraftId(createStore(db.client, {
    now: () => new Date(time += 10),
    uuid: () => `00000000-0000-4000-8000-${String(n += 1).padStart(12, '0')}`,
    sleep: async () => {},
    ...storeOptions,
    ...more
  }))
  return { db, store: make(), make, tick: (ms) => { time += ms } }
}

const fails = async (promise) => {
  let result
  try { result = await promise } catch (e) {
    if (!(e instanceof ContentError)) throw e
    return e
  }
  throw Error(`expected a failure, got ${JSON.stringify(result)}`)
}
const edited = (content, id, changes) => {
  const res = bank.updateQuestion(content, id, changes, { assessment: SG })
  expect(res.errors).toEqual({})
  return res.content
}
// a draft of the questions with two changed questions and a new one, so a publish is three live writes
async function readyDraft (store) {
  const { draft } = await store.startDraft(SG, 'questions', { editor: 'ann@example.com' })
  let content = edited(draft.content, 'q1', { title: 'New one' })
  content = edited(content, 'q3', { title: 'New three' })
  content = bank.addQuestion(content, { title: 'Fresh', type: 'text', section: 'two' }).content
  return (await store.saveDraft(SG, 'questions', content, { revision: 1, editor: 'ann@example.com' })).draft
}
const liveWrite = (op, name) => name !== COLLECTION
// without the time, which putting something back renews
const publishedBank = (db) => db.list('assessment_questions').map(({ _id, updatedAt, ...q }) => q)

beforeEach(() => { [SG, 'aem-sites', 'facilitator-led'].forEach(questions.forget) })

describe('drafts', () => {
  test('first use records the live content as version 1, with who saved it', async () => {
    const { db, store } = setup()
    expect((await store.getState(SG, 'questions')).live).toMatchObject({ version: null, changedOutside: false, editor: 'before@example.com' })
    expect(db.writes).toBe(0)
    const { draft, created } = await store.startDraft(SG, 'questions', { editor: 'ann@example.com' })
    expect(created).toBe(true)
    expect(draft).toMatchObject({ baseVersion: 1, revision: 1, status: 'draft', shared: false })
    const { items } = await store.history(SG, 'questions')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ version: 1, status: 'published', editor: 'before@example.com', note: 'Content before history was turned on' })
    expect(items[0]).not.toHaveProperty('content')
    expect((await store.getVersion(SG, 'questions', 1)).content.questions.map((q) => q.questionId)).toEqual(['q1', 'q2', 'q3'])
  })

  test('two people starting a draft at the same time share one', async () => {
    const { db, make } = setup()
    const results = await Promise.all([make().startDraft(SG, 'questions', { editor: 'a' }), make().startDraft(SG, 'questions', { editor: 'b' })])
    expect(results.map((r) => r.created).sort()).toEqual([false, true])
    expect(results[0].draft.versionId).toBe(results[1].draft.versionId)
    expect(db.list(COLLECTION).filter((d) => d.record === 'draft')).toHaveLength(1)
  })

  test('the draft key alone keeps a second draft out, even without the lock', async () => {
    const { db, store } = setup()
    db.hook = (n, op, name, [doc]) => {
      if (op !== 'insert' || doc.record !== 'draft') return
      db.hook = null
      db.data.get(COLLECTION).push({ ...copy(doc), versionId: 'someone-else', editor: 'bob' })
    }
    const res = await store.startDraft(SG, 'questions', { editor: 'ann' })
    expect(res).toMatchObject({ created: false, draft: { versionId: 'someone-else' } })
  })

  test.each(['count', 'throw'])('a save based on an older revision is refused and nothing is lost (no match: %s)', async (noMatch) => {
    const { store } = setup(seedBank(), { noMatch })
    const { draft } = await store.startDraft(SG, 'questions', { editor: 'ann' })
    await store.saveDraft(SG, 'questions', edited(draft.content, 'q1', { title: 'By Ann' }), { revision: 1, editor: 'ann' })
    const e = await fails(store.saveDraft(SG, 'questions', edited(draft.content, 'q1', { title: 'By Bob' }), { revision: 1, editor: 'bob' }))
    expect(e).toMatchObject({ code: 'conflict', details: { reason: 'draft_changed', currentRevision: 2, editor: 'ann' } })
    expect(e.details.diff.changed[0].fields[0]).toEqual({ field: 'title', before: 'By Ann', after: 'By Bob' })
    const { draft: kept } = await store.getState(SG, 'questions')
    expect(kept).toMatchObject({ revision: 2, editor: 'ann' })
    expect(kept.content.questions[0].title).toBe('By Ann')
  })

  test('bad content is refused by field: removed questions and options, fixed settings, unknown types, long notes', async () => {
    const { store } = setup()
    const { draft } = await store.startDraft(SG, 'questions')
    const save = (change, more = {}) => {
      const content = copy(draft.content)
      change(content.questions)
      return fails(store.saveDraft(SG, 'questions', content, { revision: 1, ...more }))
    }
    const errors = async (change) => { const e = await save(change); expect(e.code).toBe('invalid'); return Object.keys(e.details.errors) }
    expect(await errors((q) => q.pop())).toEqual(['questions.q3'])
    expect(await errors((q) => q[0].options.pop())).toEqual(['questions.q1.options'])
    expect(await errors((q) => { q[0].display = 'text' })).toContain('questions.q1.display')
    expect(await errors((q) => { q[0].section = 'two' })).toContain('questions.q1.section')
    expect(await errors((q) => { q[0].bucket = 'other' })).toEqual(['questions.q1.bucket'])
    expect(await errors((q) => q.push({ ...q[0], questionId: 'q9' }))).toEqual(['questions.q9.bucket'])
    expect(await errors((q) => q.push({ ...q[1], questionId: 'q9', display: 'slider' }))).toEqual(['questions.q9.display'])
    expect(await errors((q) => q.forEach((x) => { x.retired = true }))).toEqual(['questions'])
    expect((await save(() => {}, { note: 'x'.repeat(MAX_NOTE + 1) })).message).toMatch(/note is too long/)
  })

  test('discarding keeps a copy in the history and leaves live content alone', async () => {
    const { db, store } = setup()
    const before = publishedBank(db)
    const draft = await readyDraft(store)
    expect((await fails(store.discardDraft(SG, 'questions', { revision: 1 }))).code).toBe('conflict')
    await store.discardDraft(SG, 'questions', { revision: 2, editor: 'ann' })
    expect((await store.getState(SG, 'questions')).draft).toBeNull()
    expect(publishedBank(db)).toEqual(before)
    expect((await store.getVersion(SG, 'questions', draft.versionId))).toMatchObject({ status: 'discarded', content: draft.content, summary: '1 question added, 2 questions changed' })
    expect((await fails(store.publish(SG, 'questions', { revision: 2 }))).code).toBe('not_found')
  })
})

describe('publish', () => {
  test.each(['count', 'throw'])('writes only what changed, keeps seeded settings and clears the draft (no match: %s)', async (noMatch) => {
    const { db, store } = setup(seedBank(), { noMatch })
    const [, q2, , other] = db.list('assessment_questions')
    await questions.sectionsOf(db.client, SG)
    await readyDraft(store)
    db.log.length = 0
    const res = await store.publish(SG, 'questions', { revision: 2, editor: 'pat@example.com', note: 'Spring update' })
    expect(res.version).toMatchObject({ version: 2, status: 'published', publishedBy: 'pat@example.com', note: 'Spring update' })
    expect(res.diff).toMatchObject({ added: [{ question: 'fresh' }], summary: '1 question added, 2 questions changed' })
    expect(db.log.filter((l) => liveWrite(l.op, l.name))).toHaveLength(3)
    expect(db.live('q1')).toMatchObject({ title: 'New one', bucket: 'seeded', updatedBy: 'pat@example.com', createdAt: '2026-01-01T00:00:00.000Z', options: [{ id: 'yes', capabilities: ['cap-a'], bucket: 'x' }, {}] })
    expect(db.live('q2')).toEqual(q2)
    expect(db.live('q1', 'aem-sites')).toEqual(other)
    expect(db.live('fresh')).toMatchObject({ assessment: SG, section: 'two', order: 1, display: 'text' })
    // the cached bank was dropped
    expect((await questions.sectionsOf(db.client, SG)).get('one').data.questions[0].title).toBe('New one')
    const state = await store.getState(SG, 'questions')
    expect(state).toMatchObject({ draft: null, publishing: null, live: { version: 2, changedOutside: false } })
    const stored = db.list(COLLECTION).find((d) => d.version === 2)
    expect(stored).not.toHaveProperty('previous')
  })

  test('a live change made elsewhere is recorded, and publishing over it needs confirmation', async () => {
    const { db, store } = setup()
    await readyDraft(store)
    const raw = db.data.get('assessment_questions')
    raw[1].title = 'Changed by a script'
    raw.push(question('q4', 'two', 1, 5))
    const e = await fails(store.publish(SG, 'questions', { revision: 2, editor: 'pat' }))
    expect(e).toMatchObject({ code: 'conflict', details: { reason: 'live_changed', baseVersion: 1, liveVersion: 2 } })
    expect(e.details.diff).toMatchObject({ added: [{ question: 'q4' }], changed: [{ question: 'q2' }] })
    expect((await store.getVersion(SG, 'questions', 2))).toMatchObject({ note: 'Changed outside the content tools', source: 'outside' })
    expect((await store.getState(SG, 'questions')).draft.conflict).toBe(true)
    expect((await store.diffDraft(SG, 'questions')).liveChanges.added).toHaveLength(1)

    const { liveVersion: version, liveHash: hash } = e.details
    expect((await fails(store.publish(SG, 'questions', { revision: 2, overwrite: { version, hash: 'old' } }))).code).toBe('conflict')
    const res = await store.publish(SG, 'questions', { revision: 2, overwrite: { version, hash } })
    expect(res.version.version).toBe(3)
    expect(res.warnings).toContainEqual(expect.objectContaining({ code: 'kept-from-live', question: 'q4' }))
    expect(db.live('q4')).toBeTruthy()
    expect(db.live('q2').title).toBe('Title q2')
  })

  test('a draft can be moved on top of the live content that was seen', async () => {
    const { db, store } = setup()
    const draft = await readyDraft(store)
    db.data.get('assessment_questions').push(question('q4', 'two', 1, 5))
    const { details } = await fails(store.publish(SG, 'questions', { revision: 2 }))
    const { draft: moved } = await store.saveDraft(SG, 'questions', draft.content, { revision: 2, rebase: { version: details.liveVersion, hash: details.liveHash } })
    expect(moved).toMatchObject({ baseVersion: 2, revision: 3 })
    expect((await store.publish(SG, 'questions', { revision: 3 })).version.version).toBe(3)
    expect(db.live('q4')).toBeTruthy()
  })

  test.each([1, 2, 3])('when live write %i fails, everything goes back and the attempt is marked failed', async (nth) => {
    const { db, store } = setup()
    const before = publishedBank(db)
    await readyDraft(store)
    let seen = 0
    db.hook = (n, op, name) => { if (liveWrite(op, name) && (seen += 1) === nth) throw Error('write refused') }
    const e = await fails(store.publish(SG, 'questions', { revision: 2 }))
    expect(e).toMatchObject({ code: 'publish_failed', details: { restored: true, version: 2, cause: 'write refused' } })
    expect(publishedBank(db)).toEqual(before)
    db.hook = null
    expect((await store.history(SG, 'questions')).items[0]).toMatchObject({ version: 2, status: 'failed' })
    // the draft is still there and the next try gets a new number
    expect((await store.publish(SG, 'questions', { revision: 2 })).version.version).toBe(3)
  })

  test('a write that is accepted but not stored correctly is found by the read-back and undone', async () => {
    const { db, store } = setup()
    const before = publishedBank(db)
    await readyDraft(store)
    db.hook = (n, op, name, args) => {
      if (op === 'update' && name !== COLLECTION && args[1].$set.title === 'New one') args[1].$set.title = 'Cut sho'
    }
    const e = await fails(store.publish(SG, 'questions', { revision: 2 }))
    expect(e).toMatchObject({ code: 'publish_failed', details: { restored: true, leftAlone: [] } })
    expect(publishedBank(db)).toEqual(before)
  })

  test('when putting back fails too, it says so and the next change repairs it', async () => {
    const { db, store } = setup()
    const before = publishedBank(db)
    await readyDraft(store)
    let seen = 0
    db.hook = (n, op, name) => { if (liveWrite(op, name) && (seen += 1) > 2) throw Error('database is read-only') }
    const e = await fails(store.publish(SG, 'questions', { revision: 2 }))
    expect(e).toMatchObject({ code: 'publish_failed', details: { restored: false } })
    expect(e.message).toMatch(/couldn’t be put back/)
    expect((await store.getState(SG, 'questions')).publishing).toMatchObject({ version: 2 })
    // still broken: other changes are refused rather than piled on top
    expect((await fails(store.startDraft(SG, 'questions')))).toMatchObject({ code: 'publish_failed', details: { restored: false } })
    db.hook = null
    await store.startDraft(SG, 'questions')
    expect(publishedBank(db)).toEqual(before)
  })

  test('someone else’s change to a live document during the publish is kept', async () => {
    const { db, store } = setup()
    await readyDraft(store)
    db.hook = (n, op, name) => {
      if (!liveWrite(op, name)) return
      db.hook = null
      Object.assign(db.data.get('assessment_questions').find((q) => q.questionId === 'q3'), { title: 'By a script', updatedAt: '2026-09-09T00:00:00.000Z' })
    }
    const e = await fails(store.publish(SG, 'questions', { revision: 2 }))
    expect(e.details).toMatchObject({ restored: true, leftAlone: ['q3'] })
    expect(db.live('q3').title).toBe('By a script')
    expect(db.live('q1').title).toBe('Title q1')
  })
})

describe('interrupted publishes', () => {
  // publishes on a process that dies at the given live write (after applying it), or when marking it published
  async function crash (when) {
    const s = setup()
    s.before = publishedBank(s.db)
    await readyDraft(s.store)
    let seen = 0
    s.db.hook = (n, op, name, args) => {
      const last = name === COLLECTION && op === 'update' && args[1].$set && args[1].$set.status === 'published'
      if (last || (liveWrite(op, name) && (seen += 1) === when)) {
        s.db.dead = true
        throw Error('process died')
      }
    }
    await s.store.publish(SG, 'questions', { revision: 2 }).catch(() => {})
    expect(s.db.dead).toBe(true)
    s.db.dead = false
    s.db.hook = null
    return s
  }

  test('one that had written everything is finished, and its draft removed', async () => {
    const { db, make, tick } = await crash(Infinity)
    expect((await fails(make().saveDraft(SG, 'questions', {}, { revision: 2 }))).code).toBe('busy')
    expect(await make().recover()).toEqual([expect.objectContaining({ version: 2, outcome: 'busy' })])
    tick(61000)
    expect(await make().publish(SG, 'questions', { revision: 2 })).toMatchObject({ recovered: true, version: { version: 2, status: 'published' } })
    expect(db.live('q1').title).toBe('New one')
    expect((await make().getState(SG, 'questions'))).toMatchObject({ draft: null, live: { version: 2 }, publishing: null })
  })

  test('one that was half done is put back', async () => {
    const { db, make, tick, before } = await crash(2)
    expect(publishedBank(db)).not.toEqual(before)
    tick(61000)
    expect(await make().recover()).toEqual([expect.objectContaining({ assessment: SG, kind: 'questions', version: 2, outcome: 'put_back' })])
    expect(publishedBank(db)).toEqual(before)
    expect((await make().history(SG, 'questions')).items[0]).toMatchObject({ version: 2, status: 'failed' })
    expect((await make().getState(SG, 'questions')).draft).toMatchObject({ revision: 2, conflict: false })
    expect(await make().recover()).toEqual([])
  })

  test('a slow process that lost the lock stops writing and leaves the repair to the new one', async () => {
    const { db, store, make, tick } = setup()
    const { draft } = await store.startDraft(SG, 'questions')
    let content = draft.content
    // more than one batch of writes
    for (let i = 0; i < 12; i += 1) content = bank.addQuestion(content, { title: `Extra ${i}`, type: 'text', section: 'two' }).content
    await store.saveDraft(SG, 'questions', content, { revision: 1 })
    let other = null
    db.hook = async (n, op, name) => {
      if (!liveWrite(op, name) || other) return
      other = true
      tick(61000)
      // the other process waits for the first batch to land, then takes over
      other = new Promise((resolve) => setImmediate(resolve)).then(() => make().saveLive(SG, 'questions', (live) => bank.updateQuestion(live, 'q2', { title: 'By the other' })))
    }
    const slow = store.publish(SG, 'questions', { revision: 2 })
    // hold the slow process at its next lock check until the other is done
    const wait = db.hook
    db.hook = async (n, op, name, args) => {
      await wait(n, op, name, args)
      if (other && op === 'update' && name === COLLECTION && args[1].$set.expiresAt && !args[1].$set.token && !db.held) {
        db.held = true
        await new Promise((resolve) => setImmediate(resolve))
        await other
      }
    }
    const e = await fails(slow)
    expect(e).toMatchObject({ code: 'publish_failed', details: { restored: null } })
    await other
    expect(db.live('q2').title).toBe('By the other')
    expect(db.list('assessment_questions').filter((q) => /^extra/.test(q.questionId))).toEqual([])
    expect((await make().history(SG, 'questions')).items.map((v) => [v.version, v.status])).toEqual([[3, 'published'], [2, 'failed'], [1, 'published']])
  })
})

describe('restore', () => {
  test('retires questions and keeps options added since, as a new version', async () => {
    const { db, store } = setup()
    const live = (fn) => store.saveLive(SG, 'questions', fn, { editor: 'ann' })
    await live((c) => bank.addQuestion(c, { title: 'Later', type: 'single', options: ['A', 'B'], section: 'one', position: 1 }))
    await live((c) => bank.updateQuestion(c, 'q1', { title: 'Reworded', options: [{ key: 'no', label: 'Nope' }, { key: 'yes', label: 'Yes' }, 'Maybe'] }))
    const res = await store.restore(SG, 'questions', 1, { editor: 'pat' })
    expect(res.version).toMatchObject({ version: 4, source: 'restore', restoredFrom: 1, note: 'Restored version 1' })
    expect(res.diff.retired).toEqual([expect.objectContaining({ question: 'later' })])
    expect(db.live('later')).toMatchObject({ retired: true, options: [{ id: 'a' }, { id: 'b' }] })
    expect(db.live('q1')).toMatchObject({ title: 'Title q1', bucket: 'seeded' })
    expect(db.live('q1').options).toEqual([{ id: 'yes', label: 'Yes', capabilities: ['cap-a'], bucket: 'x' }, { id: 'no', label: 'No' }, { id: 'maybe', label: 'Maybe' }])
    // and back again: the retired question returns
    await store.restore(SG, 'questions', 3)
    expect(db.live('later')).not.toHaveProperty('retired')
    expect((await fails(store.restore(SG, 'questions', 99))).code).toBe('not_found')
  })
})

describe('skill, template and prompt', () => {
  const shared = { key: 'skill', name: 'Shared skill', text: 'Shared words', files: [], updatedAt: '2026-01-02T00:00:00.000Z', updatedBy: 'cja' }
  const secret = { key: 'ai', provider: 'bedrock', apiKey: { data: 'SECRET' }, apiKeyHint: 'WXYZ' }

  test('a skill that falls back to the shared one starts from it, gets its own, and can go back to none', async () => {
    const { db, store } = setup({ app_settings: [shared, secret] })
    const { draft } = await store.startDraft(SG, 'skill')
    expect(draft.content).toEqual({ name: 'Shared skill', text: 'Shared words', files: [] })
    expect(await store.diffDraft(SG, 'skill')).toMatchObject({ comparedWith: 'shared', diff: { same: true } })
    const next = { name: 'Own', text: 'Shared words\nand more', files: [{ path: 'a.md', text: 'A' }] }
    await store.saveDraft(SG, 'skill', next, { revision: 1 })
    expect((await store.diffDraft(SG, 'skill')).diff).toMatchObject({ files: { added: ['a.md'] }, text: { added: 1, removed: 0 } })
    await store.publish(SG, 'skill', { revision: 2, editor: 'ann' })
    expect(db.setting(`skill:${SG}`)).toMatchObject({ ...next, updatedBy: 'ann' })
    expect(db.setting('skill')).toMatchObject(shared)

    expect(await store.getVersion(SG, 'skill', 1)).toMatchObject({ none: true, content: null })
    await store.restore(SG, 'skill', 1)
    expect(db.setting(`skill:${SG}`)).toBeUndefined()
    expect((await store.getState(SG, 'skill')).live).toMatchObject({ version: 3, none: true, fallback: { from: 'shared' } })
    expect(JSON.stringify([db.list(COLLECTION), await store.getState(SG, 'skill')])).not.toMatch(/SECRET|WXYZ/)
  })

  test('the shared skill and template have a history of their own, repaired and restored like any other', async () => {
    const { db, store, make } = setup({ app_settings: [shared, { key: 'template', text: '<p>{{summary}}</p>' }] })
    await store.saveLive('', 'template', null, { editor: 'ann' })
    expect(db.setting('template')).toBeUndefined()
    await store.restore('', 'template', 1)
    expect(db.setting('template').text).toBe('<p>{{summary}}</p>')
    db.hook = (n, op, name) => liveWrite(op, name) && (() => { db.dead = true })
    await expect(store.saveLive('', 'skill', { name: 'Shared skill', text: 'New words', files: [] }, { editor: 'ann' })).rejects.toThrow()
    Object.assign(db, { dead: false, hook: null })
    expect(db.setting('skill').text).toBe('New words')
    const later = make({ now: () => new Date('2027-01-01T00:00:00.000Z') })
    expect(await later.recover('', 'skill')).toMatchObject([{ outcome: 'finished' }])
    expect((await later.history('', 'skill')).items[0]).toMatchObject({ version: 2, status: 'published', shared: true, assessment: null })
    expect((await later.history(SG, 'skill')).items).toEqual([])
    await expect(store.startDraft('', 'questions')).rejects.toMatchObject({ code: 'invalid' })
  })

  test('a failed first publish of a template leaves none, and an assessment without fallback starts empty', async () => {
    const { db, store } = setup({ app_settings: [{ key: 'template', text: '<p>{{shared}}</p>' }] })
    expect((await store.startDraft('aem-sites', 'template')).draft.content).toBeNull()
    await store.saveDraft('aem-sites', 'template', { text: '<p>{{own}}</p>' }, { revision: 1 })
    expect((await fails(store.saveDraft('aem-sites', 'template', { text: '<p>{{#if}}' }, { revision: 2 }))).code).toBe('invalid')
    db.hook = (n, op, name) => { // the write is applied, but the answer is lost
      if (op === 'insert' && name === 'app_settings') { db.hook = null; return () => { throw Error('timeout') } }
    }
    expect((await fails(store.publish('aem-sites', 'template', { revision: 2 }))).details.restored).toBe(true)
    expect(db.list('app_settings').map((d) => d.key)).toEqual(['template'])
    await store.publish('aem-sites', 'template', { revision: 2 })
    expect(db.setting('template:aem-sites').text).toBe('<p>{{own}}</p>')
  })

  test('the prompt is one item for every assessment: the first by name, with its id kept', async () => {
    const id = (n) => `11111111-1111-4111-8111-11111111111${n}`
    const { db, store } = setup({ ai_prompts: [{ promptId: id(2), name: 'Zebra', text: 'z' }, { promptId: id(1), name: 'Main', text: 'm' }] })
    await store.startDraft(SG, 'prompt')
    const { draft } = await store.startDraft('aem-sites', 'prompt')
    expect(draft).toMatchObject({ shared: true, assessment: null, revision: 1, content: { promptId: id(1) } })
    expect((await fails(store.saveDraft(SG, 'prompt', { name: 'Zulu', text: 'm' }, { revision: 1 }))).details.errors.name).toMatch(/Zebra/)
    await store.saveDraft(SG, 'prompt', { name: 'Main', text: 'new words' }, { revision: 1 })
    await store.publish(undefined, 'prompt', { revision: 2 })
    expect(guide.sharedPrompt(db.list('ai_prompts'))).toMatchObject({ promptId: id(1), text: 'new words' })
    expect(db.list('ai_prompts')).toHaveLength(2)
    expect((await store.history('facilitator-led', 'prompt'))).toMatchObject({ shared: true, items: [{ version: 2 }, { version: 1 }] })
  })

  test('a prompt written on the side stays saved when its history entry can’t be, and the next change records it', async () => {
    const { db, store } = setup({ ai_prompts: [{ promptId: '11111111-1111-4111-8111-111111111111', name: 'Main', text: 'one' }] })
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {})
    let written = false
    db.hook = (n, op, name) => { if (written && name === COLLECTION && op === 'insert') { db.hook = null; throw Error('write refused') } }
    const add = async () => {
      await db.client.collection('ai_prompts').insertOne({ promptId: '22222222-2222-4222-8222-222222222222', name: 'Alpha', text: 'first now' })
      written = true
      return 'saved'
    }
    expect(await store.aside('', 'prompt', add, { editor: 'ann' })).toBe('saved')
    expect(quiet).toHaveBeenCalled()
    quiet.mockRestore()
    await store.saveLive('', 'prompt', (live) => ({ content: { ...live, text: 'edited' } }), { editor: 'bob' })
    expect((await store.history('', 'prompt')).items.map((v) => [v.version, v.source])).toEqual([[3, 'save'], [2, 'outside'], [1, 'first']])
  })

  test('without a saved prompt the built-in one is the start, and restoring version 1 removes the saved one', async () => {
    const { db, store } = setup({})
    const { draft } = await store.startDraft(undefined, 'prompt')
    await store.saveDraft(undefined, 'prompt', { ...draft.content, text: 'Mine' }, { revision: 1 })
    await store.publish(undefined, 'prompt', { revision: 2 })
    expect(db.list('ai_prompts')).toHaveLength(1)
    await store.restore(undefined, 'prompt', 1)
    expect(db.list('ai_prompts')).toEqual([])
  })
})

describe('direct saves and history', () => {
  test('a direct save is recorded and puts an open draft in conflict; saving the same again changes nothing', async () => {
    const { store } = setup()
    await readyDraft(store)
    const change = (live) => bank.updateQuestion(live, 'q2', { title: 'Direct' })
    expect(await store.saveLive(SG, 'questions', change, { editor: 'bob' })).toMatchObject({ changed: true, version: { version: 2, source: 'save', publishedBy: 'bob' } })
    expect(await store.saveLive(SG, 'questions', change)).toMatchObject({ changed: false, version: { version: 2 } })
    expect((await store.getState(SG, 'questions')).draft).toMatchObject({ revision: 2, conflict: true })
    expect((await fails(store.publish(SG, 'questions', { revision: 2 }))).code).toBe('conflict')
    expect((await fails(store.saveLive(SG, 'questions', (live) => bank.updateQuestion(live, 'nope', {})))).code).toBe('invalid')
  })

  test('history is paged newest first, and any two contents can be compared', async () => {
    const { store } = setup({})
    for (const t of ['one', 'two', 'three']) await store.saveLive('aem-sites', 'template', { text: `<p>{{a}}</p>\n<p>${t}</p>` }, { note: t })
    const page = await store.history('aem-sites', 'template', { limit: 3 })
    expect(page.items.map((v) => v.version)).toEqual([4, 3, 2])
    expect((await store.history('aem-sites', 'template', { limit: 3, offset: page.nextOffset }))).toMatchObject({ items: [{ version: 1, none: true }], nextOffset: null })
    const { diff } = await store.compare('aem-sites', 'template', { from: 2, to: 'live' })
    expect(diff.text.lines.map((l) => [l.op, l.text])).toEqual([['same', '<p>{{a}}</p>'], ['removed', '<p>one</p>'], ['added', '<p>three</p>']])
  })

  test('very large text differences stay bounded', () => {
    const lines = (word) => Array.from({ length: 5000 }, (_, i) => `${word} ${i}`).join('\n')
    const d = diffText(lines('a'), lines('b'))
    expect(d).toMatchObject({ added: 5000, removed: 5000, truncated: true })
    expect(d.lines.length).toBeLessThanOrEqual(400)
  })

  test('unknown kinds and assessments are refused', async () => {
    const { store } = setup()
    for (const args of [[SG, 'constructor'], ['nope', 'skill'], [undefined, 'questions']]) expect((await fails(store.getState(...args))).code).toBe('invalid')
  })
})

describe('retired questions', () => {
  const sectionsFor = (docs) => { questions.forget(SG); return questions.sectionsOf(fakeDb({ assessment_questions: docs }).client, SG) }
  const docs = () => seedBank().assessment_questions

  test('without retired questions the output and section hashes are what they always were', async () => {
    const bankOf = await sectionsFor(docs())
    expect([...bankOf.values()].map((s) => s.hash)).toEqual(['5c2ad275fe0eeb98', 'd4a00ec3f681b61f'])
    const off = await sectionsFor(docs().map((d) => ({ ...d, retired: false })))
    expect([...off.values()]).toEqual([...bankOf.values()])
    expect(JSON.stringify(questions.publicSections(bankOf))).not.toMatch(/retired/)
  })

  test('one is not given to the pages, but its answers are still accepted, labelled and exported', async () => {
    const list = docs()
    list[1].retired = true
    list[2].retired = true
    const bankOf = await sectionsFor(list)
    expect(questions.publicSections(bankOf).map((s) => [s.section, s.questions.map((q) => q.question)])).toEqual([['one', ['q1']]])
    const answers = { answers: { q2: ['yes'] } }
    expect(validateStructured('one', answers, bankOf.get('one').data)).toEqual({ data: { answers: { q2: ['yes'] } }, errors: {} })
    const sheet = questions.answerSheet(bankOf, { one: { answers: { q2: ['yes'] } } })
    const q2 = sheet[0].questions.find((q) => q.retired)
    expect(q2.values).toEqual([expect.objectContaining({ value: 'yes', label: 'Yes' })])
    expect(sheet[0].questions[0]).not.toHaveProperty('retired')
  })
})

describe('editing helpers', () => {
  const base = () => bank.toContent(seedBank().assessment_questions.slice(0, 3).map(bank.cleanQuestion))
  const ids = (content, section) => content.questions.filter((q) => q.section === section).map((q) => q.questionId)

  test('new keys come from the words, fit the rules, and never repeat a used one, retired or not', () => {
    const add = (content, title, more = {}) => bank.addQuestion(content, { title, type: 'multiple', options: ['Yes!', 'yes', 'Déjà vu'], section: 'one', ...more })
    const first = add(base(), 'What’s your Goal?')
    expect(first.questionId).toBe('whats-your-goal')
    const again = add(bank.retire(first.content, 'whats-your-goal').content, 'Whats your goal', { sectionTitle: undefined })
    expect(again.questionId).toBe('whats-your-goal-2')
    expect(again.content.questions.find((q) => q.questionId === 'whats-your-goal-2').options.map((o) => o.id)).toEqual(['yes', 'yes-2', 'deja-vu'])
    expect(add(base(), '日本語', { options: ['はい', 'いいえ'] }).questionId).toBe('question')
    expect(add(base(), 'long word '.repeat(40)).questionId).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/)
    expect(bank.addQuestion(base(), { title: 'X', type: 'text', sectionTitle: 'Summary' }).content.questions.pop().section).toBe('summary-2')
    expect(add(base(), 'X', { questionId: 'q1' })).toMatchObject({ content: base(), errors: { questionId: expect.any(String) } })
  })

  test('questions move within their section and sections move as a whole', () => {
    let { content } = bank.addQuestion(base(), { title: 'Third', type: 'text', section: 'one' })
    content = bank.retire(content, 'q2').content
    const input = copy(content)
    // positions count the questions in use
    const moved = bank.reorder(content, { questionId: 'third', position: 1 }).content
    expect(ids(moved, 'one')).toEqual(['third', 'q1', 'q2'])
    expect(content).toEqual(input)
    const swapped = bank.reorder(content, { section: 'two', position: 1 }).content
    expect(swapped.questions[0].questionId).toBe('q3')
    expect(ids(swapped, 'one')).toEqual(['q1', 'q2', 'third'])
    expect(bank.reorder(content, { questionId: 'q1', position: 0 }).errors).toHaveProperty('position')
  })

  test('places in a comparison count the questions in use', () => {
    const list = ['a', 'b', 'c', 'd'].map((id, i) => question(id, 'one', 0, i))
    list[0].retired = true
    const before = { questions: list.map(bank.cleanQuestion) }
    const { content } = bank.reorder(before, { questionId: 'd', position: 1 })
    expect(diffs.diffQuestions(before, content).moved).toEqual([expect.objectContaining({ question: 'd', from: 3, to: 1 })])
  })

  test('copying makes new keys on a clash and reports custom layouts', () => {
    const source = { questions: [
      question('q1', 'one', 0, 0, { title: 'Theirs' }),
      question('cards', 'one', 0, 1, { display: 'slider' }),
      question('q8', 'three', 2, 0, { options: [{ id: 'a', label: 'A' }] }),
      question('gone', 'three', 2, 1, { retired: true })
    ].map(bank.cleanQuestion) }
    const res = bank.copyFrom(base(), source, { assessment: SG })
    expect(res.errors).toEqual({})
    expect(res.copied).toEqual([{ from: 'q1', to: 'q1-2' }, { from: 'q8', to: 'q8' }])
    expect(res.skipped).toEqual([expect.objectContaining({ question: 'cards' })])
    expect(res.content.questions.find((q) => q.questionId === 'q1-2').options[0]).toEqual({ id: 'yes', label: 'Yes' })
    expect(ids(res.content, 'three')).toEqual(['q8'])
  })

  test('warns when a question or option that scoring reads is reworded or retired', () => {
    const real = { questions: Object.values(FIXTURE).flatMap((s, i) => s.questions.map(({ id, ...q }, j) => ({ questionId: id, section: s.sectionId, sectionTitle: s.eyebrow, sectionOrder: i, order: j, ...q }))) }
    const ctx = { assessment: SG }
    const codes = (res) => { expect(res.errors).toEqual({}); return res.warnings.map((w) => w.code) }
    const tracked = real.questions.find((q) => q.questionId === 'tracked')
    expect(codes(bank.retire(real, 'tracked', ctx))).toContain('scoring-retired')
    expect(codes(bank.updateQuestion(real, 'tracked', { title: 'Other words' }, ctx))).toEqual(['scoring-reworded'])
    const relabelled = tracked.options.map((o, i) => ({ key: o.id, label: i ? o.label : 'Other words' }))
    expect(bank.updateQuestion(real, 'tracked', { options: relabelled }, ctx).warnings).toEqual([expect.objectContaining({ code: 'scoring-option-reworded', option: tracked.options[0].id })])
    expect(codes(bank.retire(real, 'focus', ctx))).toContain('linked-question')
    expect(codes(bank.updateQuestion(real, 'focus', { help: 'Only the help' }, ctx))).toEqual([])
  })

  test('the real question bank survives a save untouched except for the edit', async () => {
    const docs = Object.values(FIXTURE).flatMap((s, i) => s.questions.map(({ id, ...q }, j) => ({ assessment: SG, questionId: id, section: s.sectionId, sectionTitle: s.eyebrow, sectionOrder: i, order: j, ...q })))
    const { db, store } = setup({ assessment_questions: docs })
    const res = await store.saveLive(SG, 'questions', (live) => bank.updateQuestion(live, 'tracked', { title: 'New' }))
    expect(res.diff.summary).toBe('1 question changed')
    expect(publishedBank(db).filter((q) => q.questionId !== 'tracked')).toEqual(docs.filter((q) => q.questionId !== 'tracked'))
  })
})
