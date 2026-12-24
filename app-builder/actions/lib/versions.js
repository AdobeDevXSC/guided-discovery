// Drafts, history, publish and restore for the content people edit: an assessment's questions, wrap-up skill
// and template, and the wrap-up prompt every assessment shares (see lib/versions-kinds.js for the kinds).
//
//   const store = createStore(client)
//   await store.startDraft('self-guided', 'questions', { editor })
//
// Everything is kept in the collection content_versions, with an _id built from what the record is:
//   lock:<assessment>:<kind>            who is changing the item now (record 'lock')
//   draft:<assessment>:<kind>           the one shared draft (record 'draft')
//   v:<assessment>:<kind>:<version>     a numbered version (record 'history')
//   d:<versionId>:<revision>            a discarded draft (record 'history')
// The database always keeps _id unique, whether or not the other indexes could be created, so two people can't
// create two drafts, hold the lock together, or use the same version number.
//
// The database has no transactions. A publish therefore takes the item's lock, saves what it is about to do
// (status 'publishing', with the previous and the next content), writes the live documents that change, reads them
// back, and marks the version published. If something fails, it puts the previous content back. If the process
// dies, the next change to the item, or recover(), finishes the publish or undoes it.
//
// A list (find) can be some 50 ms or more behind, so it may not show what was just saved, not even to the process that saved
// it. Reads of one document (findOne) and conditional writes are always current. So nothing here is decided by a
// list alone: records are found by findOne or by their _id, live documents that were or will be written are read one by one,
// and lists of live content are corrected (see versions-kinds.js). Only history() shows a list as it is.
//
// Once a publish has been read back it is marked (verified) and only ever finished, never undone.
//
// What can still go wrong: the lock is checked right before each batch of live writes, not in the same step as the
// writes. A process that stalls between the two for longer than the lock lasts, or a request the database applies
// late, can write after another process took over. Each update requires the live document's updatedAt to be as
// last read, and undoing a publish gives every document it could have written a new one, so a late update no
// longer matches. That leaves a late insert: a question that was being added can still appear after the undo. It isn't
// lost or silent: the next change records it as changed outside. And a process that dies between reading back and
// marking leaves a publish that an outside edit can still get undone; its caller was never told it worked.
const crypto = require('crypto')
const questionBank = require('./questions')
const kinds = require('./versions-kinds')
const { ADMIN_ASSESSMENT_IDS } = require('../assessments/schema')
const catalog = require('./assessment-catalog')
const { ORDER, keyFor, isThere } = require('./assessment-ready')
const { questionSetOf } = require('./question-sets')
const { ensureIndexes } = require('./db')
const { ContentError, SHARED, same, clone, hashOf, isNotFound, readOr, readOne } = require('./versions-util')

const COLLECTION = 'content_versions'
const INDEXES = [
  { spec: { assessment: 1, kind: 1, record: 1, recordedAt: -1, version: -1, versionId: 1 }, options: {} },
  { spec: { assessment: 1, kind: 1, record: 1, version: -1 }, options: {} },
  { spec: { assessment: 1, kind: 1, record: 1, status: 1, version: -1 }, options: {} },
  { spec: { versionId: 1 }, options: {} }
]
// of an added assessment itself, not of its content: only in orgs that can have them (assessment-catalog.js)
const CATALOG_KINDS = ['assessment', 'availability']
const KINDS = Object.keys(kinds).filter((k) => !CATALOG_KINDS.includes(k))

const MAX_NOTE = 500
const SAME_ENVIRONMENTS = 'same_environments' // a value of keepKeys, see reserve
// the database takes documents up to 16 MB, and a publish in progress holds two snapshots
const MAX_BYTES = 4 * 1024 * 1024
const MAX_PAGE = 100
const BATCH = 10
const LOCK_MS = 60000
const WAIT_MS = 5000
const POLL_MS = 250
// how long a write that got no answer may still be saved: well over the minute an action can run
const LATE_MS = 5 * 60 * 1000

const NO_CONTENT_HASH = hashOf(null)

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const person = (editor) => editor || 'someone'

// Thrown inside a publish when another process has taken over the lock.
class LockLost extends Error {}

// Runs a conditional update and says whether it was applied. The service decides what a filter that matches nothing
// gives: matchedCount 0 or a "document not found" error; both mean no. When the answer is unclear (no count,
// or a failed request that may have been applied), `applied` re-reads and decides.
async function updateIf (col, filter, update, applied) {
  let failure = null
  try {
    const res = await col.updateOne(filter, update)
    if (res && typeof res.matchedCount === 'number') return res.matchedCount > 0
  } catch (e) {
    if (isNotFound(e)) return false
    failure = e
  }
  if (await applied()) return true
  if (failure) throw failure
  return false
}

// Inserts a document with a fixed _id. Returns what is stored under it: ours, or the one that got there first.
async function insertOnce (col, doc) {
  let failure = null
  try { await col.insertOne(doc) } catch (e) { failure = e }
  const stored = await readOne(col, { _id: doc._id })
  if (!stored) throw failure || Error('the inserted record can’t be read back')
  return stored
}

/** A record without its content, as lists and results show it. */
function summaryOf (r, shared) {
  const own = {
    versionId: r.versionId,
    assessment: shared ? null : r.assessment,
    kind: r.kind,
    shared,
    version: r.version || null,
    status: r.status,
    source: r.source || null,
    none: r.none === true,
    hash: r.hash,
    baseVersion: r.baseVersion || null,
    baseHash: r.baseHash || null,
    editor: r.editor || '',
    note: r.note || '',
    summary: r.summary || '',
    createdAt: r.createdAt || null,
    updatedAt: r.updatedAt || null,
    recordedAt: r.recordedAt || null,
    publishedAt: r.publishedAt || null,
    publishedBy: r.publishedBy || ''
  }
  if (r.revision) own.revision = r.revision
  if (r.baseSharedHash) own.baseSharedHash = r.baseSharedHash
  if (r.restoredFrom) own.restoredFrom = r.restoredFrom
  if (r.moved && r.moved.length) own.moved = r.moved
  if (r.status === 'discarded' && r.discardedBy) own.discardedBy = r.discardedBy
  if (r.status === 'failed') own.error = r.error || ''
  return own
}
const withContent = (r, shared) => ({ ...summaryOf(r, shared), content: r.none ? null : clone(r.content) })

/**
 * The content tools' store on an open database client. Options, mostly for tests: now() (a Date), uuid(), sleep(ms),
 * lockMs (how long a dead process can hold an item), waitMs (how long to wait for someone else's change). asStored: true is for
 * reading the history of a set of questions that the assessment no longer uses.
 *
 * Content by kind ("null" means nothing is saved; questions are never null):
 *   questions { questions: [{ questionId, section, sectionTitle, sectionOrder, order, title, help, display, required, options, retired?, ... }] }
 *   skill     { name, text, files: [{ path, text }] }
 *   template  { text }
 *   prompt    { promptId, name, text }, shared by all assessments (the assessment argument is ignored)
 *   assessment { name, title, intro, guideOutput } and availability { offline }, of an added assessment, by its id
 *
 * A skill or template saved without an assessment is the shared one, which the CJA assessments use while they have none
 * of their own. It is an item of its own: give '' (or nothing) as the assessment.
 *
 * Every function can throw a ContentError (see lib/versions-util.js); a database that can't be reached throws its own error.
 */
