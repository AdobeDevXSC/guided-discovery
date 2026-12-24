jest.mock('@adobe/aio-sdk', () => ({ Core: { AuthClient: { generateAccessToken: async () => ({ access_token: 't' }) } } }))
jest.mock('@adobe/aio-lib-db', () => ({ init: jest.fn() }))
const libDb = require('@adobe/aio-lib-db')
const { withDb } = require('../actions/lib/db')
const { createStore, ContentError } = require('../actions/lib/versions')
const bank = require('../actions/lib/versions-questions')
const { fakeDb, lagging, question } = require('./fixtures/versions-db')

const SG = 'self-guided'

const LAG_MS = 50
let lag = LAG_MS
let reads // the reads of single documents by collection

let db
beforeEach(() => {
  lag = LAG_MS
  reads = {}
  db = fakeDb({ assessment_questions: [question('needs', 'discovery', 1, 1)] })
  libDb.init.mockResolvedValue({ connect: async () => ({ ...lagging(db, { ms: () => lag, reads }), close: jest.fn() }) })
})

test('findOne sees what was just saved, and lists are read without the option the service refuses', async () => {
  await withDb({}, async (client) => {
    const col = client.collection('things')
    await col.insertOne({ _id: 'a', n: 1 })
    expect((await col.findOne({ _id: 'a' })).n).toBe(1)
    await expect(col.findOne({ _id: 'a' }, { readPreference: 'secondary' })).rejects.toThrow('not found')
    await new Promise((resolve) => setTimeout(resolve, LAG_MS))
    expect(await col.find({ n: 1 }).toArray()).toHaveLength(1)
  })
})

test('the first draft of an assessment can be saved and published', async () => {
  await withDb({}, async (client) => {
    const store = createStore(client)
    const started = await store.startDraft(SG, 'questions', { editor: 'a@adobe.com' })
    const content = started.draft.content
    content.questions[0].title = 'New title?'
    const { draft } = await store.saveDraft(SG, 'questions', content, { versionId: started.draft.versionId, revision: started.draft.revision, editor: 'a@adobe.com' })
    await store.publish(SG, 'questions', { versionId: draft.versionId, revision: draft.revision, editor: 'a@adobe.com' })
  })
  expect(db.live('needs').title).toBe('New title?')
})

const BANK = 'assessment_questions'
const HISTORY = 'content_versions'
const RESPONSES = 'assessment_responses'
const idOf = ({ versionId, revision }) => ({ versionId, revision })
const reword = (content, id, title) => bank.updateQuestion(content, id, { title }).content
const add = (content, title, more = {}) => bank.addQuestion(content, { title, type: 'text', section: 'discovery', ...more }).content
const withOption = (content, id, label) => bank.updateQuestion(content, id, { options: [...content.questions.find((q) => q.questionId === id).options.map((o) => ({ key: o.id, label: o.label })), label] }).content
const run = (fn) => withDb({}, (client) => fn(createStore(client), client))
// the lock of a process that died has run out
const later = (client) => createStore(client, { now: () => new Date(Date.now() + 61000) })
const fails = async (promise) => {
  let result
  try { result = await promise } catch (e) {
    if (!(e instanceof ContentError)) throw e
    return e
  }
  throw Error(`expected a failure, got ${JSON.stringify(result)}`)
}
// what is really in the history, as [version, source, status]
const recorded = () => db.list(HISTORY).filter((r) => r.version && r.record === 'history').map((r) => [r.version, r.source, r.status])
const settle = () => new Promise((resolve) => setTimeout(resolve, lag + 5))

async function edit (store, change, kind = 'questions') {
  const { draft } = await store.startDraft(SG, kind, { editor: 'ann' })
  return (await store.saveDraft(SG, kind, change(draft.content), { ...idOf(draft), editor: 'ann' })).draft
}
const publish = async (store, change) => store.publish(SG, 'questions', idOf(await edit(store, change)))
// fails, or with `dies` ends the process, at the nth live write
function breakAt (nth, { dies = false } = {}) {
  let writes = 0
  db.hook = (n, op, name) => {
    if (name !== BANK || (writes += 1) !== nth) return
    db.dead = dies
    if (!dies) db.hook = null
    throw Error('write refused')
  }
}
const revive = () => { db.dead = false; db.hook = null }

