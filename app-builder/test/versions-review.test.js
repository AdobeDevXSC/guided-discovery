// Failures that need several things to go wrong at once: lost reads, answers that arrive during a publish, writes
// that land late, and drafts that were replaced. Numbers are those of the engine's review.
const { createStore, ContentError, COLLECTION, INDEXES } = require('../actions/lib/versions')
const bank = require('../actions/lib/versions-questions')
const questions = require('../actions/lib/questions')
const { validateStructured } = require('../actions/guided-discovery/schema')
const { fakeDb, seedBank, question, LATE, SG } = require('./fixtures/versions-db')

const BANK = 'assessment_questions'
const RESPONSES = 'assessment_responses'

function setup (seed = seedBank(), dbOptions) {
  const db = fakeDb(seed, dbOptions)
  let time = Date.parse('2026-10-01T10:00:00.000Z')
  let n = 0
  const make = () => createStore(db.client, {
    now: () => new Date(time += 10),
    uuid: () => `00000000-0000-4000-8000-${String(n += 1).padStart(12, '0')}`,
    sleep: async () => {}
  })
  return { db, store: make(), make, tick: (ms = 61000) => { time += ms } }
}
const fails = async (promise) => {
  let result
  try { result = await promise } catch (e) {
    if (!(e instanceof ContentError)) throw e
    return e
  }
  throw Error(`expected a failure, got ${JSON.stringify(result)}`)
}
const add = (content, title, more = {}) => bank.addQuestion(content, { title, type: 'text', section: 'two', ...more }).content
const reword = (content, id, title) => bank.updateQuestion(content, id, { title }).content
const idOf = ({ versionId, revision }) => ({ versionId, revision })
// a draft that rewords q1 and q3, adds the question "fresh" and the option "maybe" to q2: four live writes
async function ready (store, change = (c) => c) {
  const { draft } = await store.startDraft(SG, 'questions', { editor: 'ann' })
  let content = add(reword(reword(draft.content, 'q1', 'New one'), 'q3', 'New three'), 'Fresh')
  content = bank.updateQuestion(content, 'q2', { options: [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }, 'Maybe'] }).content
  return (await store.saveDraft(SG, 'questions', change(content), { ...idOf(draft), editor: 'ann' })).draft
}
const titles = (db) => Object.fromEntries(db.list(BANK).filter((q) => q.assessment === SG).map((q) => [q.questionId, q.title]))
const BEFORE = { q1: 'Title q1', q2: 'Title q2', q3: 'Title q3' }
const isLive = (name) => name === BANK
const marks = (args, field) => Boolean(args[1] && args[1].$set && args[1].$set[field])
// makes the process die at the nth live write, or where `when` says
function dieAt (db, when) {
  let seen = 0
  db.hook = (n, op, name, args) => {
    if (typeof when === 'function' ? when(op, name, args) : isLive(name) && (seen += 1) === when) {
      db.dead = true
      throw Error('process died')
    }
  }
}
const revive = (db) => { db.dead = false; db.hook = null; db.readHook = null }
const attempt = (db, v) => db.list(COLLECTION).find((r) => r.record === 'history' && r.version === v)

beforeEach(() => questions.forget(SG))

