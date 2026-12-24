// The assessments there are: those in assessments/catalog.json, and in orgs with both the "content-mcp" and the
// "shared-questions" feature also the ones people added. An added assessment always has both audiences, one set of questions,
// one skill and one template, and no score. Its name and texts are the content kind "assessment" and whether it is
// offline is the kind "availability" (versions-kinds.js), both in the collection assessment_catalog.
//
// What was read is kept for one request only, never in the container, so every container gives the same answer
// a moment after a publish. Actions open the database with withAssessments() instead of withDb(), and then
//   { all: true } reads all of them, unpublished ones included (MCP server and admin viewer)
//   ensure(client, key) reads the one a public request is about. A key from catalog.json never causes a read.
// Without the features withAssessments() is withDb() and nothing here reads anything.
const { AsyncLocalStorage } = require('async_hooks')
const { assessments: BUILT_IN } = require('../assessments/catalog.json')
const features = require('./features')

const COLLECTION = 'assessment_catalog'
const INDEXES = [{ spec: { key: 1 }, options: { unique: true } }]
const TYPES = ['self-guided', 'facilitator-led']
const GUIDE_OUTPUTS = ['template', 'plain']
const MAX_ID = 48 // an audience's key is up to 16 characters longer, and keys can have 64
const MAX_NAME = 60
const MAX_TITLE = 120
const MAX_INTRO = 2000
const MAX_ADDED = 200

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const KEY_RE = /^([a-z0-9]+(?:-[a-z0-9]+)*)-(self-guided|facilitator-led)$/
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’()+,./:-]*$/u
// other names that are part of addresses, next to assessments' keys
const RESERVED = ['facilitator', 'aem-facilitator', 'facilitator-attendees', 'new-assessment-template', 'standard-assessment', 'shared', 'all']

const BUILT_IN_KEYS = new Set(BUILT_IN.flatMap((a) => [a.id, a.questions, ...a.audiences.map((x) => x.id)]))

const requests = new AsyncLocalStorage()

/** Whether this org can have added assessments. */
const enabled = () => features.enabled(features.CONTENT_MCP) && features.enabled(features.SHARED_QUESTIONS)

const aboutKey = (id) => `about:${id}`
const availabilityKey = (id) => `availability:${id}`

const isId = (id) => typeof id === 'string' && id.length <= MAX_ID && ID_RE.test(id) && !BUILT_IN_KEYS.has(id) && !RESERVED.includes(id) && !KEY_RE.test(id)

/** { id, type } of a key with the form of an added assessment's audience, or null. Says nothing about whether it exists. */
function partsOf (key) {
  if (typeof key !== 'string' || BUILT_IN_KEYS.has(key) || !enabled()) return null
  const [, id, type] = KEY_RE.exec(key) || []
  return isId(id) ? { id, type } : null
}

/** The key the questions, skill and template of an added assessment are stored under; any other key as it is. */
const contentKeyOf = (key) => {
  const parts = partsOf(key)
  return parts ? `${parts.id}-facilitator-led` : key
}

/** The catalog entry of an added assessment, in the form of those in catalog.json. */
function entryOf (id, about, { published, offline = false, offlineSince = null } = {}) {
  const called = /\bassessment$/i.test(about.name) ? about.name : `${about.name} assessment`
  return {
    id,
    name: about.name,
    fullName: about.title,
    called,
    questions: `${id}-facilitator-led`,
    audiences: TYPES.map((type) => ({ id: `${id}-${type}`, type, title: `${called} (${type})` })),
    added: true,
    published,
    offline,
    ...(offline && { offlineSince }),
    intro: about.intro || '',
    guideOutput: about.guideOutput === 'plain' ? 'plain' : 'template'
  }
}

/* ---- what is known in this request ---- */

const found = () => (requests.getStore() || { entries: new Map() }).entries
const added = () => [...found().values()].filter(Boolean)
/** Every assessment known in this request, the ones in catalog.json first. */
const all = () => [...BUILT_IN, ...added()]
const find = (key) => all().find((a) => a.id === key || a.audiences.some((x) => x.id === key))
/** The entry of an added assessment, or undefined. */
const addedOf = (key) => { const entry = find(key); return entry && entry.added ? entry : undefined }
/** Whether the added assessments couldn't be read in this request. */
const unreadable = () => Boolean((requests.getStore() || {}).unreadable)