describe.each([50, 2000])('lists that are %i ms behind', (ms) => {
  beforeEach(() => {
    lag = ms
    db.data.get(BANK).push(question('goals', 'discovery', 1, 2), question('last', 'discovery', 1, 3))
  })

  test('a draft is published, and edited and published again at once', async () => {
    await run(async (store) => {
      await publish(store, (c) => reword(c, 'needs', 'One'))
      expect(await store.getState(SG, 'questions')).toMatchObject({ live: { version: 2, changedOutside: false }, draft: null, publishing: null })
      await publish(store, (c) => reword(c, 'needs', 'Two'))
      // back to what an old list still shows
      await publish(store, (c) => reword(c, 'needs', 'Title needs'))
      await publish(store, (c) => reword(c, 'goals', 'Three'))
      expect((await store.explain(SG, 'questions', 5)).live.version).toBe(5)
      expect((await store.compare(SG, 'questions', { from: 5 })).diff.summary).toBe((await store.compare(SG, 'questions', { from: 5, to: 5 })).diff.summary)
    })
    expect(recorded()).toEqual([[1, 'first', 'published'], ...[2, 3, 4, 5].map((v) => [v, 'publish', 'published'])])
    expect([db.live('needs').title, db.live('goals').title]).toEqual(['Title needs', 'Three'])
  })

  test('a failed publish right after another one is undone, and can be tried again', async () => {
    await run(async (store) => {
      await publish(store, (c) => reword(c, 'needs', 'One'))
      const draft = await edit(store, (c) => add(reword(reword(c, 'needs', 'Two'), 'goals', 'Two'), 'Fresh'))
      breakAt(3)
      const e = await fails(store.publish(SG, 'questions', idOf(draft)))
      expect(e).toMatchObject({ code: 'publish_failed', details: { restored: true, leftAlone: [], kept: [] } })
      expect([db.live('needs').title, db.live('goals').title, db.live('fresh')]).toEqual(['One', 'Title goals', undefined])
      await store.publish(SG, 'questions', idOf(draft))
    })
    expect(recorded()).toEqual([[1, 'first', 'published'], [2, 'publish', 'published'], [3, 'publish', 'failed'], [4, 'publish', 'published']])
    expect([db.live('needs').title, db.live('goals').title, db.live('fresh').title]).toEqual(['Two', 'Two', 'Fresh'])
  })

  test('a version is restored right after a publish that added a question and an option', async () => {
    await run(async (store) => {
      await publish(store, (c) => withOption(add(reword(c, 'needs', 'One'), 'Fresh'), 'goals', 'Maybe'))
      await store.restore(SG, 'questions', 1)
      expect(db.live('needs').title).toBe('Title needs')
      expect(db.live('fresh')).toMatchObject({ title: 'Fresh', retired: true })
      expect(db.live('goals').options.map((o) => o.id)).toEqual(['yes', 'no', 'maybe'])
      await store.restore(SG, 'questions', 2)
    })
    expect(db.live('needs').title).toBe('One')
    expect(db.live('fresh').retired).toBeUndefined()
    expect(recorded().slice(2)).toEqual([[3, 'restore', 'published'], [4, 'restore', 'published']])
  })

  test.each(['publishing again', 'recover()', 'recover(item)'])('an interrupted publish is undone by %s', async (how) => {
    await run(async (store, client) => {
      await publish(store, (c) => reword(c, 'needs', 'One'))
      const draft = await edit(store, (c) => add(reword(reword(c, 'needs', 'Two'), 'goals', 'Two'), 'Fresh'))
      breakAt(3, { dies: true })
      await store.publish(SG, 'questions', idOf(draft)).catch(() => {})
      revive()
      const next = later(client)
      if (how === 'publishing again') await next.publish(SG, 'questions', idOf(draft))
      else {
        const done = await (how === 'recover()' ? next.recover() : next.recover(SG, 'questions'))
        expect(done).toEqual([expect.objectContaining({ version: 3, outcome: 'put_back', leftAlone: [], kept: [] })])
        expect([db.live('needs').title, db.live('goals').title, db.live('fresh')]).toEqual(['One', 'Title goals', undefined])
        expect(await next.recover()).toEqual([])
      }
    })
    expect(recorded().slice(2)).toEqual([[3, 'publish', 'failed'], ...(how === 'publishing again' ? [[4, 'publish', 'published']] : [])])
  })

  test('a publish that stopped after its last write is finished, not undone', async () => {
    await run(async (store, client) => {
      const draft = await edit(store, (c) => add(reword(c, 'needs', 'One'), 'Fresh'))
      db.hook = (n, op, name, args) => {
        if (!args[1] || !args[1].$set || !args[1].$set.verified) return
        db.dead = true
        throw Error('process died')
      }
      await store.publish(SG, 'questions', idOf(draft)).catch(() => {})
      revive()
      expect(await later(client).publish(SG, 'questions', idOf(draft))).toMatchObject({ recovered: true, version: { version: 2, status: 'published' } })
    })
    expect(db.live('fresh').title).toBe('Fresh')
    expect(recorded()).toEqual([[1, 'first', 'published'], [2, 'publish', 'published']])
  })

  test('a save from the admin viewer is followed by a draft and another save', async () => {
    await run(async (store) => {
      await store.saveLive(SG, 'questions', (c) => ({ content: add(reword(c, 'needs', 'One'), 'Fresh') }))
      const draft = await edit(store, (c) => {
        expect(c.questions.map((q) => q.title)).toEqual(['One', 'Title goals', 'Title last', 'Fresh'])
        return reword(c, 'goals', 'Two')
      })
      expect((await store.getState(SG, 'questions')).draft.conflict).toBe(false)
      await store.publish(SG, 'questions', idOf(draft))
      await store.saveLive(SG, 'questions', (c) => ({ content: reword(c, 'needs', 'Three') }))
    })
    expect(['needs', 'goals', 'fresh'].map((id) => db.live(id).title)).toEqual(['Three', 'Two', 'Fresh'])
    expect(recorded().map(([, source]) => source)).toEqual(['first', 'save', 'publish', 'save'])
  })

  test('questions are added and published one after the other, also to an empty bank', async () => {
    db.data.set(BANK, [])
    await run(async (store) => {
      await publish(store, (c) => add(c, 'First', { section: undefined, sectionTitle: 'Discovery' }))
      for (const title of ['Second', 'Third']) await publish(store, (c) => add(c, title))
    })
    expect(db.list(BANK).map((q) => [q.title, q.order])).toEqual([['First', 0], ['Second', 1], ['Third', 2]])
  })

  test('the key of a draft discarded or a publish undone a moment ago isn\'t used again', async () => {
    await run(async (store) => {
      const draft = await edit(store, (c) => add(c, 'Fresh'))
      await store.discardDraft(SG, 'questions', idOf(draft))
      const other = (title, help) => (c) => ({ content: add(c, title, { help }) })
      expect((await store.saveLive(SG, 'questions', other('Fresh', 'Something else'))).warnings).toContainEqual(expect.objectContaining({ code: 'new-key', question: 'fresh-2' }))
      breakAt(1)
      await fails(store.saveLive(SG, 'questions', other('Again', 'First try')))
      expect((await store.saveLive(SG, 'questions', other('Again', 'Something else'))).warnings).toContainEqual(expect.objectContaining({ code: 'new-key', question: 'again-2' }))
    })
    expect([db.live('fresh'), db.live('again')]).toEqual([undefined, undefined])
  })

  test('answers given a moment ago keep what an undone publish added', async () => {
    db.data.set(RESPONSES, [{ assessment: SG, updatedAt: '2020-01-01T00:00:00.000Z' }])
    const e = await run(async (store, client) => {
      const draft = await edit(store, (c) => withOption(reword(add(c, 'Fresh'), 'last', 'Two'), 'goals', 'Maybe'))
      let writes = 0
      db.hook = (n, op, name) => {
        if (name !== BANK || (writes += 1) !== 3) return
        db.hook = null
        return async () => {
          await client.collection(RESPONSES).insertOne({ responseId: 'r1', assessment: SG, updatedAt: new Date().toISOString(), sections: { discovery: { answers: { fresh: 'text', goals: ['maybe'] } } } })
          throw Error('timeout')
        }
      }
      return fails(store.publish(SG, 'questions', idOf(draft)))
    })
    expect(e.details.kept.sort()).toEqual(['fresh', 'goals'])
    expect(db.live('fresh').retired).toBe(true)
    expect(db.live('goals').options.map((o) => o.id)).toEqual(['yes', 'no', 'maybe'])
  })

  // Ann's request took the time first and is saved last, 1.5 times the lag after the one of Bob that a list may show
  const LATE_ANSWERS = [
    ['one choice, a new response', 'single', false, ['maybe']],
    ['several choices, a new response', 'multi', false, ['yes', 'maybe']],
    ['one choice, a changed response', 'single', true, ['maybe']],
    ['several choices, a changed response', 'multi', true, ['yes', 'maybe']]
  ]
  test.each(lag > 1000 ? LATE_ANSWERS.slice(-1) : LATE_ANSWERS)('an option chosen in a response saved late, with an earlier time, stays: %s', async (_, display, exists, answer) => {
    const response = (responseId, time, goals) => ({ responseId, assessment: SG, updatedAt: new Date(time).toISOString(), sections: { discovery: { answers: { goals } } } })
    db.data.get(BANK).find((q) => q.questionId === 'goals').display = display
    const start = Date.now()
    db.data.set(RESPONSES, exists ? [response('ann', start, ['no'])] : [])
    const undone = (chosen) => run(async (store, client) => {
      const { live } = await store.getState(SG, 'questions')
      const next = withOption(reword(live.content, 'last', `Two ${chosen}`), 'goals', 'Maybe')
      const responses = client.collection(RESPONSES)
      let writes = 0
      db.hook = (n, op, name) => {
        if (name !== BANK || (writes += 1) !== 2) return
        db.hook = null
        return async () => {
          await responses.insertOne(response(`bob ${chosen}`, start + 30, ['yes']))
          await new Promise((resolve) => setTimeout(resolve, 1.2 * lag))
          if (exists) await responses.updateOne({ responseId: 'ann' }, { $set: response('ann', start, chosen) })
          else await responses.insertOne(response(`ann ${chosen}`, start, chosen))
          throw Error('timeout')
        }
      }
      return fails(store.saveLive(SG, 'questions', next, { editor: 'ann' }))
    })
    const options = () => db.live('goals').options.map((o) => o.id)
    // nobody chose it: it goes again, although others answered the question
    expect((await undone(['no'])).details).toMatchObject({ restored: true, kept: [] })
    expect(options()).toEqual(['yes', 'no'])
    await settle()
    expect((await undone(answer)).details).toMatchObject({ restored: true, kept: ['goals'] })
    expect(options()).toEqual(['yes', 'no', 'maybe'])
  }, 20000)

  test('a question changed outside with an earlier time is not written over, and recorded later', async () => {
    await run(async (store, client) => {
      const early = new Date().toISOString()
      await publish(store, (c) => reword(c, 'goals', 'Two'))
      await settle()
      await client.collection(BANK).updateOne({ assessment: SG, questionId: 'needs' }, { $set: { title: 'By a script', updatedAt: early } })
      // a publish that leaves it alone goes through, one that changes it is refused
      await publish(store, (c) => reword(c, 'last', 'Three'))
      expect(db.live('needs').title).toBe('By a script')
      const e = await fails(store.saveLive(SG, 'questions', reword((await store.getVersion(SG, 'questions', 3)).content, 'needs', 'Mine')))
      expect(e).toMatchObject({ code: 'busy', message: expect.stringContaining('Nothing was published') })
      expect(db.live('needs').title).toBe('By a script')
      await settle()
      await store.startDraft(SG, 'questions')
      expect((await store.getState(SG, 'questions')).live.content.questions[0].title).toBe('By a script')
    })
    expect(recorded().filter(([, source]) => source === 'outside')).toHaveLength(1)
  })

  test('a question saved outside a moment ago is recorded once and not written over', async () => {
    await run(async (store, client) => {
      const draft = await edit(store, (c) => reword(c, 'goals', 'Two'))
      await settle()
      await client.collection(BANK).updateOne({ assessment: SG, questionId: 'needs' }, { $set: { title: 'By a script', updatedAt: new Date().toISOString() } })
      await client.collection(BANK).insertOne(question('extra', 'discovery', 1, 4, { updatedAt: new Date().toISOString() }))
      const e = await fails(store.publish(SG, 'questions', idOf(draft)))
      expect(e).toMatchObject({ code: 'conflict', details: { reason: 'live_changed', liveVersion: 2 } })
      expect(e.details.diff.added.map((q) => q.question)).toEqual(['extra'])
      expect([db.live('needs').title, db.live('goals').title]).toEqual(['By a script', 'Title goals'])
      await store.publish(SG, 'questions', { ...idOf(draft), overwrite: { version: 2, hash: e.details.liveHash } })
    })
    // the draft replaces the title, as confirmed, and the question it doesn't know stays
    expect(db.list(HISTORY).find((r) => r.version === 2).content.questions.map((q) => q.title)).toEqual(['By a script', 'Title goals', 'Title last', 'Title extra'])
    expect([db.live('needs').title, db.live('goals').title, db.live('extra').title]).toEqual(['Title needs', 'Two', 'Title extra'])
    expect(recorded().map(([, source]) => source)).toEqual(['first', 'outside', 'publish'])
  })

  test('a published draft that couldn\'t be removed doesn\'t come back', async () => {
    await run(async (store) => {
      const draft = await edit(store, (c) => reword(c, 'needs', 'One'))
      db.hook = (n, op, name) => { if (op === 'delete' && name === HISTORY) throw Error('timeout') }
      await store.publish(SG, 'questions', idOf(draft))
      db.hook = null
      expect((await store.getState(SG, 'questions')).draft).toBeNull()
      expect((await fails(store.publish(SG, 'questions', idOf(draft)))).code).toBe('not_found')
    })
  })

  test('the prompt: saves, and another one that comes first or is deleted', async () => {
    const id = (n) => `11111111-1111-4111-8111-11111111111${n}`
    await run(async (store, client) => {
      const prompts = client.collection('ai_prompts')
      await store.saveLive('', 'prompt', { promptId: id(1), name: 'Main', text: 'one' }, { editor: 'ann' })
      await store.saveLive('', 'prompt', { promptId: id(1), name: 'Main', text: 'two' }, { editor: 'ann' })
      await store.aside('', 'prompt', () => prompts.insertOne({ promptId: id(2), name: 'Aardvark', text: 'other' }), { editor: 'bob' })
      expect((await store.getState('', 'prompt')).live).toMatchObject({ version: 4, content: { name: 'Aardvark' } })
      await store.aside('', 'prompt', () => prompts.deleteOne({ promptId: id(2) }), { editor: 'bob' })
      // the only one left, so it can be removed
      await store.saveLive('', 'prompt', null, { editor: 'ann' })
    })
    expect(db.list(HISTORY).filter((r) => r.version).map((r) => [r.source, r.editor])).toEqual([['first', ''], ['save', 'ann'], ['save', 'ann'], ['outside', 'bob'], ['outside', 'bob'], ['save', 'ann']])
    expect(db.list('ai_prompts')).toEqual([])
  })

  test('the skill is saved, removed and restored', async () => {
    const skill = (text) => ({ name: 'Mine', text, files: [] })
    await run(async (store) => {
      await store.saveLive(SG, 'skill', skill('one'))
      await store.publish(SG, 'skill', idOf(await edit(store, () => skill('two'), 'skill')))
      await store.saveLive(SG, 'skill', null)
      await store.restore(SG, 'skill', 2)
    })
    expect(db.list('app_settings')[0]).toMatchObject({ text: 'one' })
    expect(recorded().map(([, source]) => source)).toEqual(['first', 'save', 'publish', 'save', 'restore'])
  })
})

