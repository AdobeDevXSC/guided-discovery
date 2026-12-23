jest.mock('@adobe/aio-sdk', () => ({ Core: { AuthClient: { generateAccessToken: async () => ({ access_token: 't' }) } } }))
jest.mock('@adobe/aio-lib-db', () => ({ init: jest.fn() }))
const libDb = require('@adobe/aio-lib-db')
const { withDb } = require('../actions/lib/db')
const { createStore } = require('../actions/lib/versions')
const { fakeDb, question } = require('./fixtures/versions-db')

const SG = 'self-guided'

// The service as it is: a read that doesn't ask for the primary doesn't see what was saved a moment ago.
function lagging (db) {
  const before = new Map()
  const collection = (name) => {
    const col = db.client.collection(name)
    const old = (options) => (options.readPreference === 'primary' ? col : fakeDb({ [name]: before.get(name) || db.list(name) }).client.collection(name))
    const saving = (op) => async (...args) => { before.set(name, db.list(name)); return col[op](...args) }
    return {
      name,
      createIndex: col.createIndex,
      insertOne: saving('insertOne'),
      updateOne: saving('updateOne'),
      deleteOne: saving('deleteOne'),
      findOne: async (filter, options = {}) => old(options).findOne(filter),
      find: (filter, options = {}) => old(options).find(filter),
      countDocuments: async (filter, options = {}) => old(options).countDocuments(filter)
    }
  }
  return { collection, close: jest.fn() }
}

let db
beforeEach(() => {
  db = fakeDb({ assessment_questions: [question('needs', 'discovery', 1, 1)] })
  libDb.init.mockResolvedValue({ connect: async () => lagging(db) })
})

test('what was just saved can be read, by every kind of read', async () => {
  await withDb({}, async (client) => {
    const col = client.collection('things')
    await col.insertOne({ _id: 'a', n: 1 })
    expect((await col.findOne({ _id: 'a' })).n).toBe(1)
    expect(await col.find({ n: 1 }).toArray()).toHaveLength(1)
    expect(await col.countDocuments({ n: 1 })).toBe(1)
    await expect(col.findOne({ _id: 'a' }, { readPreference: 'secondary' })).rejects.toThrow('not found')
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