const UNKNOWN = 'unknown assessment'
const TRY_LATER = 'the added assessments can’t be read right now; try again in a few minutes'
const CLOSED = 'this assessment is not taking new responses right now'

/** Whether it has a question to ask. Without one, which only a change outside the content tools can cause, it is closed. */
async function asksSomething (client, key) {
  const { readOne } = require('./versions-util')
  return Boolean(await readOne(client.collection('assessment_questions'), { assessment: contentKeyOf(key), retired: { $ne: true } }))
}

/** Whether an added assessment, read before, takes no new responses. `sections`: its published ones (sectionsOf in questions.js). */
const isClosed = (key, sections) => Boolean(addedOf(key).offline) || ![...sections.values()].some(({ data }) => data.questions.some((q) => q.retired !== true))

/**
 * Why nobody can start this added assessment, or '' when they can. One that isn't published is unknown to the public.
 * `since`: when this person handed in the form of the same assessment, if they did. Whoever did so before it went offline may go on.
 */
async function startError (client, key, since) {
  if (!partsOf(key)) return UNKNOWN
  const entry = await ensure(client, key)
  if (!entry || !entry.published) return UNKNOWN
  if (entry.offline && !(since && entry.offlineSince && since <= entry.offlineSince)) return CLOSED
  return await asksSomething(client, key) ? '' : CLOSED
}
/** Whether the public may see an added assessment's page and questions. Offline ones too: people finish what they started. */
async function isPublic (client, key) {
  if (!partsOf(key)) return false
  const entry = await ensure(client, key)
  return Boolean(entry && entry.published)
}

/* ---- reading ---- */

// Reads one assessment by exact keys, which is always up to date (see lib/db.js).
async function read (client, id, { drafts }) {
  const { readOne } = require('./versions-util')
  const col = client.collection(COLLECTION)
  const [about, availability] = await Promise.all([readOne(col, { key: aboutKey(id) }), readOne(col, { key: availabilityKey(id) })])
  if (about) return entryOf(id, about, { published: true, offline: Boolean(availability && availability.offline), offlineSince: (availability && availability.updatedAt) || null })
  if (!drafts) return null
  const draft = await readOne(client.collection('content_versions'), { _id: `draft:${id}:assessment` })
  return draft && draft.content ? entryOf(id, draft.content, { published: false }) : null
}

/** Reads the assessment a key belongs to, unless it is in catalog.json. Returns its entry, or undefined when there is none. */
async function ensure (client, key, options = {}) {
  const parts = partsOf(key)
  if (!parts) return addedOf(key)
  const entries = found()
  if (!entries.has(parts.id)) entries.set(parts.id, await read(client, parts.id, options))
  return addedOf(key)
}

/** Reads one again after it was created or changed. */
async function refresh (client, id) {
  const entry = await read(client, id, { drafts: true })
  if (entry) found().set(id, entry)
  else found().delete(id)
  return entry
}

/** The entry of an added assessment with the texts of its draft, if it has one: how it will look once that is published. */
async function preview (client, key) {
  const { readOne } = require('./versions-util')
  const { id } = partsOf(key)
  const entry = await ensure(client, key, { drafts: true })
  const draft = entry && await readOne(client.collection('content_versions'), { _id: `draft:${id}:assessment` })
  return entry && entryOf(id, draft && draft.content ? draft.content : { name: entry.name, title: entry.fullName, intro: entry.intro, guideOutput: entry.guideOutput }, { published: entry.published })
}

// A list can miss what was just saved, so what it doesn't show is asked for one by one.
async function idsOf (col, filter, field) {
  const { readOr, readOne } = require('./versions-util')
  const ids = (await readOr([], () => col.find(filter).limit(MAX_ADDED).toArray())).map((d) => d[field])
  while (ids.length < MAX_ADDED) {
    const more = await readOne(col, { ...filter, [field]: { $nin: ids } })
    if (!more) break
    ids.push(more[field])
  }
  return ids
}

