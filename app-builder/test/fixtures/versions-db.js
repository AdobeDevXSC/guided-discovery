const { Long } = require('bson')
const { storedIn } = require('./features')

const SG = 'self-guided'
const UNIQUE = { assessment_questions: ['assessment', 'questionId'], app_settings: ['key'], ai_prompts: ['promptId'] }
const copy = (v) => JSON.parse(JSON.stringify(v))

// An in-memory database that behaves like the service behind @adobe/aio-lib-db: copies in and out, unique _id and
// indexes, "document not found" thrown (not null) by a findOne that matches nothing, and "collection not
// found" by a read before the first insert. `noMatch` picks what a conditional write that matches nothing
// does: 'count' returns matchedCount 0, 'throw' throws. Numbers that don't fit in 32 bits come back as bson Longs.
//
// Failures: `hook(n, op, name, args)` runs before the nth write and may throw (nothing is written), return a function to
// run after it (which may throw, so that the write is applied but the answer lost), or return LATE: the caller gets a
// timeout now and the write is applied when the test calls land(). `readHook(op, name, filter)` runs in every read;
// a cursor calls it after it fetched its first documents, so throwing there is a read that fails part-way. `dead`
// fails everything.
const LATE = Symbol('late')
const at = (doc, path) => path.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), doc)
// "sections.discovery" sets a field inside a field, as the database does
const setAt = (doc, path, value) => {
  const keys = path.split('.')
  const last = keys.pop()
  keys.reduce((o, k) => (o[k] = o[k] || {}), doc)[last] = value
}
const long = (v) => {
  if (Number.isInteger(v) && Math.abs(v) > 0x7fffffff) return Long.fromNumber(v)
  if (Array.isArray(v)) return v.map(long)
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, long(x)])) : v
}
const out = (doc) => long(copy(doc))

function fakeDb (seed = {}, { noMatch = 'count' } = {}) {
  const data = new Map(Object.entries(copy(seed)))
  const db = { data, writes: 0, log: [], sorts: [], indexes: [], hook: null, readHook: null, dead: false }
  const waiting = []
  let ids = 0
  const docs = (name) => { if (!data.has(name)) data.set(name, []); return data.get(name) }
  const alive = async () => { await null; if (db.dead) throw Error('connection lost') }
  const holds = (value, want) => {
    if (want === null) return value === undefined || value === null
    if (want && typeof want === 'object' && Object.keys(want).some((k) => k.startsWith('$'))) {
      return Object.entries(want).every(([op, x]) => {
        if (op === '$exists') return (value !== undefined) === x
        if (op === '$ne') return !holds(value, x)
        if (op === '$gte') return typeof value === typeof x && value >= x
        if (op === '$gt') return typeof value === typeof x && value > x
        if (op === '$lte') return typeof value === typeof x && value <= x
        if (op === '$in') return x.includes(value)
        if (op === '$nin') return !x.includes(value)
        throw Error(`the fake database doesn't know ${op}`)
      })
    }
    return JSON.stringify(value) === JSON.stringify(want)
  }
  const matches = (doc, filter) => Object.entries(filter).every(([k, v]) => holds(at(doc, k), v))
  // hook(n, op, name, args) may throw before the write is applied, or return a function to run after it
  const write = async (op, name, args, apply) => {
    await alive()
    db.writes += 1
    db.log.push({ op, name, args: copy(args) })
    const after = db.hook ? await db.hook(db.writes, op, name, args) : null
    if (after === LATE) {
      waiting.push(apply)
      throw Error('Request timed out')
    }
    const res = apply()
    if (after) await after()
    return res
  }
  const missing = (res) => {
    if (noMatch === 'throw') throw Error('Document not found')
    return res
  }
  const collection = (name) => ({
    name,
    createIndex: async (spec, options) => { await alive(); db.indexes.push({ name, spec, options }) },
    findOne: async (filter) => {
      await alive()
      if (db.readHook) await db.readHook('findOne', name, filter)
      if (!data.has(name)) throw Error('Collection not found')
      const doc = docs(name).find((d) => matches(d, filter))
      if (!doc) throw Error('Document not found')
      return out(doc)
    },
    countDocuments: async (filter) => docs(name).filter((d) => matches(d, filter)).length,
    find: (filter) => {
      let [order, skip, limit, fields] = [null, 0, Infinity, {}]
      const cursor = {
        sort: (spec, dir) => { order = typeof spec === 'string' ? { [spec]: dir } : spec; return cursor },
        project: (p) => { fields = p; return cursor },
        skip: (n) => { skip = n; return cursor },
        limit: (n) => { limit = n; return cursor },
        toArray: async () => {
          await alive()
          if (order) db.sorts.push({ name, filter, order })
          if (!data.has(name)) throw Error('Collection not found')
          if (db.readHook) await db.readHook('find', name, filter)
          const found = docs(name).filter((d) => matches(d, filter))
          if (order) {
            found.sort((a, b) => {
              for (const [k, dir] of Object.entries(order)) {
                const [x, y] = [a[k], b[k]].map((v) => (v === undefined || v === null ? '' : v))
                if (x !== y) return (x < y ? -1 : 1) * dir
              }
              return 0
            })
          }
          return found.slice(skip, skip + limit).map((doc) => {
            const d = out(doc)
            const only = Object.keys(fields).filter((k) => fields[k])
            if (!only.length) Object.keys(fields).forEach((k) => { delete d[k] })
            return only.length ? Object.fromEntries(Object.entries(d).filter(([k]) => k === '_id' || only.some((f) => f.split('.')[0] === k))) : d
          })
        }
      }
      return cursor
    },
    insertOne: (doc) => write('insert', name, [doc], () => {
      const unique = UNIQUE[name]
      const clash = docs(name).some((d) => (doc._id !== undefined && d._id === doc._id) || (unique && unique.every((k) => d[k] === doc[k])))
      if (clash) throw Error('E11000 duplicate key error')
      docs(name).push(copy({ _id: `auto-${ids += 1}`, ...doc }))
      return { acknowledged: true }
    }),
    updateOne: (filter, update) => write('update', name, [filter, update], () => {
      const doc = docs(name).find((d) => matches(d, filter))
      if (!doc) return missing({ matchedCount: 0, modifiedCount: 0 })
      Object.entries(copy(update.$set || {})).forEach(([path, v]) => setAt(doc, path, v))
      Object.keys(update.$unset || {}).forEach((k) => { delete doc[k] })
      return { matchedCount: 1, modifiedCount: 1 }
    }),
    deleteOne: (filter) => write('delete', name, [filter], () => {
      const i = docs(name).findIndex((d) => matches(d, filter))
      if (i < 0) return missing({ deletedCount: 0 })
      docs(name).splice(i, 1)
      return { deletedCount: 1 }
    })
  })
  db.client = { collection }
  db.land = () => waiting.splice(0).forEach((apply) => apply())
  db.list = (name) => copy(docs(name))
  db.live = (questionId, assessment = SG) => db.list('assessment_questions').find((q) => q.questionId === questionId && q.assessment === storedIn(assessment))
  db.setting = (key) => db.list('app_settings').find((d) => d.key === key)
  return db
}