describe('1. a failed read is not an empty bank', () => {
  const texts = [
    'Request 1234 to v1/collection/assessment_questions/find failed with code 404: Not Found',
    'cursor id 5316854 not found',
    'cursor id 5316854 not found on collection assessment_questions',
    'The requested resource does not exist',
    'Collection not found'
  ]
  test.each(texts)('during a rollback: %s', async (text) => {
    const { db, store } = setup()
    const draft = await ready(store)
    let broken = false
    // the first write lands, the next fails, and from then on the bank can't be read
    let writes = 0
    db.hook = (n, op, name) => { if (isLive(name) && (writes += 1) > 1) { broken = true; throw Error('write refused') } }
    db.readHook = (op, name) => { if (broken && isLive(name)) throw Error(text) }
    const e = await fails(store.publish(SG, 'questions', idOf(draft)))
    expect(e).toMatchObject({ code: 'publish_failed', details: { restored: false } })
    expect(attempt(db, 2)).toMatchObject({ status: 'publishing', previous: { questions: expect.any(Array) } })
    revive(db)
    expect(await store.recover()).toEqual([expect.objectContaining({ outcome: 'put_back', leftAlone: [] })])
    expect(titles(db)).toEqual(BEFORE)
  })

  test.each(texts.slice(0, -1))('on first use, so no empty version 1 is recorded: %s', async (text) => {
    const { db, store } = setup()
    db.readHook = (op, name) => { if (isLive(name)) throw Error(text) }
    await expect(store.startDraft(SG, 'questions')).rejects.toThrow(text)
    expect(attempt(db, 1)).toBeUndefined()
  })

  test('during a repair, and when the read succeeds with nothing in it', async () => {
    const { db, store, make, tick } = setup()
    const draft = await ready(store)
    dieAt(db, 2)
    await store.publish(SG, 'questions', idOf(draft)).catch(() => {})
    revive(db)
    tick()
    const docs = db.data.get(BANK)
    db.data.set(BANK, [])
    expect((await fails(make().recover(SG, 'questions'))).code).toBe('publish_failed')
    expect(attempt(db, 2)).toMatchObject({ status: 'publishing', previous: expect.anything() })
    db.data.set(BANK, docs)
    await make().recover(SG, 'questions')
    expect(titles(db)).toEqual(BEFORE)
    // and with nothing to repair, an empty bank isn't recorded as someone's change
    db.data.set(BANK, [])
    expect((await fails(make().startDraft(SG, 'questions'))).code).toBe('busy')
  })

  test('the previous content is kept while something was left alone', async () => {
    const { db, store } = setup()
    const draft = await ready(store)
    db.hook = (n, op, name) => {
      if (!isLive(name)) return
      db.hook = null
      Object.assign(db.data.get(BANK).find((q) => q.questionId === 'q3'), { title: 'By a script', updatedAt: '2026-09-09T00:00:00.000Z' })
    }
    expect((await fails(store.publish(SG, 'questions', idOf(draft)))).details.leftAlone).toEqual(['q3'])
    expect(attempt(db, 2)).toMatchObject({ status: 'failed', previous: { questions: expect.any(Array) } })
  })
})

test('2. a revision counts only for the draft it belongs to', async () => {
  const { store, db } = setup()
  const { draft: ann } = await store.startDraft(SG, 'questions', { editor: 'ann' })
  await store.discardDraft(SG, 'questions', idOf(ann))
  const { draft: bob } = await store.startDraft(SG, 'questions', { editor: 'bob' })
  expect(bob.revision).toBe(ann.revision)
  const stale = { reason: 'draft_replaced', currentVersionId: bob.versionId, currentRevision: 1, editor: 'bob' }
  for (const go of [
    () => store.saveDraft(SG, 'questions', reword(ann.content, 'q1', 'By Ann'), idOf(ann)),
    () => store.publish(SG, 'questions', idOf(ann)),
    () => store.discardDraft(SG, 'questions', idOf(ann))
  ]) expect(await fails(go())).toMatchObject({ code: 'conflict', details: stale })
  expect((await fails(store.publish(SG, 'questions', { revision: 1 }))).details.errors).toEqual({ versionId: 'required' })
  expect((await store.getState(SG, 'questions')).draft).toMatchObject(idOf(bob))
  expect(titles(db)).toEqual(BEFORE)
})

test('2. an interrupted publish is only reported to the owner of that draft', async () => {
  const { db, store, make, tick } = setup()
  const draft = await ready(store)
  dieAt(db, (op, name, args) => marks(args, 'publishedAt'))
  await store.publish(SG, 'questions', idOf(draft)).catch(() => {})
  revive(db)
  tick()
  expect((await fails(make().publish(SG, 'questions', { versionId: 'another-draft', revision: draft.revision }))).code).toBe('not_found')
})

