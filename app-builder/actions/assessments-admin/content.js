// The admin's content saves and the history screens, through the content store (lib/versions.js). Used only where
// the org has the content-mcp feature; elsewhere index.js saves directly and there is no history.
const crypto = require('crypto')
const assessments = require('../assessments/schema')
const { findOneOrNull } = require('../lib/db')
const { createStore, ContentError, KINDS, CATALOG_KINDS, hashOf } = require('../lib/versions')
const { cleanQuestion, nextPlace, titleOf } = require('../lib/versions-questions')
const questions = require('../lib/questions')
const settings = require('../lib/settings')
const guide = require('../lib/guide')
const features = require('../lib/features')
const catalog = require('../lib/assessment-catalog')
const ready = require('../lib/assessment-ready')

const STATUS = { conflict: 409, busy: 409, invalid: 400, not_found: 404, publish_failed: 500 }
// an action's reply can be at most 1 MB
const MAX_REPLY_BYTES = 900000
const OPS = ['content-restore', 'content-publish', 'content-discard']
const DATASETS = ['content-history', 'content-draft']
const HASH = /^[0-9a-f]{64}$/

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
const reply = (statusCode, body) => ({ statusCode, headers, body })
const withoutContent = ({ content, ...rest }) => rest
const bytes = (body) => Buffer.byteLength(JSON.stringify(body))
const lineDiffs = (d) => (d ? [d.text, ...((d.files || {}).changed || []).map((f) => f.text)].filter(Boolean) : [])

const DIFFS = ['changes', 'diff', 'liveChanges']
// How much of each difference is listed: characters per text, entries per list. Tried in turn until the reply fits.
const LIMITS = [[200, 1000], [120, 200], [80, 50], [80, 10], [80, 0]]
const KEYS = ['kind', 'summary', 'question', 'section', 'key', 'field', 'path']

// A difference with long texts and lists cut short, and truncated: true when any were. Counts stay in its summary.
function shorten (diff, [chars, entries]) {
  let cut = false
  const walk = (v, name) => {
    if (typeof v === 'string' && v.length > chars && !KEYS.includes(name)) { cut = true; return `${v.slice(0, chars)}…` }
    if (Array.isArray(v)) {
      if (v.length > entries) cut = true
      return v.slice(0, entries).map((x) => walk(x))
    }
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)])) : v
  }
  const out = walk(diff)
  return cut ? { ...out, truncated: true } : out
}

function shortened (body, limits) {
  const out = { ...body }
  for (const f of DIFFS) if (out[f]) out[f] = shorten(out[f], limits)
  if (out.details && out.details.diff) out.details = { ...out.details, diff: shorten(out.details.diff, limits) }
  const most = Math.max(limits[1], 10)
  if (out.warnings && out.warnings.length > most) {
    out.warnings = [...out.warnings.slice(0, most), { code: 'more', message: `${out.warnings.length - most} more warnings are not shown.` }]
  }
  const errors = Object.entries(out.errors || {})
  if (errors.length > most) out.errors = { ...Object.fromEntries(errors.slice(0, most)), more: `${errors.length - most} more problems are not shown` }
  return out
}

// Too large for one reply: first the full content is left out, then the listed lines, then more and more of the
// listed changes. Counts and summaries stay.
function replyFitting (body) {
  if (bytes(body) > MAX_REPLY_BYTES && body.version && body.version.content) body = { ...body, version: { ...withoutContent(body.version), contentTooLarge: true } }
  if (bytes(body) > MAX_REPLY_BYTES) {
    [body.changes, body.diff, body.liveChanges, (body.details || {}).diff].flatMap(lineDiffs).forEach((t) => { t.truncated = t.truncated || t.lines.length > 0; t.lines = [] })
  }
  const full = body
  for (let i = 0; i < LIMITS.length && bytes(body) > MAX_REPLY_BYTES; i += 1) body = shortened(full, LIMITS[i])
  return reply(body.ok ? 200 : STATUS[body.code] || 500, body)
}
const enabled = () => features.enabled(features.CONTENT_MCP)
const isContentRequest = (params) => DATASETS.includes(params.dataset) || OPS.includes(params.op)

/** The reply for a refused change; null for any other error. The question form expects its field names without the key. */
function refusal (e, questionId) {
  if (!(e instanceof ContentError)) return null
  const { errors, ...details } = e.details || {}
  const prefix = `questions.${questionId}.`
  const fields = errors && Object.fromEntries(Object.entries(errors).map(([k, v]) => [questionId && k.startsWith(prefix) ? k.slice(prefix.length) : k, v]))
  if (e.code === 'publish_failed') console.error('assessments-admin content could not be published:', e.message, details.cause, details.restoreCause)
  return replyFitting({ ok: false, error: e.message, code: e.code, ...(Object.keys(details).length ? { details } : {}), ...(fields ? { errors: fields } : {}) })
}

// Parts of an added assessment that isn't live go live together, through the MCP server, and a live one keeps what it needs.
async function mustBeWhole (store, kind, assessment, content) {
  const reason = await ready.refusal(store, kind, assessment, content)
  if (reason) throw new ContentError('invalid', catalog.addedOf(assessment).published ? reason : `${reason} Use Copilot to change and publish it.`)
}