// The service as it is: a read that doesn't ask for the primary doesn't see what was saved in the last `ms()`, and `find`
// fails when it asks. `primary` stands in for withDb, which asks for the primary in every findOne. `reads`, when
// given, counts the reads of single documents by collection.
function lagging (db, { ms = () => 50, reads = {}, primary = false } = {}) {
  const saves = new Map() // collection -> [{ at, before }], what it held before each save
  const collection = (name) => {
    const col = db.client.collection(name)
    const old = () => {
      const recent = (saves.get(name) || []).find((s) => Date.now() - s.at < ms())
      return recent ? fakeDb({ [name]: recent.before }).client.collection(name) : col
    }
    const saving = (op) => async (...args) => {
      saves.set(name, [...(saves.get(name) || []), { at: Date.now(), before: db.list(name) }])
      return col[op](...args)
    }
    return {
      name,
      createIndex: col.createIndex,
      countDocuments: (...args) => old().countDocuments(...args),
      insertOne: saving('insertOne'),
      updateOne: saving('updateOne'),
      deleteOne: saving('deleteOne'),
      findOne: async (filter, options = {}) => {
        reads[name] = (reads[name] || 0) + 1
        return (primary || options.readPreference === 'primary' ? col : old()).findOne(filter)
      },
      find: (filter, options = {}) => {
        if (options.readPreference) throw new Error('find failed')
        return old().find(filter)
      }
    }
  }
  return { collection }
}

const question = (questionId, section, sectionOrder, order, more = {}) => ({
  assessment: storedIn(SG),
  questionId,
  section,
  sectionTitle: `Section ${section}`,
  sectionOrder,
  order,
  title: `Title ${questionId}`,
  help: '',
  display: 'chips-single',
  required: true,
  options: [{ id: 'yes', label: 'Yes', capabilities: ['cap-a'], bucket: 'x' }, { id: 'no', label: 'No' }],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  updatedBy: 'before@example.com',
  ...more
})
const seedBank = () => ({
  assessment_questions: [
    question('q1', 'one', 0, 0, { bucket: 'seeded' }),
    question('q2', 'one', 0, 1),
    question('q3', 'two', 1, 0),
    question('q1', 'one', 0, 0, { assessment: 'aem-sites', title: 'Other assessment' })
  ]
})

module.exports = { fakeDb, lagging, question, seedBank, copy, LATE, SG }
