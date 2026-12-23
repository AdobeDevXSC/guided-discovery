// Who may manage content through the MCP server (actions/mcp). Signing in with Adobe proves who someone is, not
// that they are allowed: only people on this list are.
//
// One document in app_settings, key 'mcp-access': { people: [{ email, userId, addedAt, addedBy, addedById }], revision }.
// `addedBy` is the name the viewer sent, for display; `addedById` is the Adobe user id from the editor's own token.
// `userId` is the Adobe `sub`, recorded the first time the person signs in; after that another Adobe account with the
// same email is refused. Until a list is saved, the org's `mcpAccess` in environments.json is used; once one is saved
// it is the only source, so a removed person stays removed.
const crypto = require('crypto')
const { findOneOrNull, ensureIndexes, isNotFound } = require('./db')
const { SETTINGS_COLLECTION, SETTINGS_INDEXES } = require('./settings')
const { initialMcpAccess } = require('../../environments')

const KEY = 'mcp-access'
const MAX_PEOPLE = 200
const MAX_EMAIL = 200
const ATTEMPTS = 5
// ASCII only, so look-alike characters can't be lower-cased into someone else's address
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i

/** The address trimmed and lower-cased, or '' when it isn't a usable email address. */
function normalizeEmail (value) {
  const email = typeof value === 'string' ? value.trim() : ''
  return email.length <= MAX_EMAIL && EMAIL_RE.test(email) ? email.toLowerCase() : ''
}

const initialPeople = () => [...new Set(initialMcpAccess(process.env.__OW_NAMESPACE).map(normalizeEmail).filter(Boolean))]
  .map((email) => ({ email, userId: null, addedAt: null, addedBy: '' }))

// A saved document always wins, even when it is unreadable: then nobody has access.
async function load (store) {
  const doc = await findOneOrNull(store, { key: KEY })
  if (!doc) return { doc: null, people: initialPeople() }
  return { doc, people: Array.isArray(doc.people) ? doc.people.filter((p) => p && p.email) : [] }
}

// Saves the list only if nobody changed it since it was read. Resolves to false when somebody did.
async function save (store, doc, people) {
  const revision = crypto.randomUUID()
  const updatedAt = new Date().toISOString()
  if (!doc) {
    await ensureIndexes(store, SETTINGS_INDEXES) // `key` is unique, so only one first save succeeds
    try {
      await store.insertOne({ key: KEY, people, revision, createdAt: updatedAt, updatedAt })
      return true
    } catch (e) {
      const saved = await findOneOrNull(store, { key: KEY })
      if (!saved) throw e
      return saved.revision === revision
    }
  }
  let res
  try {
    res = await store.updateOne({ key: KEY, revision: doc.revision || null }, { $set: { people, revision, updatedAt } })
  } catch (e) {
    if (isNotFound(e)) return false
    throw e
  }
  if (res && typeof res.matchedCount === 'number') return res.matchedCount > 0
  const saved = await findOneOrNull(store, { key: KEY })
  return Boolean(saved) && saved.revision === revision
}

// Reads the list, applies edit(people) and saves the result, again from a fresh read when somebody else saved in
// between. edit returns { people } to save, or anything else to stop without saving.
async function change (store, edit) {
  for (let i = 0; i < ATTEMPTS; i += 1) {
    const { doc, people } = await load(store)
    const next = edit(people)
    if (!next.people || await save(store, doc, next.people)) return next
  }
  throw new Error('the access list kept changing while it was being saved')
}

const REASONS = {
  NO_EMAIL: 'no-email',
  UNVERIFIED: 'unverified',
  NOT_LISTED: 'not-listed',
  OTHER_ACCOUNT: 'other-account'
}

/**
 * Whether a signed-in person may manage content: { allowed: true } or { allowed: false, reason }. `user` must be the
 * profile Adobe returned for the token, never anything the caller sent. Throws when the list can't be read or
 * the first use can't be recorded; callers must treat that as no access.
 */
async function check (client, user) {
  const email = normalizeEmail(user && user.email)
  const userId = user && typeof user.sub === 'string' ? user.sub : ''
  if (!email || !userId) return { allowed: false, reason: REASONS.NO_EMAIL }
  if (String(user.email_verified).trim().toLowerCase() === 'false') return { allowed: false, reason: REASONS.UNVERIFIED }

  const { access } = await change(client.collection(SETTINGS_COLLECTION), (people) => {
    const person = people.find((p) => p.email === email)
    if (!person) return { access: { allowed: false, reason: REASONS.NOT_LISTED } }
    if (person.userId && person.userId !== userId) return { access: { allowed: false, reason: REASONS.OTHER_ACCOUNT } }
    const access = { allowed: true }
    return person.userId ? { access } : { access, people: people.map((p) => (p === person ? { ...p, userId } : p)) }
  })
  return access
}

/** The list as the admin viewer may see it: { people, source: 'initial' | 'saved' }. Adobe user ids stay on the server. */
async function list (client) {
  const { doc, people } = await load(client.collection(SETTINGS_COLLECTION))
  return {
    people: people.map((p) => ({ email: p.email, addedAt: p.addedAt || null, addedBy: p.addedBy || '', hasSignedIn: Boolean(p.userId) })),
    source: doc ? 'saved' : 'initial'
  }
}

const refuse = (message) => ({ error: message })

/** Adds a person; `editorId` must come from the editor's validated token. Resolves to { error } when refused, else {}. Someone removed and added again starts without a userId. */
async function add (client, value, editor, editorId) {
  const email = normalizeEmail(value)
  if (!email) return refuse(`Enter a valid email address, up to ${MAX_EMAIL} characters.`)
  const { error } = await change(client.collection(SETTINGS_COLLECTION), (people) => {
    if (people.some((p) => p.email === email)) return refuse('This person is already on the list.')
    if (people.length >= MAX_PEOPLE) return refuse(`The list is full: it can have up to ${MAX_PEOPLE} people.`)
    return { people: [...people, { email, userId: null, addedAt: new Date().toISOString(), addedBy: editor || '', addedById: editorId || '' }] }
  })
  return error ? { error } : {}
}

/** Removes a person, but never the last one. Resolves to { error } when refused, else {}. */
async function remove (client, value) {
  const email = normalizeEmail(value)
  if (!email) return refuse('Enter a valid email address.')
  const { error } = await change(client.collection(SETTINGS_COLLECTION), (people) => {
    const rest = people.filter((p) => p.email !== email)
    if (rest.length === people.length) return refuse('This person is not on the list.')
    if (!rest.length) return refuse('The last person can’t be removed. Add someone else first.')
    return { people: rest }
  })
  return error ? { error } : {}
}

module.exports = { KEY, MAX_PEOPLE, REASONS, normalizeEmail, check, list, add, remove }
