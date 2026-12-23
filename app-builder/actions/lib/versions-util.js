// Small shared pieces of the content history (lib/versions*.js): errors, stable hashing, comparing.
const crypto = require('crypto')
const { isNotFound } = require('./db')

/**
 * An error the caller can show as it is. `message` is plain language; `code` is one of
 * 'conflict', 'invalid', 'not_found', 'busy', 'publish_failed'; `details` depends on the code.
 */
class ContentError extends Error {
  constructor (code, message, details = {}) {
    super(message)
    this.name = 'ContentError'
    this.code = code
    this.details = details
  }
}

// The same value with object keys sorted and undefined values left out, so equal content always
// gives equal JSON whatever order the database returned the fields in.
function canonical (value) {
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : canonical(v)))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => [k, canonical(value[k])]))
  }
  return value
}

const stable = (value) => JSON.stringify(canonical(value === undefined ? null : value))
const same = (a, b) => stable(a) === stable(b)
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const hashOf = (content) => crypto.createHash('sha256').update(stable(content)).digest('hex')

// The database throws when a collection nothing was saved in yet is read. Only that exact error counts: a request that
// failed with a 404, or a cursor that was lost halfway, says nothing about what is stored. The part
// before a colon is the request's address, which has the word "collection" in it.
const isNoCollection = (e) => {
  const message = String((e && e.message) || '')
  return !/cursor/i.test(message) && /\b(collection|ns)\b[^:]*\b(not found|does not exist|doesn['’]t exist)/i.test(message)
}

// Runs a read, giving `none` when the document or the whole collection doesn't exist. With `strict`, a missing
// collection is an error too, for content that is known to have been there.
async function readOr (none, read, { strict = false } = {}) {
  try { return await read() } catch (e) {
    if (isNotFound(e) || (!strict && isNoCollection(e))) return none
    throw e
  }
}
const readOne = (col, filter, options) => readOr(null, () => col.findOne(filter), options)

// Stands in for the assessment on content that is saved without one.
const SHARED = '*'

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

module.exports = { ContentError, SHARED, stable, same, clone, hashOf, isNotFound, isNoCollection, readOr, readOne, plural }