async function readAll (client) {
  const store = requests.getStore()
  try {
    const lists = await Promise.all([
      idsOf(client.collection(COLLECTION), { kind: 'about' }, 'assessmentId'),
      idsOf(client.collection('content_versions'), { kind: 'assessment', record: 'draft' }, 'assessment')
    ])
    const ids = [...new Set(lists.flat())].filter(isId).sort()
    const entries = await Promise.all(ids.map((id) => read(client, id, { drafts: true })))
    entries.forEach((entry, i) => { if (entry) store.entries.set(ids[i], entry) })
  } catch (e) {
    // the ones in catalog.json keep working
    store.unreadable = true
    console.error('could not read the added assessments:', e.name, e.httpStatusCode || e.code || '')
  }
}

/** Runs fn with a memory of its own for the assessments read in it. */
const request = (fn) => (enabled() ? requests.run({ entries: new Map() }, fn) : fn())

/** withDb() for actions that work with assessments. `all`: read all added ones first. */
function withAssessments (params, fn, { all: everything = false } = {}) {
  const { withDb } = require('./db') // only here: some scripts use this file without a database
  if (!enabled()) return withDb(params, fn)
  return withDb(params, (client) => request(async () => {
    if (everything) await readAll(client)
    return fn(client)
  }))
}

/* ---- names ---- */

const slugOf = (text) => String(text).normalize('NFKD').replace(/\p{M}/gu, '').replace(/&/g, ' and ').toLowerCase()
  .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

const idFor = (name) => slugOf(name).slice(0, MAX_ID).replace(/-+$/, '')

/** The assessments that are already called this. `except`: the id of the one that is being renamed. */
function sameNames (name, except) {
  const wanted = slugOf(name)
  const bare = (text) => slugOf(text).replace(/-assessment$/, '')
  return all().filter((a) => a.id !== except).filter((a) =>
    [a.id, a.name, a.fullName, a.questions, ...a.audiences.flatMap((x) => [x.id, x.title])].some((x) => slugOf(x) === wanted || bare(x) === bare(name)))
}
const sameName = (name, except) => sameNames(name, except)[0]

const clean = (v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n') : '').trim()

/** Checks an assessment's name and texts: { name, title, intro, guideOutput }. */
function validateAssessment (input) {
  const errors = {}
  const s = input && typeof input === 'object' ? input : {}
  const name = clean(s.name)
  const title = clean(s.title) || name
  const intro = clean(s.intro)
  if (!name) errors.name = 'required'
  else if (name.length > MAX_NAME) errors.name = `at most ${MAX_NAME} characters`
  else if (!NAME_RE.test(name)) errors.name = 'use letters, numbers, spaces and simple punctuation such as & ( ) - , . only'
  else if (/\b(self-guided|facilitator-led)\b/i.test(name)) errors.name = 'leave out "self-guided" and "facilitator-led": every new assessment has both audiences'
  else if (!isId(idFor(name))) errors.name = 'this name can\'t be used; choose another one with at least one letter from A to Z or a number'
  if (title.length > MAX_TITLE) errors.title = `at most ${MAX_TITLE} characters`
  else if (/[\n\t]/.test(title)) errors.title = 'must be one line'
  if (intro.length > MAX_INTRO) errors.intro = `at most ${MAX_INTRO.toLocaleString('en-US')} characters`
  const guideOutput = s.guideOutput === undefined ? 'template' : s.guideOutput
  if (!GUIDE_OUTPUTS.includes(guideOutput)) errors.guideOutput = `must be ${GUIDE_OUTPUTS.join(' or ')}`
  return { name, title, intro, guideOutput, errors }
}

module.exports = {
  CLOSED,
  COLLECTION, INDEXES, BUILT_IN, TYPES, GUIDE_OUTPUTS, MAX_NAME, MAX_TITLE, MAX_INTRO, MAX_ID,
  enabled, aboutKey, availabilityKey, isId, partsOf, contentKeyOf,
  TRY_LATER, added, all, find, addedOf, unreadable, startError, isClosed, isPublic,
  ensure, refresh, reload: readAll, preview, request, withAssessments, idFor, sameName, sameNames, validateAssessment
}
