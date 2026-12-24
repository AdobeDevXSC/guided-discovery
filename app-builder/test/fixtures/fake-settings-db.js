// An in-memory stand-in for the database client, enough for the access list in app_settings and for reading content. Like the real service,
// `key` is unique and an update that matches nothing changes nothing. `updates` is how updateOne reports that:
// 'count' returns { matchedCount }, 'silent' returns nothing, 'throws' throws "document not found".
function fakeClient (data, updates = 'count') {
  const match = (doc, filter) => Object.entries(filter).every(([k, v]) => (doc[k] === undefined ? null : doc[k]) === v)
  return {
    collection: (name) => {
      const rows = data[name] || (data[name] = [])
      return {
        name,
        createIndex: async () => {},
        findOne: async (filter) => {
          const doc = rows.find((d) => match(d, filter))
          return doc ? JSON.parse(JSON.stringify(doc)) : null
        },
        find: (filter = {}) => {
          // in the order they were saved: nothing kept here needs another one
          const cursor = { toArray: async () => JSON.parse(JSON.stringify(rows.filter((d) => match(d, filter)))) }
          for (const how of ['sort', 'skip', 'limit', 'project']) cursor[how] = () => cursor
          return cursor
        },
        insertOne: async (doc) => {
          if (rows.some((d) => d.key === doc.key)) throw new Error('duplicate key')
          rows.push({ ...doc })
        },
        updateOne: async (filter, { $set }) => {
          const doc = rows.find((d) => match(d, filter))
          if (doc) Object.assign(doc, $set)
          else if (updates === 'throws') throw new Error('document not found')
          return updates === 'count' ? { matchedCount: doc ? 1 : 0 } : undefined
        }
      }
    }
  }
}

module.exports = { fakeClient }