// A new question goes last in its section; a new section goes after the others.
function placementOf (doc, all, errors) {
  const inSection = all.filter((q) => q.section === doc.section)
  if (!inSection.length && !doc.sectionTitle) errors.sectionTitle = 'required for a new section'
  return { ...nextPlace(all, doc.section), ...(inSection.length ? { sectionTitle: doc.sectionTitle || titleOf(inSection, doc.section) } : {}) }
}

async function saveQuestion (client, assessment, input, editor) {
  const key = String(input.questionId || '').trim()
  let refused = null
  let created = false
  try {
    const store = createStore(client)
    await store.saveLive(assessment, 'questions', async (live) => {
      const list = live.questions
      const existing = list.find((q) => q.questionId === key) || null
      if (input.update === true && !existing) refused = reply(404, { ok: false, errors: { questionId: 'not found' } })
      if (input.update !== true && existing) refused = reply(400, { ok: false, errors: { questionId: 'this key is already used' } })
      if (refused) throw new ContentError('invalid', 'refused')
      const { doc, errors } = questions.validateEdit(input, existing, '', '')
      const placement = existing || Object.keys(errors).length ? {} : placementOf(doc, list, errors)
      if (Object.keys(errors).length) {
        refused = reply(400, { ok: false, errors })
        throw new ContentError('invalid', 'refused')
      }
      created = !existing
      const next = { ...existing, ...cleanQuestion(doc), ...placement }
      const all = { questions: existing ? list.map((q) => (q === existing ? next : q)) : [...list, next] }
      await mustBeWhole(store, 'questions', assessment, all)
      return { content: all }
    }, { editor, keepKeys: true })
  } catch (e) {
    const res = refused || refusal(e, key)
    if (!res) throw e
    return res
  }
  questions.forget(assessment)
  const saved = await findOneOrNull(client.collection(questions.COLLECTION), { assessment, questionId: key })
  console.log('assessments-admin', created ? 'created' : 'updated', 'question', assessment, key)
  return reply(created ? 201 : 200, { ok: true, created, question: saved })
}

/** Saves (or with null removes) the skill or template of an assessment, or the shared one. Null when saved, else the refusal. */
async function saveSetting (client, assessment, kind, content, editor) {
  try {
    const store = createStore(client)
    await mustBeWhole(store, kind, assessment, content)
    await store.saveLive(assessment, kind, content, { editor })
    return null
  } catch (e) {
    const res = refusal(e)
    if (!res) throw e
    return res
  }
}

// The history follows the prompt that is used: the first by name. A save that keeps it first is a version of its own;
// anything else is saved as before, and if another prompt is used afterwards, that is recorded as an outside change.
async function savePrompt (client, { promptId, name, text }, editor) {
  const col = client.collection(settings.PROMPTS_COLLECTION)
  const store = createStore(client)
  const all = await guide.currentPrompts(client, [promptId])
  const first = guide.sharedPrompt(all)
  const id = promptId || crypto.randomUUID()
  if (promptId && !all.some((p) => p.promptId === promptId)) return reply(404, { ok: false, errors: { promptId: 'not found' } })
  const next = { promptId: id, name, text }
  const staysFirst = promptId
    ? first.promptId === promptId && guide.sharedPrompt(all.map((p) => (p.promptId === promptId ? next : p))) === next
    : !all.length
  try {
    if (staysFirst) {
      await store.saveLive('', 'prompt', samePrompt(promptId || null, next), { editor })
    } else {
      await store.aside('', 'prompt', async () => {
        const now = new Date().toISOString()
        if (promptId) await col.updateOne({ promptId }, { $set: { name, text, updatedAt: now, updatedBy: editor } })
        else await col.insertOne({ ...next, createdAt: now, updatedAt: now, updatedBy: editor })
      }, { editor })
    }
  } catch (e) {
    const res = refusal(e)
    if (!res) throw e
    return res
  }
  const saved = await findOneOrNull(col, { promptId: id })
  if (!saved) return reply(404, { ok: false, errors: { promptId: 'not found' } })
  return reply(promptId ? 200 : 201, { ok: true, created: !promptId, prompt: settings.publicPrompt(saved) })
}

// `next` in place of the prompt with this id (null: when there is none), or a conflict if another one is used by now.
const samePrompt = (promptId, next) => (live) => {
  if ((live ? live.promptId : null) !== promptId) {
    throw new ContentError('conflict', 'Someone else changed the prompts at the same time. Refresh the page, then try again.', { reason: 'prompts_changed' })
  }
  return { content: next }
}

async function deletePrompt (client, promptId, editor) {
  const col = client.collection(settings.PROMPTS_COLLECTION)
  const store = createStore(client)
  const all = await guide.currentPrompts(client, [promptId])
  if (!all.some((p) => p.promptId === promptId)) return reply(404, { ok: false, error: 'not found' })
  try {
    if (all.length === 1) await store.saveLive('', 'prompt', samePrompt(promptId, null), { editor })
    else {
      const res = await store.aside('', 'prompt', () => col.deleteOne({ promptId }), { editor })
      if (!res || !res.deletedCount) return reply(404, { ok: false, error: 'not found' })
    }
  } catch (e) {
    const res = refusal(e)
    if (!res) throw e
    return res
  }
  return reply(200, { ok: true, deleted: 1 })
}