test('a large bank is not read question by question unless it was just written', async () => {
  const many = Array.from({ length: 300 }, (x, i) => question(`q${i}`, 'discovery', 1, i))
  db.data.set(BANK, many)
  lag = 2000
  await run(async (store) => {
    const draft = await edit(store, (c) => reword(c, 'q7', 'One'))
    await store.publish(SG, 'questions', idOf(draft))
    await store.getState(SG, 'questions')
    expect(reads[BANK]).toBeLessThan(25)
    // moving the first question to the end changes the place of all of them
    const move = (c) => bank.reorder(c, { questionId: 'q0', position: 300 }).content
    await publish(store, move)
    expect([db.live('q0').order, db.live('q1').order, db.live('q299').order]).toEqual([299, 0, 298])
    // undone near the end: the lists show the old order, but every document was written twice
    const again = await edit(store, (c) => bank.reorder(c, { questionId: 'q0', position: 1 }).content)
    breakAt(270)
    expect(await fails(store.publish(SG, 'questions', idOf(again)))).toMatchObject({ code: 'publish_failed', details: { restored: true } })
    expect(db.live('q0').order).toBe(299)
    await store.publish(SG, 'questions', idOf(again))
  })
  expect(db.list(BANK).map((q) => q.order)).toEqual(many.map((q, i) => i))
  expect(db.live('q7').title).toBe('One')
  expect(recorded().map(([, source, status]) => `${source} ${status}`)).toEqual(['first published', 'publish published', 'publish published', 'publish failed', 'publish published'])
}, 60000)