describe('3. a publish that was read back is never undone', () => {
  test.each(['its status can’t be saved', 'the process dies'])('when %s and someone changes the content afterwards', async (what) => {
    const { db, store, make, tick } = setup()
    const draft = await ready(store)
    const status = (op, name, args) => marks(args, 'publishedAt')
    if (what === 'the process dies') dieAt(db, status)
    else db.hook = (n, op, name, args) => { if (status(op, name, args)) throw Error('timeout') }
    const res = await store.publish(SG, 'questions', idOf(draft)).catch(() => null)
    if (res) expect(res.warnings).toContainEqual(expect.objectContaining({ code: 'history-pending' }))
    revive(db)
    tick()
    db.data.get(BANK).find((q) => q.questionId === 'q1').title = 'Changed by a script'
    expect((await make().getState(SG, 'questions'))).toMatchObject({ publishing: null, draft: null })
    expect(await make().recover()).toEqual([expect.objectContaining({ version: 2, outcome: 'finished' })])
    expect(titles(db)).toEqual({ q1: 'Changed by a script', q2: 'Title q2', q3: 'New three', fresh: 'Fresh' })
  })

  test('when the marker can’t be saved, that is an error and the draft stays; trying again finishes it', async () => {
    const { db, store } = setup()
    const draft = await ready(store)
    db.hook = (n, op, name, args) => { if (marks(args, 'verified')) throw Error('timeout') }
    const e = await fails(store.publish(SG, 'questions', idOf(draft)))
    expect(e).toMatchObject({ code: 'publish_failed', details: { applied: true, restored: false } })
    expect(titles(db).q1).toBe('New one')
    expect(db.list(COLLECTION).filter((r) => r.record === 'draft')).toHaveLength(1)
    db.hook = null
    expect(await store.publish(SG, 'questions', idOf(draft))).toMatchObject({ recovered: true, version: { version: 2, status: 'published' } })
  })

  test('when another prompt became the first one meanwhile', async () => {
    const id = (n) => `11111111-1111-4111-8111-11111111111${n}`
    const { db, store } = setup({ ai_prompts: [{ promptId: id(1), name: 'Main', text: 'old' }] })
    db.hook = (n, op, name) => {
      if (name !== 'ai_prompts') return
      db.hook = null
      return () => db.data.get('ai_prompts').push({ promptId: id(2), name: 'Aardvark', text: 'other' })
    }
    const res = await store.saveLive('', 'prompt', { promptId: id(1), name: 'Main', text: 'new' })
    expect(res.version.status).toBe('published')
    expect(res.warnings).toContainEqual(expect.objectContaining({ code: 'not-in-use' }))
    expect(db.list('ai_prompts').find((p) => p.promptId === id(1)).text).toBe('new')
    // what is in use now is recorded as somebody else's change
    await store.startDraft('', 'prompt')
    expect((await store.history('', 'prompt')).items[0]).toMatchObject({ version: 3, source: 'outside' })
  })
})