// What the History screens show and do. See the list of operations in index.js.
async function contentHistory (params, editor) {
  if (!enabled()) return reply(404, { ok: false, error: 'content history is not available in this environment' })
  const method = (params.__ow_method || 'get').toLowerCase()
  if (method !== 'get' && method !== 'post') return reply(405, { ok: false, error: 'method not allowed' })
  if (method === 'post' ? !OPS.includes(params.op) : !DATASETS.includes(params.dataset)) {
    return reply(400, { ok: false, error: method === 'post' ? `op must be one of: ${OPS.join(', ')}` : `dataset must be one of: ${DATASETS.join(', ')}` })
  }
  const op = method === 'post' ? params.op : undefined // a GET only reads
  const { kind } = params
  const assessment = params.assessment ? String(params.assessment) : ''
  const ofAdded = CATALOG_KINDS.includes(kind) && catalog.enabled() // of an added assessment itself, by its id
  if (!KINDS.includes(kind) && !ofAdded) return reply(400, { ok: false, error: `kind must be one of: ${KINDS.join(', ')}` })
  const invalid = () => reply(400, { ok: false, error: 'invalid assessment' })
  const isAdded = ofAdded ? catalog.isId(assessment) : Boolean(catalog.partsOf(assessment))
  if (!isAdded && (ofAdded || (assessment ? !assessments.ADMIN_ASSESSMENT_IDS.includes(assessment) : kind === 'questions'))) return invalid()
  const { seenShared } = params
  if (op === 'content-publish' && seenShared !== undefined && seenShared !== null && !(typeof seenShared === 'string' && HASH.test(seenShared))) {
    return reply(400, { ok: false, errors: { seenShared: 'must be the sharedHash of the content-draft reply' } })
  }
  try {
    return await catalog.withAssessments(params, async (client) => {
      const store = createStore(client)
      if (isAdded && !catalog.addedOf(assessment)) return catalog.unreadable() ? reply(500, { ok: false, error: catalog.TRY_LATER }) : invalid()
      if (op === 'content-restore') {
        const { version, seen, note } = params
        if (isAdded) await mustBeWhole(store, kind, assessment, (await store.explain(assessment, kind, version)).version.content)
        return replyFitting({ ok: true, ...await store.restore(assessment, kind, version, { editor, note, seen }) })
      }
      const { versionId, revision, overwrite, note } = params
      if (isAdded && op === 'content-publish') {
        const { draft } = await store.getState(assessment, kind)
        if (draft) await mustBeWhole(store, kind, assessment, draft.content)
      }
      if (op === 'content-publish') return replyFitting({ ok: true, ...await store.publish(assessment, kind, { versionId, revision, overwrite, seenShared, note, editor }) })
      if (op === 'content-discard' && kind === 'assessment' && !catalog.addedOf(assessment).published) {
        throw new ContentError('invalid', 'This draft is the assessment itself, which isn’t live yet, so it can’t be discarded here. Use Copilot to throw the assessment away.')
      }
      if (op === 'content-discard') return replyFitting({ ok: true, ...await store.discardDraft(assessment, kind, { versionId, revision, editor }) })
      if (params.dataset === 'content-draft') return replyFitting({ ok: true, ...await draftOf(store, assessment, kind) })
      if (params.version === undefined || params.version === '') return replyFitting({ ok: true, ...await store.history(assessment, kind, { limit: params.limit, offset: params.offset }) })
      return replyFitting({ ok: true, ...await store.explain(assessment, kind, params.version) })
    }, { all: true })
  } catch (e) {
    const res = refusal(e)
    if (res) return res
    console.error('assessments-admin content history failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// `sharedHash` is of the shared content used while the assessment has none of its own, else null. It is read before the
// changes are, so if the shared content changes in between, publishing with it is refused.
async function draftOf (store, assessment, kind) {
  const { live, draft, ...state } = await store.getState(assessment, kind)
  const sharedHash = live.fallback && live.fallback.from === 'shared' ? hashOf(live.fallback.content) : null
  const none = { ...state, sharedHash, live: { ...withoutContent(live), fallback: live.fallback ? { from: live.fallback.from } : null }, draft: null, diff: null, comparedWith: null, conflict: false, warnings: [], liveChanges: null }
  if (!draft) return none
  try {
    const { draft: found, diff, comparedWith, conflict, warnings, liveChanges } = await store.diffDraft(assessment, kind)
    return { ...none, draft: found, diff, comparedWith, conflict, warnings, liveChanges }
  } catch (e) {
    if (e.code === 'not_found') return none // published or discarded between the two reads
    throw e
  }
}

module.exports = { enabled, isContentRequest, saveQuestion, saveSetting, savePrompt, deletePrompt, contentHistory }
