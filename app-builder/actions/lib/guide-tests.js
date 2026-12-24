// Test wrap-up guides, made from invented answers (sample-answers.js) by the content MCP server. They have a collection of
// their own, so nothing that lists, counts, exports or copies people's analyses ever sees them.
//   test:<id>                   { test: true, owner, assessment, status, reached, reason, output, ..., expiresAt }
//   slot:<owner>:<day>:<n>      { test: <id>, expiresAt }   one of a person's DAILY_LIMIT tests of that day (UTC)
// The unique _id of a slot is what keeps the limit when several tests are started at once. A slot whose test never
// reached Claude can be taken over by the next test.
const crypto = require('crypto')
const { isNotFound } = require('./db')
const { readOne, readOr } = require('./versions-util')
const { STALE_MS } = require('./ai')

const COLLECTION = 'content_tests'
const DAILY_LIMIT = 5 // tests per person per day; each one costs Claude usage
const KEEP_MS = 24 * 60 * 60 * 1000 // tests
const KEEP_SLOT_MS = 2 * KEEP_MS // longer than the day it is for
const START_WITHIN_MS = 10 * 60 * 1000 // shorter than STALE_MS: a test given up on must not start after all
const START_MARGIN_MS = 60 * 1000 // for one that is being started just then
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const col = (client) => client.collection(COLLECTION)
const keyOf = (id) => `test:${id}`
const iso = (ms) => new Date(ms).toISOString()
const age = (doc) => Date.now() - Date.parse(doc.startedAt || doc.createdAt)

/** Who a test belongs to: a hash of the Adobe user id, so that the records don't name anyone. */
const ownerOf = (user) => crypto.createHash('sha256').update(`guided-discovery test guide\n${user.sub}`).digest('base64url')

const read = (client, id) => (ID_RE.test(String(id)) ? readOne(col(client), { _id: keyOf(id) }) : null)

/** A test that can still be shown, or null. */
async function load (client, id) {
  const doc = await read(client, id)
  return doc && doc.test === true && doc.expiresAt > iso(Date.now()) ? doc : null
}

/** 'waiting', 'running', 'done' or 'failed'. One that didn't start or finish in time has failed. */
function statusOf (doc) {
  if (doc.status === 'done' || doc.status === 'failed') return doc.status
  if (doc.status === 'queued') return age(doc) > START_WITHIN_MS + START_MARGIN_MS ? 'failed' : 'waiting'
  return age(doc) > STALE_MS ? 'failed' : 'running'
}

/** Whether a test counts for the limit. A record that is gone counts: nobody can say that it didn't reach Claude. */
const counts = (doc) => !doc || doc.reached === true || statusOf(doc) !== 'failed'

/* ---- the limit ---- */

const slotKey = (owner, at, n) => `slot:${owner}:${iso(at).slice(0, 10)}:${n}`
const testIn = (client, slot) => read(client, slot.test)

// Whether this slot is now ours. Whatever the write answered, what is stored afterwards decides.
async function take (client, _id, id) {
  let failure = null
  try {
    await col(client).insertOne({ _id, test: id, expiresAt: iso(Date.now() + KEEP_SLOT_MS) })
  } catch (error) { failure = error }
  const slot = await readOne(col(client), { _id })
  if (!slot) throw failure || new Error('a test slot can\'t be read back')
  if (slot.test === id) return true
  if (counts(await testIn(client, slot))) return false
  try {
    await col(client).updateOne({ _id, test: slot.test }, { $set: { test: id } })
  } catch (error) {
    if (!isNotFound(error)) console.error('taking over a test slot failed:', error.name, error.httpStatusCode || error.code || '')
  }
  const now = await readOne(col(client), { _id })
  return Boolean(now) && now.test === id
}