describe('4. answers given during a publish that is undone', () => {
  let ids = 0
  const answered = (answers) => ({ responseId: `r${ids += 1}`, assessment: SG, updatedAt: '2026-10-01T10:00:01.000Z', sections: answers })
  // publishes and fails at the read-back; `then` runs once everything is written
  async function undone (s, then) {
    const draft = await ready(s.store)
    let writes = 0
    s.db.hook = (n, op, name) => {
      if (!isLive(name) || (writes += 1) !== 4) return
      return () => {
        then()
        s.db.data.get(BANK).find((q) => q.questionId === 'q1').title = 'Cut sho'
      }
    }
    const e = await fails(s.store.publish(SG, 'questions', idOf(draft)))
    s.db.hook = null
    return e
  }

  test('an added question is retired and an added option kept when someone used them', async () => {
    const s = setup()
    const e = await undone(s, () => s.db.data.set(RESPONSES, [answered({ two: { answers: { fresh: 'text' } }, one: { answers: { q2: ['maybe'] } } })]))
    expect(e.details).toMatchObject({ restored: true, leftAlone: [], kept: expect.arrayContaining(['fresh', 'q2']) })
    expect(s.db.live('fresh')).toMatchObject({ title: 'Fresh', retired: true })
    expect(s.db.live('q2').options.map((o) => o.id)).toEqual(['yes', 'no', 'maybe'])
    expect(s.db.live('q1').title).toBe('Title q1')
    await s.store.startDraft(SG, 'questions')
    expect((await s.store.history(SG, 'questions')).items[0].note).toMatch(/Kept from a publish that failed/)
  })

  test('they are taken out when nobody did, and kept when that can’t be checked', async () => {
    const none = setup()
    const e = await undone(none, () => none.db.data.set(RESPONSES, [answered({ one: { answers: { q2: ['no'] } } })]))
    expect(e.details.kept).toEqual([])
    expect(titles(none.db)).toEqual(BEFORE)
    expect(none.db.live('q2').options.map((o) => o.id)).toEqual(['yes', 'no'])
    const unknown = setup({ ...seedBank(), [RESPONSES]: [] })
    const reads = undone(unknown, () => { unknown.db.readHook = (op, name) => { if (name === RESPONSES) throw Error('unknown operator') } })
    expect((await reads).details.kept.sort()).toEqual(['fresh', 'q2'])
    expect(unknown.db.live('fresh').retired).toBe(true)
  })

  // every form schema.js stores an option in, as [form, q2's settings, answers in its section, whether "maybe" was used]
  const choices = [{ id: 'now', label: 'Now' }, { id: 'later', label: 'Later' }]
  const perItem = { display: 'per-item', options: [], choices, itemsFrom: 'q2' }
  test.each([
    ['one option', { display: 'chips-single' }, { q2: ['maybe'] }, true],
    ['several options', { display: 'swipe' }, { q2: ['yes', 'maybe'] }, true],
    ['sorted', { display: 'sort', choices }, { q2: ['yes:later', 'maybe:now'] }, true],
    ['an owner', { display: 'owner-cards' }, { q2: ['maybe=Ann'] }, true],
    ['an owner with : and = in the name', { display: 'owner-cards' }, { q2: ['maybe=Ann: a=b'] }, true],
    ['an owner to follow up', { display: 'owner-cards' }, { q2: ['maybe:follow-up'] }, true],
    ['an item of another question', { display: 'chips-multi' }, { items: ['maybe:now'] }, true],
    ['another option', { display: 'chips-multi' }, { q2: ['yes'], items: ['yes:later'] }, false],
    ['another option, owned by "maybe"', { display: 'owner-cards' }, { q2: ['yes=maybe'] }, false]
  ])('second review 1. an added option is kept when it was used: %s', async (form, settings, answers, used) => {
    const seed = seedBank()
    Object.assign(seed[BANK][1], settings)
    seed[BANK].push(question('items', 'one', 0, 2, perItem))
    const s = setup(seed)
    let accepted
    const e = await undone(s, () => {
      const list = s.db.list(BANK).filter((q) => q.assessment === SG && q.section === 'one').map((q) => ({ id: q.questionId, ...q }))
      accepted = validateStructured('one', { answers }, { questions: list }).errors
      s.db.data.set(RESPONSES, [answered({ one: { answers } })])
    })
    expect(accepted).toEqual({})
    expect(e.details.kept).toEqual(used ? ['q2'] : [])
    expect(s.db.live('q2').options.map((o) => o.id)).toEqual(['yes', 'no', ...(used ? ['maybe'] : [])])
  })

  test('second review 1. an added option is kept when the questions that list it can’t be read', async () => {
    const s = setup({ ...seedBank(), [RESPONSES]: [answered({ one: { answers: { q2: ['no'] } } })] })
    const e = await undone(s, () => { s.db.readHook = (op, name, filter) => { if (filter.itemsFrom) throw Error('timeout') } })
    expect(e.details.kept).toEqual(['q2'])
  })

  test('second review 6. with too many answers to check, what was added is kept', async () => {
    const s = setup()
    const many = Array.from({ length: 1001 }, () => answered({ one: { answers: { q2: ['no'] } } }))
    const e = await undone(s, () => s.db.data.set(RESPONSES, many))
    expect(e.details.kept).toEqual(['q2'])
  })

  test('keys of failed publishes and discarded drafts are never given to something else', async () => {
    const s = setup()
    await undone(s, () => {})
    const { draft } = await s.store.getState(SG, 'questions')
    await s.store.discardDraft(SG, 'questions', idOf(draft))
    const other = (c) => ({ content: add(c, 'Fresh', { help: 'Something else' }) })
    expect((await fails(s.store.saveLive(SG, 'questions', other, { keepKeys: true }))).details.errors).toEqual({ 'questions.fresh.questionId': 'this key is already used' })
    const res = await s.store.saveLive(SG, 'questions', other)
    expect(res.warnings).toContainEqual(expect.objectContaining({ code: 'new-key', question: 'fresh-2' }))
    expect(s.db.live('fresh')).toBeUndefined()
    // an option: the same words are the same option, other words get another key
    const option = (id, label) => (c) => ({ content: { questions: c.questions.map((q) => (q.questionId === 'q2' ? { ...q, options: [...q.options, { id, label }] } : q)) } })
    await s.store.saveLive(SG, 'questions', option('maybe', 'Perhaps not'))
    expect(s.db.live('q2').options[2]).toEqual({ id: 'perhaps-not', label: 'Perhaps not' })
    await s.store.saveLive(SG, 'questions', option('maybe', 'Maybe'))
    expect(s.db.live('q2').options[3]).toEqual({ id: 'maybe', label: 'Maybe' })
  })
})

