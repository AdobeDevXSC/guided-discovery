// Where an import waits between two tool calls: uploads and previews, in a collection of their own. They hold only
// question text, belong to one person and assessment, and are never read by anything else.
//   upload:<id>   { owner, assessment, expiresAt, attempt, table }   the headings and cells of the file, not the file
//   preview:<id>  { owner, assessment, expiresAt, plan }             exactly what the person was shown, and saving saves
// `table` and `plan` are JSON strings: they are only stored and read back whole. After an import the preview is deleted
// and the upload's table is removed; its record stays until it expires, so that its link can't be used again. The same
// happens to all but the latest few of each person.
const crypto = require('crypto')
const { readOne, readOr } = require('../../lib/versions-util')

const COLLECTION = 'content_imports'
const KEEP_MS = 60 * 60 * 1000 // longer than an upload link works
const KEEP_LATEST = 5 // uploads, and also previews, of one person
const MAX_LISTED = 100
const ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/

const newId = () => crypto.randomUUID()
/** The id in a code or in a whole upload link, or null. */
const idIn = (text) => (ID_RE.exec(String(text)) || [null])[0]
/** Who something belongs to: a hash of the Adobe user id, so that links and records don't name anyone. */
const ownerOf = (user) => crypto.createHash('sha256').update(`guided-discovery question import\n${user.sub}`).digest('base64url')
const expiry = () => new Date(Date.now() + KEEP_MS).toISOString()
const col = (client) => client.collection(COLLECTION)

const quietly = async (what, run) => {
  try { await run() } catch (error) { console.error(`mcp import ${what} failed:`, error.name, error.httpStatusCode || error.code || '') }
}

const deletePreview = (client, _id) => col(client).deleteOne({ _id })
// only emptied: without its record the link would work again
const emptyUpload = (client, _id) => col(client).updateOne({ _id }, { $unset: { table: '' } })

/** Lets go of what this person stored before `kept`, except the latest few. A failure is only logged: it expires anyway. */
const keepLatest = (client, owner, field, kept, drop) => quietly('limit', async () => {
  const theirs = { owner, [field]: { $exists: true } }
  const docs = await readOr([], () => col(client).find(theirs).project({ expiresAt: 1 }).sort('expiresAt', -1).limit(MAX_LISTED).toArray())
  // a list can be a moment old: look for those it doesn't show yet
  await quietly('limit check', async () => {
    while (docs.length < MAX_LISTED) {
      const more = await readOne(col(client), { ...theirs, _id: { $nin: [kept, ...docs.map((d) => d._id)] } })
      if (!more) break
      docs.push(more)
    }
  })
  const older = docs.filter((d) => d._id !== kept).sort((a, b) => (a.expiresAt < b.expiresAt ? 1 : -1))
  let left = KEEP_LATEST - 1
  for (const { _id } of older) {
    // one that was just used doesn't take the place of one that is still waiting
    const waiting = left > 0 && await readOne(col(client), { _id })
    if (left > 0) left -= waiting && waiting[field] ? 1 : 0
    else await drop(client, _id)
  }
})

/** Stores an upload once. Resolves to false when this link was used before, also by a request at the same moment. */
async function addUpload (client, { id, owner, assessment, table }) {
  const _id = `upload:${id}`
  const attempt = newId()
  try {
    await col(client).insertOne({ _id, attempt, owner, assessment, expiresAt: expiry(), table: JSON.stringify(table) })
  } catch (error) {
    // either the id was taken, or it was saved and only the answer got lost
    const saved = await readOne(col(client), { _id })
    if (!saved) throw error
    if (saved.attempt !== attempt) return false
  }
  await keepLatest(client, owner, 'table', _id, emptyUpload)
  return true
}

async function addPreview (client, { owner, assessment, plan }) {
  const id = newId()
  const _id = `preview:${id}`
  await col(client).insertOne({ _id, owner, assessment, expiresAt: expiry(), plan: JSON.stringify(plan) })
  await keepLatest(client, owner, 'plan', _id, deletePreview)
  return id
}

/** An 'upload' or 'preview' of this person for this assessment, or null: also when it expired or is someone else's. */
async function load (client, type, id, { owner, assessment }) {
  const doc = id && await readOne(col(client), { _id: `${type}:${id}` })
  if (!doc || doc.owner !== owner || doc.assessment !== assessment || !(doc.expiresAt > new Date().toISOString())) return null
  const data = type === 'upload' ? doc.table : doc.plan
  return data ? JSON.parse(data) : null
}

/** Removes what an import that was saved leaves behind. A failure is only logged: it expires anyway. */
async function finish (client, previewId, uploadId) {
  await quietly('clean-up', () => deletePreview(client, `preview:${previewId}`))
  if (uploadId) await quietly('clean-up', () => emptyUpload(client, `upload:${uploadId}`))
}

/** Deletes what has expired. There is no timer in App Builder's database, so each import does this. */
const sweep = (client) => quietly('sweep', async () => {
  const expired = { expiresAt: { $lte: new Date().toISOString() } }
  const docs = await readOr([], () => col(client).find(expired).project({ _id: 1 }).limit(200).toArray())
  for (const { _id } of docs) await col(client).deleteOne({ _id })
})

module.exports = { COLLECTION, KEEP_LATEST, newId, idIn, ownerOf, addUpload, addPreview, load, finish, sweep }