function createStore (client, options = {}) {
  const {
    now = () => new Date(),
    uuid = () => crypto.randomUUID(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    lockMs = LOCK_MS,
    waitMs = WAIT_MS,
    asStored = false
  } = options
  const col = client.collection(COLLECTION)
  const iso = () => new Date(now()).toISOString()
  const ms = () => new Date(now()).getTime()

  /* ---- arguments ---- */

  // The questions of an assessment are one item whichever of its audiences is named. `stored` takes the name as it is saved,
  // to repair or look at questions that were kept separately before.
  function itemOf (assessment, kind, { stored = asStored } = {}) {
    if (typeof kind !== 'string' || !has(kinds, kind) || (CATALOG_KINDS.includes(kind) && !catalog.enabled())) throw new ContentError('invalid', `There is no content of this kind. Use one of: ${KINDS.join(', ')}.`, { errors: { kind: 'unknown' } })
    const adapter = kinds[kind]
    if (CATALOG_KINDS.includes(kind)) {
      if (!catalog.isId(assessment)) throw new ContentError('invalid', 'There is no added assessment with this name.', { errors: { assessment: 'unknown' } })
      return { adapter, kind, assessment, shared: false, where: { assessment, kind }, id: `${assessment}:${kind}` }
    }
    const given = assessment === undefined || assessment === null || assessment === '' || assessment === SHARED
    if (!asStored && catalog.partsOf(assessment) && !catalog.addedOf(assessment) && catalog.unreadable()) throw new Error(catalog.TRY_LATER)
    if (given ? !(adapter.shared || adapter.sharedToo) : !ADMIN_ASSESSMENT_IDS.includes(assessment) && !catalog.addedOf(assessment) && !(asStored && catalog.partsOf(assessment))) {
      throw new ContentError('invalid', `There is no assessment with this name. Use one of: ${[...ADMIN_ASSESSMENT_IDS, ...catalog.added().map((a) => a.questions)].join(', ')}.`, { errors: { assessment: 'unknown' } })
    }
    const shared = adapter.shared || given
    const key = shared ? SHARED : kind === 'questions' && !stored ? questionSetOf(assessment) : catalog.contentKeyOf(assessment)
    return { adapter, kind, assessment: key, shared, where: { assessment: key, kind }, id: `${key}:${kind}` }
  }

  function noteOf (note) {
    const text = typeof note === 'string' ? note.trim() : ''
    if (text.length > MAX_NOTE) throw new ContentError('invalid', `The note is too long. Use at most ${MAX_NOTE} characters.`, { errors: { note: `at most ${MAX_NOTE} characters` } })
    return text
  }

  const editorOf = (editor) => String(editor || '').trim().slice(0, 200)

  function checkSize (content) {
    const bytes = Buffer.byteLength(JSON.stringify(content))
    if (bytes > MAX_BYTES) {
      throw new ContentError('invalid', `This content is too large to save (${(bytes / 1048576).toFixed(1)} MB). The limit is ${MAX_BYTES / 1048576} MB.`, { errors: { content: 'too large' }, bytes, maxBytes: MAX_BYTES })
    }
  }

  // Cleans and checks content; throws 'invalid' with every problem by field.
  function checked (item, content, { ref, live, restoring }) {
    if (content === undefined) throw new ContentError('invalid', 'There is no content to save.', { errors: { content: 'required' } })
    if (content !== null) checkSize(content)
    const res = item.adapter.check(content, { ref, live, restoring })
    const problems = Object.entries(res.errors)
    if (problems.length) {
      const some = problems.slice(0, 3).map(([field, message]) => `${field}: ${message}`).join('; ')
      const more = problems.length > 3 ? ` (and ${problems.length - 3} more)` : ''
      throw new ContentError('invalid', `The ${item.adapter.label} can’t be saved. ${some}${more}.`, { errors: res.errors })
    }
    if (res.content !== null) checkSize(res.content)
    return res.content
  }

  function needRevision (versionId, revision) {
    const errors = {}
    if (typeof versionId !== 'string' || !versionId) errors.versionId = 'required'
    if (!Number.isInteger(revision) || revision < 1) errors.revision = 'required'
    if (Object.keys(errors).length) {
      throw new ContentError('invalid', 'Say which draft and which revision of it you have seen, so that newer changes by others aren’t lost.', { errors })
    }
  }

  /* ---- the lock ---- */

  // Takes the item's lock, waiting a little for someone else to finish. `fence` goes up with every holder.
  async function lock (item, wait) {
    const _id = `lock:${item.id}`
    const token = uuid()
    const polls = wait ? Math.ceil(waitMs / POLL_MS) : 0
    for (let i = 0; ; i += 1) {
      const held = await readOne(col, { _id })
      const next = { token, fence: held ? held.fence + 1 : 1, expiresAt: ms() + lockMs }
      let mine = false
      if (!held) {
        mine = (await insertOnce(col, { _id, record: 'lock', ...item.where, ...next })).token === token
      } else if (!held.token || Number(held.expiresAt) <= ms()) {
        mine = await updateIf(col, { _id, fence: held.fence, token: held.token }, { $set: next }, async () => {
          const doc = await readOne(col, { _id })
          return Boolean(doc && doc.token === token)
        })
      }
      if (mine) return { _id, token, fence: next.fence }
      if (i >= polls) throw new ContentError('busy', `Someone else is changing the ${item.adapter.label} right now. Try again in a minute.`)
      await sleep(POLL_MS)
    }
  }

  // Proves the lock is still ours and extends it, in one conditional write. The SDK returns large numbers, such as
  // times, as Long objects, so they are compared with Number().
  async function guard (held) {
    const expiresAt = ms() + lockMs
    const ours = await updateIf(col, { _id: held._id, token: held.token, fence: held.fence }, { $set: { expiresAt } }, async () => {
      const doc = await readOne(col, { _id: held._id })
      return Boolean(doc && doc.token === held.token && Number(doc.expiresAt) === expiresAt)
    })
    if (!ours) throw new LockLost('the lock was taken over')
  }

  async function unlock (held) {
    try {
      await col.updateOne({ _id: held._id, token: held.token }, { $set: { token: null } })
    } catch (e) { /* it expires by itself */ }
  }

  /* ---- live content ---- */

  // `latest` is the version that should be live, `last` the last record of the history.
  const liveOf = async (item, latest, last) => {
    const read = await item.adapter.read(client, item.assessment, {
      ...(latest ? { expected: contentOf(latest) } : {}),
      suspects: last ? [...(last.kept || []), ...(last.leftAlone || [])] : []
    })
    return { ...read, hash: hashOf(read.content) }
  }

  // Who saved the live content last, and when.
  function lastSaved (item, live) {
    const keys = [...item.adapter.unitsOf(live.content).keys()]
    const metas = keys.map((k) => live.units.get(k).meta).filter((m) => m.updatedAt)
    const last = metas.reduce((a, m) => (!a || m.updatedAt > a.updatedAt ? m : a), null)
    return { editor: (last && last.updatedBy) || '', at: (last && last.updatedAt) || null }
  }

  // The documents that differ between two snapshots: [{ key, prev, next }], null where there is none.
  function changesBetween (item, before, after) {
    const a = item.adapter.unitsOf(before)
    const b = item.adapter.unitsOf(after)
    return [...new Set([...a.keys(), ...b.keys()])]
      .map((key) => ({ key, prev: a.get(key) || null, next: b.get(key) || null }))
      .filter((c) => !same(c.prev, c.next))
  }

  const valueAt = (live, key) => (live.units.has(key) ? live.units.get(key).value : null)

  // Makes one live document hold `to`, only if it is still as `live` read it.
  async function writeUnit (item, key, live, to, meta) {
    const target = client.collection(item.adapter.collection)
    const where = item.adapter.where(item.assessment, key)
    const current = live.units.get(key)
    const stamps = Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined && v !== null))
    if (!current) {
      if (to) await target.insertOne({ ...where, ...clone(to), ...stamps })
      return
    }
    const unchanged = { ...where, updatedAt: current.meta.updatedAt === undefined ? null : current.meta.updatedAt }
    let res
    try {
      if (!to) {
        res = await target.deleteOne(unchanged)
      } else {
        const set = { ...stamps }
        const unset = {}
        for (const f of Object.keys(to)) if (!has(current.value, f) || !same(to[f], current.value[f])) set[f] = clone(to[f])
        for (const f of Object.keys(current.value)) if (to[f] === undefined) unset[f] = ''
        for (const f of ['updatedAt', 'updatedBy']) if (!has(stamps, f)) unset[f] = ''
        res = await target.updateOne(unchanged, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) })
      }
    } catch (e) {
      if (!isNotFound(e)) throw e
      res = { matchedCount: 0, deletedCount: 0 }
    }
    // without a count, the read-back that follows decides
    const count = res && (to ? res.matchedCount : res.deletedCount)
    if (count === 0) throw Error(`the live document ${key} was changed by someone else at the same time`)
  }

  // Writes in small batches, checking the lock before each. Waits for a whole batch even when a write in it fails,
  // so nothing is still on its way when the rollback starts.
  async function inBatches (held, list, write) {
    for (let i = 0; i < list.length; i += BATCH) {
      await guard(held)
      const results = await Promise.allSettled(list.slice(i, i + BATCH).map(write))
      const bad = results.find((r) => r.status === 'rejected')
      if (bad) throw bad.reason
    }
  }

  const isApplied = (live, changes) => changes.every((c) => same(valueAt(live, c.key), c.next))

  // Reads the live documents of these changes as they are now. When there was content before, finding nothing at all is an
  // error and not an answer.
  const liveAgain = async (item, previous, changes) => ({
    units: await item.adapter.readUnits(client, item.assessment, changes.map((c) => c.key), { strict: item.adapter.unitsOf(previous).size > 0 })
  })

  // The time of a rollback write, never one the document already had: a write by the stalled process, which
  // requires the old updatedAt, then no longer matches.
  const freshStamp = (...old) => {
    let t = ms()
    while (old.includes(new Date(t).toISOString())) t += 1
    return new Date(t).toISOString()
  }

  /**
   * Puts the previous content back after a publish that didn't finish. Returns { leftAlone, kept }.
   * leftAlone: documents that are not as before, and weren't written by this publish either (by their content
   * or their time), so someone else changed them.
   * kept: added questions someone answered in the meantime, or for which that couldn't be checked. They are retired
   * instead of deleted, and options added to a question stay for the same reason. Without an answer an added
   * question is deleted, by its exact key and only as this publish wrote it. Other processes know the
   * questions for up to 30 seconds, so an answer can still arrive after the check; keys in the history are never
   * given to another question, so it can't be mistaken for the answer to one.
   */
  async function putBack (item, held, record, changes) {
    const metas = new Map((record.previousMeta || []).map(({ key, ...meta }) => [key, meta]))
    const metaOf = (key) => metas.get(key) || {}
    const keep = item.adapter.keepAnswered ? await item.adapter.keepAnswered(client, item.assessment, changes, record.createdAt) : new Map()
    const target = (c) => (keep.has(c.key) ? keep.get(c.key) : c.prev)
    // an earlier attempt may have kept a question that no longer has to be
    const asKept = (c) => (item.kind === 'questions' && !c.prev && c.next ? { ...c.next, retired: true } : undefined)
    const isBack = (value, c) => same(value, target(c)) || same(value, c.prev)
    const written = (live, c) => {
      const value = valueAt(live, c.key)
      return !isBack(value, c) && (same(value, c.next) || (value !== null && same(value, asKept(c))) ||
        (live.units.has(c.key) && live.units.get(c.key).meta.updatedAt === record.createdAt))
    }
    // as before, but a late write by the publish would still be accepted
    const exposed = (live, c) => live.units.has(c.key) && isBack(valueAt(live, c.key), c) &&
      (live.units.get(c.key).meta.updatedAt || null) === (metaOf(c.key).updatedAt || null)
    const result = (live) => ({
      leftAlone: changes.filter((c) => !isBack(valueAt(live, c.key), c)).map((c) => c.key),
      kept: changes.filter((c) => keep.has(c.key) && same(valueAt(live, c.key), target(c))).map((c) => c.key)
    })
    const previous = previousOf(record)
    let failure = null
    for (let round = 0; round < 2; round += 1) {
      try {
        const live = await liveAgain(item, previous, changes)
        const wrong = changes.filter((c) => written(live, c) || exposed(live, c))
        if (!wrong.length) return result(live)
        await inBatches(held, wrong, (c) => {
          const to = written(live, c) ? target(c) : valueAt(live, c.key)
          const meta = metaOf(c.key)
          return writeUnit(item, c.key, live, to, { ...meta, updatedAt: freshStamp(record.createdAt, meta.updatedAt), updatedBy: meta.updatedBy || (c.prev ? null : record.editor) })
        })
      } catch (e) {
        if (e instanceof LockLost) throw e
        failure = e
      }
    }
    const live = await liveAgain(item, previous, changes)
    if (!changes.some((c) => written(live, c))) return result(live)
    throw failure || Error('the previous content can’t be read back')
  }

  /* ---- history records ---- */

  const contentOf = (record) => (record.none ? null : record.content)
  const previousOf = (record) => (record.previousNone ? null : record.previous)
  const newKeysOf = (item, content, before) => (item.adapter.newKeys ? { newKeys: item.adapter.newKeys(content, before) } : {})

  const numbered = (item, version) => readOne(col, { _id: `v:${item.id}:${version}` })

  // The last numbered record, whatever its status. Numbers have no gaps, so from the last one a list shows,
  // the next ones are read until there is none.
  async function lastRecord (item) {
    const [hint] = await readOr([], () => col.find({ ...item.where, record: 'history' }).sort({ version: -1 }).project({ version: 1 }).limit(1).toArray())
    let number = (hint && hint.version) || 0
    let last = null
    for (let next = await numbered(item, number + 1); next; next = await numbered(item, number + 1)) {
      last = next
      number += 1
    }
    return last || (number ? numbered(item, number) : null)
  }

  // The latest published version and the last record. A version that was read back counts, even if its status couldn't
  // be saved yet; `open` is a publish that is still running or was interrupted.
  async function latestOf (item) {
    const last = await lastRecord(item)
    let latest = last
    while (latest && latest.status !== 'published' && !(latest.status === 'publishing' && latest.verified)) {
      latest = latest.version > 1 ? await numbered(item, latest.version - 1) : null
    }
    return { last, latest, open: last && last.status === 'publishing' && !last.verified ? last : null }
  }

  // The live content with the version it is. Without the lock a publish can finish in between; then this looks again.
  async function look (item) {
    for (let i = 0; ; i += 1) {
      const found = await latestOf(item)
      const live = await liveOf(item, found.latest, found.last)
      if (i === 2 || (found.latest && found.latest.hash === live.hash)) return { ...found, live }
      const now = await lastRecord(item)
      if ((now && now.versionId) === (found.last && found.last.versionId) && (now && now.status) === (found.last && found.last.status)) return { ...found, live }
    }
  }

  // Notes that the live content was read back as published; from then on the publish is only ever finished, never
  // undone. Not while a repair is undoing it. Returns the stored record, or null when it couldn't be marked.
  async function verify (record) {
    for (let i = 0; i < 2; i += 1) {
      try {
        await updateIf(col, { _id: record._id, status: 'publishing', undoing: null }, { $set: { verified: true } }, async () => true)
        const stored = await readOne(col, { _id: record._id })
        if (stored && (stored.verified || stored.undoing || stored.status !== 'publishing')) return stored
      } catch (e) { /* tried again below */ }
    }
    return null
  }

  // Marks an attempt finished ('published' or 'failed'). Returns the stored record, or null if it couldn't be saved.
  // The previous content stays in the record while something in it wasn't put back.
  async function settle (record, status, fields) {
    const keep = (fields.leftAlone || []).length > 0
    const update = { $set: { status, updatedAt: iso(), ...fields }, ...(keep ? {} : { $unset: { previous: '', previousNone: '', previousMeta: '' } }) }
    for (let i = 0; i < 2; i += 1) {
      try {
        await updateIf(col, { _id: record._id, status: 'publishing' }, update, async () => true)
        const stored = await readOne(col, { _id: record._id })
        if (stored && stored.status !== 'publishing') return stored
      } catch (e) { /* tried again below; if it stays 'publishing', the next change settles it */ }
    }
    return null
  }

  // Claims a publish for undoing, unless it was read back. In one step, so a slow process can't mark it afterwards.
  async function startUndo (record) {
    const undoing = async () => { const doc = await readOne(col, { _id: record._id }); return Boolean(doc && doc.undoing && !doc.verified) }
    return updateIf(col, { _id: record._id, status: 'publishing', verified: null }, { $set: { undoing: true } }, undoing)
  }

  // Finishes or undoes a publish whose process stopped. Returns [{ version, outcome, record?, leftAlone, kept? }].
  async function repair (item, held) {
    const next = () => readOne(col, { ...item.where, record: 'history', status: 'publishing' })
    const out = []
    // each one gets another status here, or this throws
    for (let record = await next(); record; record = await next()) {
      const previous = previousOf(record)
      const changes = changesBetween(item, previous, contentOf(record))
      await guard(held)
      try {
        // a publish that was read back is finished, whatever happened to the live content since
        if (!await startUndo(record) || isApplied(await liveAgain(item, previous, changes), changes)) {
          const stored = await settle(record, 'published', { publishedAt: record.createdAt, publishedBy: record.editor })
          if (!stored) throw Error('the history can’t be updated')
          out.push({ version: record.version, outcome: 'finished', record: stored, leftAlone: [] })
          continue
        }
        const { leftAlone, kept } = await putBack(item, held, record, changes)
        if (!await settle(record, 'failed', { error: 'The publish was interrupted and has been undone.', leftAlone, kept })) throw Error('the history can’t be updated')
        out.push({ version: record.version, outcome: 'put_back', leftAlone, kept })
      } catch (e) {
        if (e instanceof LockLost) throw e
        throw new ContentError('publish_failed', `An earlier publish of the ${item.adapter.label} stopped halfway and couldn’t be repaired yet. Nothing else can be changed until it is. Try again in a few minutes.`, { restored: false, version: record.version, cause: e.message })
      } finally {
        if (!item.shared) questionBank.forget(item.assessment)
      }
    }
    return out
  }

  // Adds a numbered record for content that is already live. `editor` is who changed it, when it isn't who saved it last.
  async function recordLive (item, live, number, { source, note, summary, editor, before }) {
    const last = lastSaved(item, live)
    const saved = editor ? { editor, at: iso() } : last
    const at = iso()
    if (live.content !== null) checkSize(live.content)
    const doc = {
      _id: `v:${item.id}:${number}`,
      record: 'history',
      versionId: uuid(),
      ...item.where,
      version: number,
      status: 'published',
      source,
      ...(live.content === null ? { none: true, content: null } : { content: live.content }),
      ...newKeysOf(item, live.content, before),
      hash: live.hash,
      baseVersion: null,
      baseHash: null,
      editor: saved.editor,
      note,
      summary,
      createdAt: at,
      updatedAt: at,
      recordedAt: at,
      publishedAt: saved.at,
      publishedBy: saved.editor
    }
    const stored = await insertOnce(col, doc)
    if (stored.versionId !== doc.versionId) throw new ContentError('busy', `Someone else is changing the ${item.adapter.label} right now. Try again in a minute.`)
    return stored
  }

  // Whether an added assessment was never live, so nobody can have used what is saved for it. Such parts are left over from
  // a first publish that broke off, and only they may ever be removed.
  async function neverLive (id) {
    if (await readOne(client.collection(catalog.COLLECTION), { key: catalog.aboutKey(id) })) return false
    return !await readOne(col, { assessment: id, kind: 'assessment', record: 'history', status: { $in: ['published', 'publishing'] }, none: { $ne: true } })
  }

  // Brings the history up to date with the live content: version 1 on first use, and a new version when live content
  // was changed some other way. Returns { live, latest, nextNumber }.
  async function sync (item, { editor, note } = {}) {
    const found = await latestOf(item)
    const { last } = found
    let { latest } = found
    const live = await liveOf(item, latest, last)
    let nextNumber = ((last && last.version) || 0) + 1
    if (!latest || latest.hash !== live.hash) {
      const before = latest ? contentOf(latest) : null
      const parts = catalog.enabled() && catalog.partsOf(item.assessment)
      const withdrawn = Boolean(parts) && !item.adapter.unitsOf(live.content).size && item.adapter.unitsOf(before).size > 0 && await neverLive(parts.id)
      if (!withdrawn && item.kind === 'questions' && before && before.questions.length && !live.content.questions.length) {
        throw new ContentError('busy', 'No questions could be read, although there were some before. Nothing was changed. Try again in a few minutes.')
      }
      const left = last && last.status === 'failed' && (last.kept || []).length
      latest = await recordLive(item, live, nextNumber, latest
        ? {
            source: withdrawn ? 'withdrawn' : 'outside',
            note: note || (withdrawn ? 'Removed again before the assessment was ever live' : left ? 'Kept from a publish that failed, because it may have been answered' : 'Changed outside the content tools'),
            summary: item.adapter.diff(before, live.content).summary,
            editor,
            before
          }
        : { source: 'first', note: live.content === null ? 'Nothing was saved before history was turned on' : 'Content before history was turned on', summary: '', editor: '', before })
      nextNumber += 1
    }
    return { live, latest, nextNumber }
  }

  // Under a name of its own, so the collection's own indexes are still made by the code that owns them.
  async function alsoIndex (item) {
    for (const { collection, indexes } of item.adapter.alsoIndexes || []) {
      const other = client.collection(collection)
      await ensureIndexes({ name: `${collection} for ${item.kind}`, createIndex: (spec, options) => other.createIndex(spec, options) }, indexes)
    }
  }

  // A part of an added assessment that someone threw away, while this request still knew it: what is saved for it now could
  // never be found again.
  async function stillExists ({ assessment, kind }) {
    const parts = !asStored && !CATALOG_KINDS.includes(kind) && catalog.enabled() && catalog.partsOf(assessment)
    if (!parts || await readOne(client.collection(catalog.COLLECTION), { key: catalog.aboutKey(parts.id) }) || await readOne(col, { _id: `draft:${parts.id}:assessment` })) return
    throw new ContentError('invalid', 'This assessment doesn’t exist any more, because someone threw it away. Nothing was saved.', { reason: 'withdrawn' })
  }

  // Runs one change with the lock held, after repairing, tidying and updating the history.
  async function change (assessment, kind, fn) {
    const item = itemOf(assessment, kind)
    await ensureIndexes(col, INDEXES)
    await ensureIndexes(client.collection(item.adapter.collection), item.adapter.indexes)
    await alsoIndex(item)
    const held = await lock(item, true)
    try {
      await stillExists(item)
      const repaired = await repair(item, held)
      const state = await sync(item)
      let draft = await readOne(col, { _id: `draft:${item.id}` })
      if (draft && await wasPublished(item, draft)) {
        await removeDraft(draft)
        draft = null
      }
      return await fn({ item, held, repaired, draft, ...state })
    } catch (e) {
      if (e instanceof LockLost) throw new ContentError('busy', `Someone else started changing the ${item.adapter.label}. Try again in a minute.`)
      throw e
    } finally {
      await unlock(held)
    }
  }

  // True when a publish of exactly this draft went through but the draft wasn't removed.
  async function wasPublished (item, draft) {
    const from = { ...item.where, record: 'history', 'fromDraft.versionId': draft.versionId, 'fromDraft.revision': draft.revision }
    return Boolean(await readOne(col, { ...from, status: 'published' }) || await readOne(col, { ...from, status: 'publishing', verified: true }))
  }

  async function removeDraft (draft) {
    try {
      await col.deleteOne({ _id: draft._id, versionId: draft.versionId, revision: draft.revision })
    } catch (e) { if (!isNotFound(e)) throw e }
  }

  /* ---- keys ---- */

  // Every record of the history. The keys in one never change, so only records the list doesn't show yet are read: the
  // versions by their number, and discarded drafts, which have none, until there are no more.
  async function pastKeys ({ item, nextNumber }) {
    const records = await readOr([], () => col.find({ ...item.where, record: 'history' }).project({ content: 0, previous: 0, previousMeta: 0 }).toArray())
    const shown = new Set(records.map((r) => r.version))
    for (let n = nextNumber - 1; n > 0; n -= 1) {
      const record = shown.has(n) ? null : await numbered(item, n)
      if (record) records.push(record)
    }
    const drafts = records.filter((r) => r.status === 'discarded').map((r) => r.versionId)
    const missed = () => readOne(col, { ...item.where, record: 'history', status: 'discarded', versionId: { $nin: drafts } })
    for (let more = await missed(); more; more = await missed()) {
      records.push(more)
      drafts.push(more.versionId)
    }
    return records
  }
  const usedIn = (records) => new Set(records.flatMap((r) => r.newKeys || []))

  /**
   * Makes sure no question or option gets a key that anything in the history had, failed publishes and discarded
   * drafts included: answers may be stored under it. Such a key is replaced, with a warning, or refused with
   * `keepKeys`. The same question again (a second try of a failed save, or the same draft) keeps its key.
   * With keepKeys SAME_ENVIRONMENTS (content copied from Stage, where the key is the question's own already), a question
   * that was only ever in a draft that was thrown away here is also the same when its wording changed since: nobody could
   * answer it. In the draft that comes from it, this stays so for what was copied (fromStage) and is still in it, and for
   * nothing that people add to it themselves.
   */
  async function reserve (ctx, content, { draft, keepKeys } = {}) {
    const { item, live } = ctx
    const fresh = item.adapter.newKeys && content ? item.adapter.newKeys(content, live.content) : []
    if (!fresh.length) return { content, warnings: [] }
    const records = await pastKeys(ctx)
    const inDraft = new Set(draft && draft.fromStage && draft.content ? item.adapter.newKeys(contentOf(draft), null) : [])
    const copied = new Set(keepKeys === SAME_ENVIRONMENTS ? fresh : ((draft && draft.fromStage) || []).filter((k) => inDraft.has(k)))
    const clash = new Set()
    const loaded = new Map()
    for (const r of records) {
      if (draft && (r.versionId === draft.versionId || (r.fromDraft && r.fromDraft.versionId === draft.versionId))) continue
      const had = new Set(r.newKeys || [])
      for (const key of fresh.filter((k) => had.has(k) && !clash.has(k))) {
        if (!loaded.has(r._id)) loaded.set(r._id, await readOne(col, { _id: r._id }))
        const old = loaded.get(r._id)
        const same = copied.has(key) && r.status === 'discarded' ? item.adapter.sameThing : item.adapter.sameKey
        if (!old || !same(key, contentOf(old), content)) clash.add(key)
      }
    }
    if (!clash.size) return { content, warnings: [] }
    if (keepKeys) {
      const errors = Object.fromEntries([...clash].map((k) => k.split('/')).map(([q, o]) => [`questions.${q}.${o === undefined ? 'questionId' : 'options'}`, o === undefined ? 'this key is already used' : `the option key ${o} is already used`]))
      throw new ContentError('invalid', 'A key was used before for something else. Choose another one.', { errors })
    }
    const next = item.adapter.rekey(content, clash, [...usedIn(records), ...item.adapter.newKeys(live.content, null)])
    return { content: checked(item, next.content, { ref: live.content, live }), warnings: next.warnings }
  }

  // A draft's content on top of live content it didn't start from.
  async function carry (ctx, content, base) {
    const { item, live } = ctx
    if (!item.adapter.carryOver || !content) return { content, warnings: [] }
    return item.adapter.carryOver(content, live.content, base, usedIn(await pastKeys(ctx)))
  }

  /* ---- conflicts ---- */

  function liveConflict (item, { live, latest }, baseVersion, baseContent, message) {
    const saved = lastSaved(item, live)
    return new ContentError('conflict', message, {
      reason: 'live_changed',
      baseVersion,
      liveVersion: latest.version,
      liveHash: live.hash,
      liveEditor: saved.editor,
      liveUpdatedAt: saved.at,
      diff: baseContent === undefined ? null : item.adapter.diff(baseContent, live.content)
    })
  }

  // The hash of the shared content that is used while nothing of its own is live; null when there is none.
  async function sharedHashOf (item, live) {
    const used = live.content === null ? await item.adapter.fallback(client, item.assessment) : null
    return used && used.from === 'shared' ? hashOf(used.content) : null
  }

  const sharedConflict = (item, hash) => new ContentError('conflict', `The shared ${item.kind} changed after this draft was made from it. Look at what changed, then decide whether to go on.`, { reason: 'shared_changed', sharedHash: hash })

  // The published content a draft started from; undefined if it can't be found.
  async function baseOf (item, draft) {
    const record = await readOne(col, { _id: `v:${item.id}:${draft.baseVersion}` })
    return record ? contentOf(record) : undefined
  }

  // The hash decides. Content changed outside the store has no version until the next change records it, so what the
  // caller saw then has version null.
  const sawLive = (seen, { live, latest }) => Boolean(seen) && seen.hash === live.hash &&
    (seen.version === null || seen.version === undefined || seen.version === latest.version)

  // A revision only means something within one draft: a new draft starts at 1 again.
  function checkRevision (item, draft, { versionId, revision }, submitted) {
    const other = draft.versionId !== versionId
    if (!other && draft.revision === revision) return
    throw new ContentError('conflict', other
      ? `The draft you were looking at was published or discarded, and ${person(draft.editor)} is working on a new one. Look at it first, then make your changes there.`
      : `${capital(person(draft.editor))} saved a newer version of this draft. Look at their changes, then make yours again on top of them.`, {
      reason: other ? 'draft_replaced' : 'draft_changed',
      yourRevision: revision,
      currentVersionId: draft.versionId,
      currentRevision: draft.revision,
      editor: draft.editor,
      updatedAt: draft.updatedAt,
      ...(submitted === undefined ? {} : { diff: safeDiff(item, contentOf(draft), submitted) })
    })
  }

  // The submitted content hasn't been checked when it is compared for a conflict.
  function safeDiff (item, before, after) {
    try { return item.adapter.diff(before, after) } catch (e) { return null }
  }

  function needDraft (item, draft) {
    if (!draft) throw new ContentError('not_found', `There is no draft of the ${item.adapter.label}. It may have been published or discarded.`)
  }

  /* ---- publishing ---- */

  // Makes `content` live as the next version. The caller has checked it and holds the lock.
  async function makeLive (ctx, content, { source, editor, note, warnings = [], fromDraft, restoredFrom, moved }) {
    const { item, held, latest, nextNumber } = ctx
    const changes = changesBetween(item, ctx.live.content, content)
    if (item.kind === 'questions' && changes.some((c) => !c.next)) throw Error('a publish must keep every saved question')
    // the writes need these documents exactly as they are now, their times included
    const { units } = await liveAgain(item, ctx.live.content, changes)
    if (changes.some((c) => !same(valueAt({ units }, c.key), c.prev))) {
      throw new ContentError('busy', `Someone else changed the ${item.adapter.label} at the same moment. Nothing was published. Try again.`)
    }
    const live = { ...ctx.live, units: new Map([...ctx.live.units, ...units]) }
    const at = iso()
    const diff = item.adapter.diff(live.content, content)
    const record = {
      _id: `v:${item.id}:${nextNumber}`,
      record: 'history',
      versionId: uuid(),
      ...item.where,
      version: nextNumber,
      status: 'publishing',
      source,
      ...(content === null ? { none: true, content: null } : { content }),
      ...newKeysOf(item, content, live.content),
      hash: hashOf(content),
      baseVersion: latest.version,
      baseHash: live.hash,
      editor,
      note,
      summary: diff.summary,
      ...(fromDraft ? { fromDraft } : {}),
      ...(restoredFrom ? { restoredFrom } : {}),
      ...(moved && moved.length ? { moved } : {}),
      fence: held.fence,
      ...(live.content === null ? { previousNone: true, previous: null } : { previous: live.content }),
      previousMeta: changes.filter((c) => c.prev).map((c) => clone({ key: c.key, ...live.units.get(c.key).meta })),
      createdAt: at,
      updatedAt: at,
      recordedAt: at,
      publishedAt: null,
      publishedBy: ''
    }
    const failed = (message, details) => new ContentError('publish_failed', message, { version: nextNumber, ...details })
    let stored
    try {
      stored = await insertOnce(col, record)
    } catch (e) {
      throw failed(`The ${item.adapter.label} couldn’t be published. Nothing was changed. Try again in a few minutes.`, { restored: true, cause: e.message })
    }
    if (stored.versionId !== record.versionId) throw new ContentError('busy', `Someone else is changing the ${item.adapter.label} right now. Try again in a minute.`)

    const more = []
    try {
      const meta = (c) => ({ updatedAt: at, updatedBy: editor, ...(c.prev ? {} : { createdAt: at }) })
      await inBatches(held, changes, (c) => writeUnit(item, c.key, live, c.next, meta(c)))
      if (!isApplied(await liveAgain(item, live.content, changes), changes)) throw Error('the saved content differs from what was published')
      if (item.adapter.inUse && !item.adapter.inUse(await liveOf(item, record), content)) {
        more.push({ code: 'not-in-use', message: `The ${item.adapter.label} was saved, but someone changed which one is used at the same time. Check the live content.` })
      }
    } catch (e) {
      await undo(item, held, record, changes, e, failed)
    } finally {
      if (!item.shared) questionBank.forget(item.assessment)
    }

    const seen = await verify(record)
    if (!seen) {
      throw failed(`The new ${item.adapter.label} is live, but that couldn’t be saved in the history. The next change completes the history. If someone else changes the live content before that, this publish may be undone, so check it.`, { restored: false, applied: true })
    }
    if (seen.status !== 'published' && !seen.verified) {
      throw failed('Another change took over while this was being published, and this one was undone. Check the live content, then try again.', { restored: seen.status === 'failed' ? true : null })
    }
    const done = seen.status === 'published' ? seen : await settle(record, 'published', { publishedAt: at, publishedBy: editor })
    if (!done) more.push({ code: 'history-pending', message: 'The new content is live. Its history entry is still marked as being published and will be completed with the next change.' })
    return {
      version: summaryOf(done || { ...record, status: 'publishing' }, item.shared),
      diff,
      warnings: [...warnings, ...(item.adapter.warnings ? item.adapter.warnings(item.assessment, live.content, content) : []), ...more]
    }
  }

  // After a failed publish: puts the previous content back and always throws.
  async function undo (item, held, record, changes, cause, failed) {
    const label = item.adapter.label
    try {
      if (cause instanceof LockLost) throw cause
      const { leftAlone, kept } = await putBack(item, held, record, changes)
      await settle(record, 'failed', { error: cause.message, leftAlone, kept })
      const also = kept.length ? ' What was added and may have been answered already is kept: such questions are retired, such options stay.' : ''
      if (leftAlone.length) {
        throw failed(`The ${label} couldn’t be published, because someone changed the live content at the same time. Your changes were taken out again and theirs were kept.${also}`, { restored: true, leftAlone, kept, cause: cause.message })
      }
      throw failed(`The ${label} couldn’t be published. The live content is back as it was before. Try again in a few minutes.${also}`, { restored: true, leftAlone, kept, cause: cause.message })
    } catch (e) {
      if (e instanceof ContentError) throw e
      if (e instanceof LockLost) {
        // the new holder repairs what this process left behind, so it must not write any more
        throw failed(`Publishing the ${label} took too long and another change took over. It finishes or undoes this publish. Check the live content before trying again.`, { restored: null, cause: cause.message })
      }
      // the record stays 'publishing', with the previous content in it, so that the next change or recover() tries again
      throw failed(`The ${label} couldn’t be published, and the live content couldn’t be put back. It may be a mix of old and new until it is repaired. The next change or a recovery tries again.`, { restored: false, cause: cause.message, restoreCause: e.message })
    }
  }

  const nothingNew = (message) => new ContentError('invalid', message, { errors: { content: 'no changes' }, reason: 'no_changes' })

  /* ---- the public functions ---- */

  /**
   * What an item looks like now. Reads only.
   * { assessment (null when shared), kind, shared,
   *   live: { version, hash, none, content, editor, updatedAt, changedOutside, fallback: { from: 'shared'|'built-in', content } | null },
   *   draft: { ...record, content, revision, conflict, sharedChanged? } | null,
   *   publishing: { version, startedAt, editor } | null }
   * live.version is null until the content is in the history (before first use, or after a change made elsewhere).
   * draft.sharedChanged: true when the draft was made from the shared content, which is still used and changed since.
   */
  async function getState (assessment, kind) {
    const item = itemOf(assessment, kind)
    const { live, latest, open } = await look(item)
    const stored = await readOne(col, { _id: `draft:${item.id}` })
    const draft = stored && !await wasPublished(item, stored) ? stored : null
    const saved = lastSaved(item, live)
    const known = Boolean(latest && latest.hash === live.hash)
    const fallback = live.content === null ? await item.adapter.fallback(client, item.assessment) : null
    const outdated = Boolean(draft && draft.baseSharedHash && fallback && fallback.from === 'shared' && hashOf(fallback.content) !== draft.baseSharedHash)
    return {
      assessment: item.shared ? null : item.assessment,
      kind,
      shared: item.shared,
      live: {
        version: known ? latest.version : null,
        hash: live.hash,
        none: live.content === null,
        content: live.content,
        editor: saved.editor,
        updatedAt: saved.at,
        changedOutside: Boolean(latest && !known && !open),
        fallback
      },
      draft: draft ? { ...withContent(draft, item.shared), conflict: draft.baseHash !== live.hash, ...(outdated ? { sharedChanged: true } : {}) } : null,
      publishing: open ? { version: open.version, startedAt: open.createdAt, editor: open.editor } : null
    }
  }

  /**
   * Starts the shared draft from the live content (or from what is used instead while nothing is saved), or from
   * `content`. `moved` is what people asked to move, as [{ question, title } | { section, title }]: the content only shows
   * that some changed places. It is kept with the draft and with the version it becomes. When there is a draft already, returns it with created: false; with `content`, that is a conflict.
   * `keepKeys` refuses a key that was used before instead of replacing it (see reserve). Returns { draft, created, warnings }.
   */
  async function startDraft (assessment, kind, { editor, note, content, moved, keepKeys } = {}) {
    const text = noteOf(note)
    return change(assessment, kind, async (ctx) => {
      const { item, live, latest, draft } = ctx
      const exists = (d) => {
        if (content !== undefined) {
          throw new ContentError('conflict', `There is already a draft of the ${item.adapter.label}, last saved by ${person(d.editor)}. Continue with it, or publish or discard it first.`, {
            reason: 'draft_exists', currentVersionId: d.versionId, currentRevision: d.revision, editor: d.editor, updatedAt: d.updatedAt, diff: safeDiff(item, contentOf(d), content)
          })
        }
        return { draft: withContent(d, item.shared), created: false, warnings: [] }
      }
      if (draft) return exists(draft)
      let start = live.content
      let warnings = []
      if (content !== undefined) {
        ;({ content: start, warnings } = await reserve(ctx, checked(item, content, { ref: live.content, live }), { keepKeys }))
      } else if (start === null) {
        const fallback = await item.adapter.fallback(client, item.assessment)
        start = fallback ? fallback.content : null
      }
      const sharedHash = await sharedHashOf(item, live)
      const at = iso()
      const doc = {
        _id: `draft:${item.id}`,
        record: 'draft',
        versionId: uuid(),
        ...item.where,
        status: 'draft',
        revision: 1,
        ...(start === null ? { none: true, content: null } : { none: false, content: start }),
        hash: hashOf(start),
        baseVersion: latest.version,
        baseHash: live.hash,
        ...(sharedHash ? { baseSharedHash: sharedHash } : {}),
        editor: editorOf(editor),
        note: text,
        ...(moved && moved.length ? { moved } : {}),
        ...(keepKeys === SAME_ENVIRONMENTS && item.adapter.newKeys && start ? { fromStage: item.adapter.newKeys(start, live.content) } : {}), // for reserve, on every later save
        createdAt: at,
        updatedAt: at
      }
      const stored = await insertOnce(col, doc)
      return stored.versionId === doc.versionId ? { draft: withContent(stored, item.shared), created: true, warnings } : exists(stored)
    })
  }

  /**
   * Saves the draft's whole content. `versionId` and `revision` are those of the draft the changes were made
   * on; if someone saved since, or it is another draft by now, this is a conflict and their draft stays.
   * `rebase: { version, hash }` moves the draft on top of the live content the caller has seen (from the conflict's
   * liveVersion and liveHash), and of the shared content it was made from; with `rebase.sharedHash`, only if that is
   * still the shared content. Returns { draft, warnings }. Continue from the returned draft: a new question or
   * option whose key was used before has got another one ('new-key' warning).
   */
  async function saveDraft (assessment, kind, content, { versionId, revision, editor, note, rebase, moved } = {}) {
    needRevision(versionId, revision)
    const text = note === undefined ? undefined : noteOf(note)
    return change(assessment, kind, async (ctx) => {
      const { item, live, latest, draft } = ctx
      needDraft(item, draft)
      checkRevision(item, draft, { versionId, revision }, content)
      const base = await baseOf(item, draft)
      let ref = base === undefined ? live.content : base
      let next = content
      let warnings = []
      const fields = {}
      if (rebase) {
        if (!sawLive(rebase, ctx)) throw liveConflict(item, ctx, draft.baseVersion, base, `The live ${item.adapter.label} changed again since you looked. Look at the changes, then confirm once more.`)
        const sharedHash = await sharedHashOf(item, live)
        if (rebase.sharedHash !== undefined && rebase.sharedHash !== sharedHash) throw sharedConflict(item, sharedHash)
        ref = live.content
        ;({ content: next, warnings } = await carry(ctx, content, base))
        Object.assign(fields, { baseVersion: latest.version, baseHash: live.hash, ...(sharedHash || draft.baseSharedHash ? { baseSharedHash: sharedHash } : {}) })
      }
      const kept = await reserve(ctx, checked(item, next, { ref, live }), { draft })
      const clean = kept.content
      warnings = [...warnings, ...kept.warnings]
      if (item.adapter.warnings) warnings = [...warnings, ...item.adapter.warnings(item.assessment, ref, clean)]
      const saved = {
        ...fields,
        content: clean,
        none: clean === null,
        hash: hashOf(clean),
        revision: revision + 1,
        editor: editorOf(editor),
        updatedAt: iso(),
        saveId: uuid(),
        ...(text === undefined ? {} : { note: text }),
        ...(moved === undefined ? {} : { moved })
      }
      const read = () => readOne(col, { _id: draft._id })
      const ok = await updateIf(col, { _id: draft._id, versionId: draft.versionId, revision }, { $set: saved }, async () => {
        const doc = await read()
        return Boolean(doc && doc.saveId === saved.saveId)
      })
      const stored = await read()
      if (!ok) {
        needDraft(item, stored)
        checkRevision(item, stored, { versionId, revision }, content)
        throw Error('the draft could not be saved')
      }
      return { draft: withContent(stored, item.shared), warnings }
    })
  }

  // A draft that can't be described can still be discarded.
  async function summaryOfDraft (item, live, draft) {
    try {
      const used = live.content === null ? await item.adapter.fallback(client, item.assessment) : null
      return item.adapter.diff(used ? used.content : live.content, contentOf(draft)).summary
    } catch (e) {
      return ''
    }
  }

  /**
   * Removes the draft with this `versionId` and `revision`, and keeps a copy of it in the history. Live content isn't
   * touched. Returns { discarded }.
   */
  async function discardDraft (assessment, kind, { versionId, revision, editor } = {}) {
    needRevision(versionId, revision)
    return change(assessment, kind, async (ctx) => {
      needDraft(ctx.item, ctx.draft)
      checkRevision(ctx.item, ctx.draft, { versionId, revision })
      return throwAway(ctx, editor)
    })
  }

  async function throwAway ({ item, live, draft }, editor) {
    const at = iso()
    const { saveId, withdrawing, ...kept } = draft
    // what was in it, for the history: discarded drafts can't be told apart without
    const summary = await summaryOfDraft(item, live, draft)
    const stored = await insertOnce(col, {
      ...kept, _id: `d:${draft.versionId}:${draft.revision}`, record: 'history', ...newKeysOf(item, contentOf(draft), live.content), status: 'discarded', source: 'draft', discardedBy: editorOf(editor), summary, recordedAt: at, updatedAt: at
    })
    await removeDraft(draft)
    return { discarded: summaryOf(stored, item.shared) }
  }

  // The kinds and keys of an added assessment's parts, in the order in which their locks are taken when they are held together.
  // Publishing them one by one holds one lock at a time, so nobody waits for each other in a circle.
  const partsFor = (id) => ORDER.filter((kind) => kind !== 'assessment').map((kind) => ({ kind, key: keyFor(kind, id) }))

  // Refuses while the last publish of this assessment may still arrive: a write that got no answer can be saved later.
  async function noRecentPublish ({ item, nextNumber }) {
    const last = await numbered(item, nextNumber - 1)
    const left = last && last.status === 'failed' ? new Date(last.createdAt).getTime() + LATE_MS - ms() : 0
    if (left <= 0) return
    const minutes = Math.ceil(left / 60000)
    throw new ContentError('conflict', `Someone tried to publish this assessment a moment ago, and it isn’t certain yet that this failed: it can still go live. So it can’t be thrown away yet, and nothing was thrown away. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`, { reason: 'publish_unclear', retryAt: new Date(ms() + left).toISOString() })
  }

  /**
   * Discards the draft of an added assessment that was never live, together with the parts that a publish which broke off
   * already saved. Its draft goes last, so when this breaks off, calling it again finishes it. The locks of the
   * assessment and of all its parts are held from before the first removal to the end and proven before every batch, so
   * nothing can be published or saved for it meanwhile. The history keeps a copy of everything. Refused when the
   * assessment was ever live, may still go live from a recent publish, or another part has a draft.
   * Returns { discarded, removed: the kinds of the parts that were removed }.
   */
  async function withdrawUnpublished (id, { versionId, revision, editor } = {}) {
    needRevision(versionId, revision)
    const parts = partsFor(id)
    const holding = (i, held, fn) => (i === parts.length
      ? fn(held)
      : change(parts[i].key, parts[i].kind, (ctx) => holding(i + 1, [...held, ctx], fn)))
    return change(id, 'assessment', async (whole) => {
      needDraft(whole.item, whole.draft)
      checkRevision(whole.item, whole.draft, { versionId, revision })
      const wasLive = () => new ContentError('conflict', 'The assessment is live, so it can’t be thrown away.', { reason: 'was_live' })
      if (!await neverLive(id)) throw wasLive()
      await noRecentPublish(whole)
      return holding(0, [], async (all) => {
        for (const { item, draft } of all) {
          if (draft) throw new ContentError('conflict', `The ${item.adapter.label} ${item.kind === 'questions' ? 'have' : 'has'} a draft that isn’t published. Nothing was thrown away now. Look at that draft first. To throw everything away, discard it, then this one.`, { reason: 'draft_exists' })
        }
        const stillUnpublished = async () => {
          for (const { held } of [whole, ...all]) await guard(held)
          if (!await neverLive(id)) throw wasLive()
        }
        const saved = all.map((ctx) => ({ ...ctx, units: changesBetween(ctx.item, ctx.live.content, null) })).filter((ctx) => ctx.units.length)
        if (saved.length) {
          // a removal can arrive late, after a later publish: that publish sees this and makes sure it finds nothing (outpace)
          const withdrawing = uuid()
          const marked = await updateIf(col, { _id: whole.draft._id, versionId, revision }, { $set: { withdrawing } }, async () => {
            const doc = await readOne(col, { _id: whole.draft._id })
            return Boolean(doc && doc.withdrawing === withdrawing)
          })
          if (!marked) throw Error('the draft can’t be marked')
        }
        for (const { item, held, live, units } of saved) {
          try {
            for (let i = 0; i < units.length; i += BATCH) {
              await stillUnpublished()
              await inBatches(held, units.slice(i, i + BATCH), (c) => writeUnit(item, c.key, live, null, {}))
            }
          } finally {
            questionBank.forget(item.assessment)
          }
          await sync(item, { editor: editorOf(editor) })
        }
        await stillUnpublished()
        return { ...await throwAway(whole, editor), removed: saved.map(({ item }) => item.kind) }
      })
    })
  }

  /**
   * Before an assessment goes live that someone began to throw away: gives every document of its parts a new time. A removal
   * that is still on its way requires the old one, so it no longer matches. Refused when one was already removed.
   */
  async function outpace (whole, id) {
    const started = iso()
    const { guideOutput } = contentOf(whole.draft)
    for (const { kind, key } of partsFor(id)) {
      await change(key, kind, async ({ item, held, live, latest }) => {
        const removed = ['outside', 'withdrawn'].includes(latest.source) && latest.recordedAt >= started
        const missing = !isThere(kind, live.content) && !(kind === 'template' && guideOutput === 'plain')
        if (removed || missing) throw new ContentError('conflict', `The ${item.adapter.label} changed at the same moment, so the assessment isn’t live. Look at it again before publishing.`, { reason: 'parts_changed' })
        const units = changesBetween(item, live.content, null)
        const stamps = new Map(units.map((c) => [c.key, freshStamp(live.units.get(c.key).meta.updatedAt)]))
        try {
          for (let i = 0; i < units.length; i += BATCH) {
            await guard(whole.held)
            await inBatches(held, units.slice(i, i + BATCH), (c) => writeUnit(item, c.key, live, c.prev, { ...live.units.get(c.key).meta, updatedAt: stamps.get(c.key) }))
          }
          const now = await liveAgain(item, live.content, units)
          if (!units.every((c) => same(valueAt(now, c.key), c.prev) && now.units.get(c.key).meta.updatedAt === stamps.get(c.key))) throw Error('a part changed at the same moment')
        } catch (e) {
          if (e instanceof LockLost) throw e
          throw new ContentError('publish_failed', 'The assessment couldn’t be published. It isn’t live. Try again in a few minutes.', { restored: true, cause: e.message })
        }
      })
    }
  }

  /**
   * What the draft would change. Reads only. { draft, diff, comparedWith, conflict, warnings, base, liveChanges }:
   * comparedWith is 'live', or 'shared' / 'built-in' when nothing of its own is live; liveChanges is the diff of the
   * live content since the draft began, when that is a conflict.
   */
  async function diffDraft (assessment, kind) {
    const item = itemOf(assessment, kind)
    const { draft, live } = await getState(assessment, kind)
    needDraft(item, draft)
    const from = live.fallback ? live.fallback.content : live.content
    const base = draft.conflict ? await baseOf(item, draft) : undefined
    const { content, ...summary } = draft
    return {
      draft: summary,
      diff: item.adapter.diff(from, content),
      comparedWith: live.fallback ? live.fallback.from : 'live',
      conflict: draft.conflict,
      live: { version: live.version, hash: live.hash, editor: live.editor, updatedAt: live.updatedAt },
      warnings: item.adapter.warnings ? item.adapter.warnings(item.assessment, from, content) : [],
      base,
      liveChanges: base === undefined ? null : item.adapter.diff(base, live.content)
    }
  }

  /**
   * Makes the draft with this `versionId` and `revision` live. Refused when the live content changed since the draft
   * began, unless `overwrite: { version, hash }` names the live content the caller has seen; for questions, what the
   * draft doesn't know about is kept as it is. `seenShared`, the hash of the shared content the caller has seen, refuses
   * when nothing of its own is live and the shared content is no longer that. Returns { version, diff, warnings, recovered? }.
   */
  async function publish (assessment, kind, { versionId, revision, editor, note, overwrite, seenShared } = {}) {
    needRevision(versionId, revision)
    const text = noteOf(note)
    return change(assessment, kind, async (ctx) => {
      const { item, live, draft, repaired } = ctx
      if (!draft) {
        // this publish was interrupted before, and has just been finished
        const done = repaired.map((r) => r.record).find((r) => r && r.fromDraft && r.fromDraft.versionId === versionId && r.fromDraft.revision === revision)
        if (done) return { version: summaryOf(done, item.shared), diff: null, warnings: [], recovered: true }
      }
      needDraft(item, draft)
      checkRevision(item, draft, { versionId, revision })
      let content = contentOf(draft)
      let warnings = []
      if (draft.baseHash !== live.hash) {
        const base = await baseOf(item, draft)
        if (!overwrite) throw liveConflict(item, ctx, draft.baseVersion, base, `The live ${item.adapter.label} changed after this draft was started. Look at what changed, then decide whether to publish over it.`)
        if (!sawLive(overwrite, ctx)) throw liveConflict(item, ctx, draft.baseVersion, base, `The live ${item.adapter.label} changed again since you looked. Look at the changes, then confirm once more.`)
        ;({ content, warnings } = await carry(ctx, content, base))
      }
      if (seenShared) {
        const sharedHash = await sharedHashOf(item, live)
        if (sharedHash && sharedHash !== seenShared) throw sharedConflict(item, sharedHash)
      }
      const kept = await reserve(ctx, checked(item, content, { ref: live.content, live }), { draft })
      content = kept.content
      warnings = [...warnings, ...kept.warnings]
      if (hashOf(content) === live.hash) throw nothingNew('The draft is the same as the live content, so there is nothing to publish.')
      if (draft.withdrawing) await outpace(ctx, item.assessment)
      const result = await makeLive(ctx, content, {
        source: 'publish', editor: editorOf(editor), note: text || draft.note, warnings, fromDraft: { versionId: draft.versionId, revision }, moved: draft.moved
      })
      // if this fails, the next change removes it
      try { await removeDraft(draft) } catch (e) { /* see wasPublished */ }
      return result
    })
  }

  /**
   * Publishes an earlier version (number or versionId) again, as a new version. Questions added since are retired and
   * options added since are kept. A version recorded when nothing was saved removes the content again. An
   * open draft stays, and is then in conflict. `seen: { version, hash }` refuses when live content is no longer that.
   * Returns { version, diff, warnings }.
   */
  async function restore (assessment, kind, version, { editor, note, seen } = {}) {
    const text = noteOf(note)
    return change(assessment, kind, async (ctx) => {
      const { item, live } = ctx
      const old = await findVersion(item, version)
      if (old.status !== 'published') throw new ContentError('invalid', 'Only a version that was published can be restored.', { errors: { version: 'not published' }, status: old.status })
      if (seen && !sawLive(seen, ctx)) throw liveConflict(item, ctx, seen.version, undefined, `The live ${item.adapter.label} changed since you looked. Check it, then restore again.`)
      let content = clone(contentOf(old))
      let warnings = []
      if (item.adapter.forRestore) ({ content, warnings } = item.adapter.forRestore(content, live.content))
      content = checked(item, content, { ref: live.content, live, restoring: true })
      if (hashOf(content) === live.hash) throw nothingNew(`The live content is already the same as version ${old.version}.`)
      return makeLive(ctx, content, { source: 'restore', editor: editorOf(editor), note: text || `Restored version ${old.version}`, warnings, restoredFrom: old.version })
    })
  }

  /**
   * Saves content straight to live and records it in the history, for editing without a draft. `content` is the whole
   * content, null to remove it (skill, template, prompt), or a function that gets a copy of the live content and returns
   * { content, errors, warnings } (such as addQuestion in lib/versions-questions.js), so nobody else's change is lost.
   * A new question whose key was used before gets another one, with a warning; `keepKeys` refuses it instead.
   * An open draft stays, and is then in conflict. Returns { changed, version, diff, warnings }.
   */
  async function saveLive (assessment, kind, content, { editor, note, seen, keepKeys } = {}) {
    const text = noteOf(note)
    return change(assessment, kind, async (ctx) => {
      const { item, live, latest } = ctx
      if (seen && !sawLive(seen, ctx)) throw liveConflict(item, ctx, seen.version, undefined, `The live ${item.adapter.label} changed since you looked. Load it again and redo your change.`)
      let next = content
      let warnings = []
      if (typeof content === 'function') {
        const made = await content(clone(live.content))
        const errors = (made && made.errors) || {}
        if (Object.keys(errors).length) {
          throw new ContentError('invalid', `The ${item.adapter.label} can’t be saved. ${Object.entries(errors).slice(0, 3).map(([f, m]) => `${f}: ${m}`).join('; ')}.`, { errors })
        }
        next = made && made.content
        // warnings about scoring are added again by makeLive
        warnings = ((made && made.warnings) || []).filter((w) => !item.adapter.warnings || ['not-copied', 'settings-not-copied', 'condition-not-copied', 'no-change'].includes(w.code))
      }
      const kept = await reserve(ctx, checked(item, next, { ref: live.content, live }), { keepKeys })
      const clean = kept.content
      warnings = [...warnings, ...kept.warnings]
      if (hashOf(clean) === live.hash) return { changed: false, version: summaryOf(latest, item.shared), diff: item.adapter.diff(live.content, live.content), warnings }
      return { changed: true, ...await makeLive(ctx, clean, { source: 'save', editor: editorOf(editor), note: text, warnings }) }
    })
  }

  /**
   * Runs `write`, a change to other documents that can also change what is live here (such as deleting the prompt
   * in use, which puts another in its place). It runs with the item's lock held; if live content is different
   * afterwards, that is recorded as a change made outside, by `editor`. Returns what `write` returns.
   */
  async function aside (assessment, kind, write, { editor, note } = {}) {
    const text = noteOf(note)
    return change(assessment, kind, async ({ item, held }) => {
      await guard(held)
      const result = await write()
      // the write is done; if this fails, the next change records it
      try { await sync(item, { editor: editorOf(editor), note: text }) } catch (e) { console.error('content history could not be updated:', e.message) }
      return result
    })
  }

  /**
   * The item's versions, discarded drafts and failed publishes, newest first, without their content. Reads only.
   * For people to look at: a change made a moment ago may not be in it yet. Nothing in this store relies on it.
   * Returns { assessment, kind, shared, items, nextOffset (null at the end) }.
   */
  async function history (assessment, kind, { limit = 20, offset = 0 } = {}) {
    const item = itemOf(assessment, kind)
    const size = Math.min(MAX_PAGE, Math.max(1, Math.trunc(Number(limit)) || 20))
    const from = Math.max(0, Math.trunc(Number(offset)) || 0)
    const list = await readOr([], () => col.find({ ...item.where, record: 'history' })
      .sort({ recordedAt: -1, version: -1, versionId: 1 })
      .project({ content: 0, previous: 0, previousMeta: 0 })
      .skip(from).limit(size + 1).toArray())
    return {
      assessment: item.shared ? null : item.assessment,
      kind,
      shared: item.shared,
      items: list.slice(0, size).map((r) => summaryOf(r, item.shared)),
      nextOffset: list.length > size ? from + size : null
    }
  }

  async function findVersion (item, version) {
    const byNumber = /^[1-9]\d{0,9}$/.test(String(version))
    const record = byNumber
      ? await readOne(col, { _id: `v:${item.id}:${version}` })
      : typeof version === 'string' && version ? await readOne(col, { ...item.where, record: 'history', versionId: version }) : null
    if (!record) throw new ContentError('not_found', `There is no version ${String(version).slice(0, 40)} of the ${item.adapter.label}.`)
    return record
  }

  /** One version with its content, by number or versionId. Reads only. */
  async function getVersion (assessment, kind, version) {
    const item = itemOf(assessment, kind)
    return withContent(await findVersion(item, version), item.shared)
  }

  /**
   * One version explained. Reads only. { version (with content), changes, diff, warnings, live: { version, hash } }:
   * changes is what it changed from the version before it (null for the first); diff is what restoring it would
   * change in the live content now, with the same warnings restore gives. `withBefore` adds the content it was made from.
   */
  async function explain (assessment, kind, version, { withBefore } = {}) {
    const item = itemOf(assessment, kind)
    const record = await findVersion(item, version)
    const content = contentOf(record)
    let before = null
    for (let n = (record.version || (record.baseVersion || 0) + 1) - 1; n > 0 && !before; n -= 1) {
      const doc = await readOne(col, { _id: `v:${item.id}:${n}` })
      if (doc && doc.status === 'published') before = doc
    }
    const { live, latest } = await look(item)
    let next = clone(content)
    let warnings = []
    if (record.status === 'published' && item.adapter.forRestore) ({ content: next, warnings } = item.adapter.forRestore(next, live.content))
    return {
      version: withContent(record, item.shared),
      changes: before ? item.adapter.diff(contentOf(before), content) : null,
      ...(withBefore && before ? { before: contentOf(before) } : {}),
      diff: item.adapter.diff(live.content, next),
      warnings,
      live: { version: latest && latest.hash === live.hash ? latest.version : null, hash: live.hash }
    }
  }

  /** The differences between two of: a version number, a versionId, 'live', 'draft'. Reads only. { from, to, diff }. */
  async function compare (assessment, kind, { from, to = 'live' } = {}) {
    const item = itemOf(assessment, kind)
    const load = async (which) => {
      if (which === 'live') return { which, content: (await look(item)).live.content }
      if (which === 'draft') {
        const { draft } = await getState(assessment, kind)
        needDraft(item, draft)
        return { which, content: draft.content }
      }
      const record = await findVersion(item, which)
      return { which: record.version || record.versionId, content: contentOf(record) }
    }
    const a = await load(from)
    const b = await load(to)
    return { from: a.which, to: b.which, diff: item.adapter.diff(a.content, b.content) }
  }

  /**
   * Repairs publishes whose process stopped, for one item or, without arguments, for all of them.
   * Returns [{ assessment, kind, shared, version, outcome, leftAlone?, kept?, message? }]: outcome is 'finished' (now
   * published), 'put_back' (undone), and, without arguments, 'busy' or 'failed' for items to try again later.
   */
  async function recover (assessment, kind) {
    await ensureIndexes(col, INDEXES)
    const one = async (item, wait) => {
      await alsoIndex(item)
      const held = await lock(item, wait)
      try {
        return (await repair(item, held)).map(({ record, ...r }) => ({ assessment: item.shared ? null : item.assessment, kind: item.kind, shared: item.shared, ...r }))
      } catch (e) {
        if (e instanceof LockLost) throw new ContentError('busy', `Someone else started changing the ${item.adapter.label}. Try again in a minute.`)
        throw e
      } finally {
        await unlock(held)
      }
    }
    if (kind !== undefined) return one(itemOf(assessment, kind), true)
    if (assessment !== undefined) throw new ContentError('invalid', 'Say which kind of content to repair, or leave both out to repair everything.', { errors: { kind: 'required' } })
    const out = []
    const seen = []
    const next = () => readOne(col, { record: 'history', status: 'publishing', versionId: { $nin: seen } })
    for (let r = await next(); r; r = await next()) {
      seen.push(r.versionId)
      const shared = r.assessment === SHARED
      try {
        out.push(...await one(itemOf(r.assessment, r.kind, { stored: true }), false))
      } catch (e) {
        if (!(e instanceof ContentError)) throw e
        out.push({ assessment: shared ? null : r.assessment, kind: r.kind, shared, version: r.version, outcome: e.code === 'busy' ? 'busy' : 'failed', message: e.message })
      }
    }
    return out
  }

  return { getState, startDraft, saveDraft, discardDraft, withdrawUnpublished, diffDraft, publish, restore, saveLive, aside, history, getVersion, explain, compare, recover }
}

module.exports = { createStore, ContentError, COLLECTION, INDEXES, KINDS, CATALOG_KINDS, SHARED, MAX_NOTE, MAX_BYTES, NO_CONTENT_HASH, SAME_ENVIRONMENTS, hashOf }