test('5. two questions or options that got the same key separately stay two', async () => {
  const { db, store } = setup()
  const draft = await ready(store)
  await store.saveLive(SG, 'questions', (c) => {
    const both = bank.updateQuestion(c, 'q3', { options: [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }, 'Later'] })
    return bank.addQuestion(both.content, { title: 'Fresh', type: 'text', section: 'one', help: 'Another one' })
  })
  const withLater = { questions: draft.content.questions.map((q) => (q.questionId === 'q3' ? { ...q, options: [...q.options, { id: 'later', label: 'Not now' }] } : q)) }
  const { draft: mine } = await store.saveDraft(SG, 'questions', withLater, idOf(draft))
  const { details } = await fails(store.publish(SG, 'questions', idOf(mine)))
  const res = await store.publish(SG, 'questions', { ...idOf(mine), overwrite: { version: details.liveVersion, hash: details.liveHash } })
  expect(res.warnings.filter((w) => w.code === 'new-key').map((w) => [w.question, w.option])).toEqual(expect.arrayContaining([['fresh-2', undefined], ['q3', 'not-now']]))
  expect(db.live('fresh')).toMatchObject({ section: 'one', help: 'Another one' })
  expect(db.live('fresh-2')).toMatchObject({ section: 'two', title: 'Fresh' })
  expect(db.live('q3').options.map((o) => [o.id, o.label])).toEqual(expect.arrayContaining([['later', 'Later'], ['not-now', 'Not now']]))
})

test('6. a published draft that couldn’t be removed doesn’t come back after later changes', async () => {
  const { db, store } = setup()
  const draft = await ready(store)
  db.hook = (n, op, name) => { if (op === 'delete' && name === COLLECTION) throw Error('timeout') }
  await store.publish(SG, 'questions', idOf(draft))
  db.hook = null
  db.data.get(BANK).find((q) => q.questionId === 'q1').title = 'Changed by a script'
  await store.recover()
  // a later version is recorded while the draft can still not be removed
  db.data.get(COLLECTION).push({ ...attempt(db, 2), _id: `v:${SG}:questions:3`, versionId: 'v3', version: 3, source: 'outside', fromDraft: undefined })
  expect((await store.getState(SG, 'questions')).draft).toBeNull()
  expect((await fails(store.publish(SG, 'questions', idOf(draft)))).code).toBe('not_found')
  expect(titles(db).q1).toBe('Changed by a script')
})

test('7. a lock extension whose answer is lost is recognised, although times come back as Longs', async () => {
  const { db, store } = setup()
  const draft = await ready(store)
  let lost = 0
  db.hook = (n, op, name, args) => {
    if (marks(args, 'expiresAt') && !marks(args, 'token')) return () => { lost += 1; throw Error('timeout') }
  }
  expect((await store.publish(SG, 'questions', idOf(draft))).version.status).toBe('published')
  expect(lost).toBeGreaterThan(0)
})

test('8. a write of an undone publish that lands late changes nothing', async () => {
  const { db, store } = setup()
  const draft = await ready(store)
  let writes = 0
  // q1 is written; the answers to the updates of the others time out and they land after the rollback
  db.hook = (n, op, name) => (isLive(name) && op === 'update' && (writes += 1) > 1 && writes < 4 ? LATE : undefined)
  const e = await fails(store.publish(SG, 'questions', idOf(draft)))
  expect(e).toMatchObject({ code: 'publish_failed', details: { restored: true } })
  db.hook = null
  db.land()
  expect(titles(db)).toEqual(BEFORE)
  expect(db.live('q2').options).toHaveLength(2)
})

