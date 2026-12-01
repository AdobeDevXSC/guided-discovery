const crypto = require('crypto')
const { ensureIndexes } = require('./db')

// Answers the public API rejected (400 from start, save or answer), so an admin can see on the viewer's
// Errors page what failed, e.g. a page offering an option the question bank doesn't list. People's
// free text (owner names and the like) is masked; only ids and the reasons are kept.
const COLLECTION = 'answer_errors'
const INDEXES = [
  { spec: { errorId: 1 }, options: { unique: true } },
  { spec: { createdAt: -1 }, options: {} }
]
const OPS = ['start', 'save', 'answer']
const MAX_ERRORS = 20

// "invalid owner answer analyst=Pat Lee" -> "invalid owner answer analyst=…": the option id stays, what
// the person typed goes. The other messages hold only ids, paths and fixed text.
function maskMessage (message) {
  const text = String(message || '').slice(0, 200)
  const m = /^(invalid (?:owner|sort|item) answer )(.*)$/.exec(text)
  if (!m) return text
  const id = /^([a-z0-9][a-z0-9-]{0,63})([:=])/.exec(m[2])
  return m[1] + (id ? `${id[1]}${id[2]}…` : '…')
}

// The page that sent the request, without its query string (which can carry the lead reference).
function pageOf (headers) {
  const h = headers || {}
  const referer = String(h.referer || h.referrer || '')
  try {
    if (referer) { const u = new URL(referer); return (u.origin + u.pathname).slice(0, 300) }
  } catch (e) { /* fall back to the origin */ }
  return String(h.origin || '').slice(0, 300)
}

/** The record stored for one rejected request. */
function buildRecord ({ op, responseId, assessment, view, errors, headers, now }) {
  const list = Object.entries(errors || {}).slice(0, MAX_ERRORS)
    .map(([field, message]) => ({ field: String(field).slice(0, 120), message: maskMessage(message) }))
  return {
    errorId: crypto.randomUUID(),
    op: OPS.includes(op) ? op : 'other',
    responseId: responseId || null,
    assessment: assessment || null,
    ...(view ? { view } : {}),
    errors: list,
    page: pageOf(headers),
    userAgent: String((headers || {})['user-agent'] || '').slice(0, 300),
    createdAt: now || new Date().toISOString()
  }
}

// Stores the rejection. Never throws: a failed write must not change what the page is told.
async function record (client, details) {
  try {
    const col = client.collection(COLLECTION)
    await ensureIndexes(col, INDEXES)
    await col.insertOne(buildRecord(details))
  } catch (e) {
    console.error('answer-errors could not record a rejection:', e.name, e.message)
  }
}

module.exports = { COLLECTION, INDEXES, OPS, maskMessage, pageOf, buildRecord, record }
