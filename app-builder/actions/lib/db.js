const { generateAccessToken } = require('@adobe/aio-sdk').Core.AuthClient
const libDb = require('@adobe/aio-lib-db')

// By default the service reads from a copy that is often some 50 ms behind, so a document that was just saved is
// "not found" or still the old one. `findOne` from the primary is always up to date (measured on Stage).
// Never add `find` here without trying it on a real environment: with this option it fails there.
const READ = { readPreference: 'primary' }
function readFromPrimary (client) {
  const open = client.collection.bind(client)
  client.collection = (...args) => {
    const col = open(...args)
    const findOne = col.findOne.bind(col)
    col.findOne = (filter, options = {}) => findOne(filter, { ...READ, ...options })
    return col
  }
  return client
}

// Opens the App Builder database, runs fn(client), and always closes the client.
// Credentials come from include-ims-credentials or, for require-adobe-auth actions, from inputs
// (where scopes arrive as a comma-separated string).
async function withDb (params, fn) {
  const scopes = Array.isArray(params.scopes) ? params.scopes : String(params.scopes || '').split(',').filter(Boolean)
  const token = await generateAccessToken(scopes.length ? { ...params, scopes } : params)
  const db = await libDb.init({ token: token.access_token, region: params.region })
  const client = readFromPrimary(await db.connect())
  try {
    return await fn(client)
  } finally {
    await client.close()
  }
}

// The SDK throws (rather than returning null) when a target document does not exist.
const isNotFound = (e) => /document not found/i.test((e && e.message) || '')

async function findOneOrNull (col, filter) {
  try {
    return await col.findOne(filter)
  } catch (e) {
    if (isNotFound(e)) return null
    throw e
  }
}

// Creates indexes once per warm container; failures (already exists / unsupported) are non-fatal.
const ensured = new Set()
async function ensureIndexes (col, indexes) {
  if (ensured.has(col.name)) return
  for (const { spec, options } of indexes) {
    try { await col.createIndex(spec, options) } catch (e) { /* non-fatal */ }
  }
  ensured.add(col.name)
}

module.exports = { withDb, isNotFound, findOneOrNull, ensureIndexes }