test('8. nor does a stalled process that writes after a takeover', async () => {
  const { db, store, make, tick } = setup()
  const draft = await ready(store)
  let writes = 0
  db.hook = (n, op, name) => {
    if (!isLive(name)) return
    if ((writes += 1) <= 2) return LATE
    db.dead = true
    throw Error('stalled')
  }
  await store.publish(SG, 'questions', idOf(draft)).catch(() => {})
  revive(db)
  tick()
  await make().recover()
  db.land()
  expect(titles(db)).toEqual(BEFORE)
})

test('9. every sorted query has an index with its filter and order', async () => {
  const { db, store } = setup()
  const draft = await ready(store)
  await store.publish(SG, 'questions', idOf(draft))
  await store.history(SG, 'questions')
  await store.getState(SG, 'questions')
  const sorts = db.sorts.filter((s) => s.name === COLLECTION)
  expect(sorts.length).toBeGreaterThan(3)
  for (const { filter, order } of sorts) {
    const want = [...Object.keys(filter).sort(), ...Object.keys(order)]
    const covers = INDEXES.some(({ spec }) => {
      const keys = Object.keys(spec)
      const n = Object.keys(filter).length
      return JSON.stringify([...keys.slice(0, n).sort(), ...keys.slice(n)].slice(0, want.length)) === JSON.stringify(want)
    })
    expect([want, covers]).toEqual([want, true])
  }
})

describe('second review 2. live content changed outside the store has no version yet', () => {
  const outside = (db, title) => { db.data.get(BANK).find((q) => q.questionId === 'q1' && q.assessment === SG).title = title }

  test('restore accepts what was seen, and refuses a later change', async () => {
    const { db, store } = setup()
    await store.saveLive(SG, 'questions', (c) => ({ content: reword(c, 'q1', 'Saved') }))
    outside(db, 'By a script')
    const { live } = await store.explain(SG, 'questions', 1)
    expect(live.version).toBeNull()
    outside(db, 'By a colleague')
    expect(await fails(store.restore(SG, 'questions', 1, { seen: live }))).toMatchObject({ code: 'conflict', details: { liveVersion: 3 } })
    expect(titles(db).q1).toBe('By a colleague')
    outside(db, 'By a script')
    expect((await store.restore(SG, 'questions', 1, { seen: live })).version.restoredFrom).toBe(1)
    expect(titles(db).q1).toBe('Title q1')
  })

  test('so do publishing over it and moving a draft on top of it', async () => {
    const { db, store } = setup()
    const draft = await ready(store)
    outside(db, 'By a script')
    const { live } = await store.getState(SG, 'questions')
    expect(live.version).toBeNull()
    const seen = { version: live.version, hash: live.hash }
    outside(db, 'By a colleague')
    expect((await fails(store.publish(SG, 'questions', { ...idOf(draft), overwrite: seen }))).code).toBe('conflict')
    expect((await fails(store.saveDraft(SG, 'questions', draft.content, { ...idOf(draft), rebase: seen }))).code).toBe('conflict')
    expect(titles(db).q1).toBe('By a colleague')
    outside(db, 'By a script')
    const moved = await store.saveDraft(SG, 'questions', draft.content, { ...idOf(draft), rebase: seen })
    expect((await store.publish(SG, 'questions', { ...idOf(moved.draft), overwrite: seen })).version.status).toBe('published')
  })
})

test('second review 4. questions can be added to a bank without section titles and order numbers', () => {
  const bare = ['a', 'b'].map((questionId) => ({ questionId, section: 'one', title: questionId, display: 'text', required: false, options: [] }))
  const content = { questions: bare }
  const last = bank.addQuestion(content, { title: 'Last', type: 'text', section: 'one' })
  expect(last.errors).toEqual({})
  expect(last.content.questions.map((q) => q.questionId)).toEqual(['a', 'b', 'last'])
  expect(last.content.questions[2]).toMatchObject({ sectionTitle: 'one', sectionOrder: 0, order: 2 })
  const other = bank.addQuestion(last.content, { title: 'Other', type: 'text', sectionTitle: 'Two' })
  expect(other.content.questions[3]).toMatchObject({ section: 'two', sectionOrder: 1, order: 0 })
  expect(bank.checkQuestions(other.content, { ref: content }).errors).toEqual({})
})