/** The person's tests of today and yesterday that count or are waiting, newest first. */
async function recent (client, owner) {
  const keys = [0, KEEP_MS].flatMap((back) => Array.from({ length: DAILY_LIMIT }, (_, i) => slotKey(owner, Date.now() - back, i + 1)))
  const slots = (await Promise.all(keys.map((_id) => readOne(col(client), { _id })))).filter(Boolean)
  const tests = (await Promise.all(slots.map((s) => load(client, s.test)))).filter(Boolean)
  return tests.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
}

/** How many more tests this person can start today. */
async function left (client, owner) {
  const at = Date.now()
  const used = await Promise.all(Array.from({ length: DAILY_LIMIT }, async (_, i) => {
    const slot = await readOne(col(client), { _id: slotKey(owner, at, i + 1) })
    return Boolean(slot) && counts(await testIn(client, slot))
  }))
  return used.filter((u) => !u).length
}

/* ---- starting one ---- */

/**
 * Saves a test, waiting to be run: its id, or null when the person has none left today. The record comes before the slot,
 * so that a slot always points at a test that can be looked up.
 */
async function add (client, { owner, assessment, request }) {
  const now = Date.now()
  const id = crypto.randomUUID()
  try {
    await col(client).insertOne({ _id: keyOf(id), test: true, owner, assessment, ...request, status: 'queued', createdAt: iso(now), expiresAt: iso(now + KEEP_MS) })
  } catch (error) {
    if (!await read(client, id)) throw error // otherwise only the answer was lost
  }
  for (let n = 1; n <= DAILY_LIMIT; n++) {
    if (await take(client, slotKey(owner, now, n), id)) return id
  }
  await quietly('clean-up', () => col(client).deleteOne({ _id: keyOf(id) }))
  return null
}

/** Gives up on a test that is still waiting. False when it did start. */
async function cancel (client, id) {
  try {
    await col(client).updateOne({ _id: keyOf(id), status: 'queued' }, { $set: { status: 'failed', reason: 'not-started', finishedAt: iso(Date.now()) } })
  } catch (error) {
    if (!isNotFound(error)) throw error
  }
  const doc = await read(client, id)
  return !doc || doc.status === 'failed'
}

/* ---- running one (the ai-analysis action) ---- */

/** The test to run now, or null when there is none, or it already started or waited too long. Only one caller gets it. */
async function claim (client, id) {
  const waiting = await read(client, id)
  if (!waiting || waiting.test !== true || waiting.status !== 'queued' || age(waiting) > START_WITHIN_MS) return null
  const run = crypto.randomUUID()
  try {
    await col(client).updateOne({ _id: waiting._id, status: 'queued' }, { $set: { status: 'running', run, startedAt: iso(Date.now()) } })
  } catch (error) {
    if (!isNotFound(error)) console.error('claiming a test guide failed:', error.name, error.httpStatusCode || error.code || '')
  }
  const doc = await read(client, id)
  if (!doc || doc.run !== run) return null
  if (Date.now() - Date.parse(doc.createdAt) <= START_WITHIN_MS + START_MARGIN_MS) return doc
  // the write took so long that the person was already told that this test failed
  await quietly('give-up', () => col(client).updateOne({ _id: doc._id, run }, { $set: { status: 'failed', reason: 'late', finishedAt: iso(Date.now()) } }))
  return null
}

const update = (client, id, fields) => col(client).updateOne({ _id: keyOf(id) }, { $set: fields })

/* ---- clean-up ---- */

async function quietly (what, run) {
  try { await run() } catch (error) { console.error(`test guide ${what} failed:`, error.name, error.httpStatusCode || error.code || '') }
}

/** Deletes what has expired, each by its _id. There is no timer in App Builder's database, so starting a test does this. */
const sweep = (client) => quietly('sweep', async () => {
  const expired = { expiresAt: { $lte: iso(Date.now()) } }
  const docs = await readOr([], () => col(client).find(expired).project({ _id: 1 }).limit(200).toArray())
  for (const { _id } of docs) await col(client).deleteOne({ _id })
})

module.exports = { COLLECTION, DAILY_LIMIT, ID_RE, ownerOf, load, statusOf, counts, recent, left, add, cancel, claim, update, sweep }
