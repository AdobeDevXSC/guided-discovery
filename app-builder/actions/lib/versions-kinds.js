// The kinds of content the history (lib/versions.js) can hold: one adapter each. To add a kind, add an adapter.
//
// An adapter reads and writes live content as units, one per live document, so a publish writes only the
// documents that change. It has:
//   label            what people call it
//   shared           true when every assessment uses the same one
//   sharedToo        true when there is also one without an assessment, a separate item with its own history
//   collection       the live collection, and its indexes
//   alsoIndexes      optional [{ collection, indexes }] for other collections it reads
//   read(client, assessment, { expected, suspects }) -> { content, units: Map key -> { value, meta }, others }
//                    content is the whole snapshot, or null when nothing is saved. expected is the snapshot it should
//                    be when nobody changed it elsewhere, suspects are keys to check in any case (see below)
//   readUnits(client, assessment, keys, { strict }) -> units, only of these keys, as they are now. strict: some
//                    content is known to exist, so finding none at all is a failed read
//   unitsOf(content) -> Map key -> value
//   where(assessment, key) -> the filter for one unit's document; the fields go in when it is inserted
//   check(content, { ref, live, restoring }) -> { content, errors, warnings? }: cleans and checks a snapshot.
//                    ref is the snapshot it started from; live is the result of read()
//   fallback(client, assessment) -> { from, content } used while nothing is saved, or null
//   diff(before, after), and optionally
//   warnings, forRestore, carryOver, newKeys, sameKey, sameThing, rekey: see lib/versions-questions.js
//   keepAnswered(client, assessment, changes, since) -> Map key -> what must stay live when a publish is undone
//   inUse(read, content): whether content is what the assessments really use after a write
//
// Lists can be old: a find may not show what was saved a moment ago, while a findOne always does (see lib/db.js). So a list
// is only a first look here. What it shows differently from what is expected is read again one by one, and a findOne
// asks for what it doesn't show at all. When nothing was just written, that is one or two extra reads.
const crypto = require('crypto')
const settings = require('./settings')
const guide = require('./guide')
const ai = require('./ai')
const questionBank = require('./questions')
const bank = require('./versions-questions')
const catalog = require('./assessment-catalog')
const { audiencesOf } = require('./question-sets')
const diffs = require('./versions-diff')
const { ContentError, SHARED, same, readOr, readOne } = require('./versions-util')

// where answers are stored, both under sections.<section>.answers.<question>, and the unique id of each
const RESPONSE_COLLECTIONS = [
  { name: require('../guided-discovery/schema').COLLECTION, id: 'responseId' },
  { name: require('../assessments/schema').COLLECTION, id: 'submissionId' }
]
const CLOCK_SLACK_MS = 5 * 60 * 1000
const MAX_CHECKED = 200 // responses read per question and collection; with more, everything counts as answered

// The options named by a stored answer. guided-discovery/schema.js stores 'option', 'option:choice', 'option=Owner'
// or 'option:follow-up', and for a question that lists another one's options 'item:choice'. Keys have no : or =.
const optionsNamed = (answers) => new Set(answers.flat().map((v) => String(v).split(/[:=]/)[0]))

const READS = 25 // documents read at the same time, and the most changes looked for one by one before reading all again
const ROUNDS = 4

const metaOf = (doc) => ({ updatedAt: doc.updatedAt, updatedBy: doc.updatedBy, createdAt: doc.createdAt })

// The documents with these keys as they are now, as a Map key -> document, without those that don't exist.
async function readKeys (col, filterOf, keys, options) {
  const found = new Map()
  for (let i = 0; i < keys.length; i += READS) {
    const some = keys.slice(i, i + READS)
    const docs = await Promise.all(some.map((key) => readOne(col, filterOf(key), options)))
    docs.forEach((doc, n) => { if (doc) found.set(some[n], doc) })
  }
  return found
}

// Puts what readKeys found in place of what a list showed.
async function refresh (docs, col, filterOf, keys) {
  const now = await readKeys(col, filterOf, keys)
  keys.forEach((key) => (now.has(key) ? docs.set(key, now.get(key)) : docs.delete(key)))
}

/**
 * The question documents of an assessment as a Map by key, corrected as described at the top. It finds what this store
 * saved because that is in `expected`, and what was saved elsewhere because that is missing from the list, or
 * has a later updatedAt than everything in it. A change made elsewhere without a later updatedAt (by a script, also one
 * that set the time and then wrote late) is seen when the lists are up to date again. It isn't written over in the
 * meantime: each write requires the document's updatedAt to be the one that was read, so the publish is refused instead.
 */
async function currentQuestions (client, assessment, { expected, suspects = [] }) {
  const col = client.collection(questionBank.COLLECTION)
  const one = (questionId) => ({ assessment, questionId })
  for (let round = 0; round < ROUNDS; round += 1) {
    const list = await readOr([], () => col.find({ assessment }).limit(bank.MAX_QUESTIONS).toArray())
    const docs = new Map(list.map((d) => [d.questionId, d]))
    const latest = list.reduce((a, d) => (d.updatedAt > a ? d.updatedAt : a), '')
    const wanted = expected ? questions.unitsOf(expected) : null
    const differs = (key) => !docs.has(key) || !wanted.has(key) || !same(bank.cleanQuestion(docs.get(key)), wanted.get(key))
    const doubtful = wanted ? [...new Set([...docs.keys(), ...wanted.keys()])].filter(differs) : []
    const checked = new Set([...doubtful, ...suspects])
    await refresh(docs, col, one, [...checked])

    const missed = async () => (docs.size < bank.MAX_QUESTIONS && await readOne(col, { assessment, questionId: { $nin: [...docs.keys()] } })) ||
      readOne(col, { assessment, updatedAt: { $gt: latest }, questionId: { $nin: [...checked] } })
    let more = await missed()
    for (let n = 1; more && n <= 2 * READS; n += 1) {
      docs.set(more.questionId, more)
      checked.add(more.questionId)
      // so much was just written that the whole list is out of date
      if (n === READS) {
        await refresh(docs, col, one, [...docs.keys()])
        docs.forEach((doc, key) => checked.add(key))
      }
      more = await missed()
    }
    if (!more) return docs
  }
  throw new ContentError('busy', 'Many questions are being changed right now. Nothing was changed. Try again in a minute.')
}

const questionUnits = (docs) => new Map(docs.map((d) => [d.questionId, { value: bank.cleanQuestion(d), meta: metaOf(d) }]))

const questions = {
  label: 'questions',
  shared: false,
  collection: questionBank.COLLECTION,
  indexes: questionBank.INDEXES,
  // for answersTo; made here because only orgs with a history need it
  alsoIndexes: RESPONSE_COLLECTIONS.map(({ name }) => ({ collection: name, indexes: [{ spec: { assessment: 1, updatedAt: -1 }, options: {} }] })),
  async read (client, assessment, options = {}) {
    const docs = [...(await currentQuestions(client, assessment, options)).values()]
    return { content: bank.toContent(docs.map(bank.cleanQuestion)), units: questionUnits(docs) }
  },
  async readUnits (client, assessment, keys, { strict } = {}) {
    const col = client.collection(questionBank.COLLECTION)
    const docs = await readKeys(col, (questionId) => ({ assessment, questionId }), keys, { strict })
    if (strict && !docs.size && !await readOne(col, { assessment }, { strict })) throw Error('no questions could be read')
    return questionUnits([...docs.values()])
  },
  unitsOf: (content) => new Map(((content && content.questions) || []).map((q) => [q.questionId, q])),
  where: (assessment, key) => ({ assessment, questionId: key }),
  check: bank.checkQuestions,
  fallback: async () => null,
  diff: diffs.diffQuestions,
  warnings: bank.changeWarnings,
  forRestore: bank.forRestore,
  carryOver: bank.carryOver,
  newKeys: bank.newKeys,
  sameKey: bank.sameKey,
  sameThing: bank.sameThing,
  rekey: bank.rekey,
  async keepAnswered (client, assessment, changes, since) {
    const kept = new Map()
    for (const c of changes) {
      const added = bank.newKeys({ questions: [c.next] }, { questions: c.prev ? [c.prev] : [] })
      if (!added.length) continue
      if (!c.prev) {
        if (await isAnswered(client, assessment, c.next, since)) kept.set(c.key, { ...c.next, retired: true })
        continue
      }
      const answers = await answersTo(client, assessment, c.next, since)
      const listed = answers && await answersToItemsOf(client, assessment, c.next, since)
      const named = listed && optionsNamed([...answers, ...listed])
      const options = c.next.options.filter((o) => added.includes(`${c.key}/${o.id}`) && (!named || named.has(o.id)))
      if (options.length) kept.set(c.key, { ...c.prev, options: [...(c.prev.options || []), ...options] })
    }
    return kept
  }
}

// The answers to the questions that list this one's options as their items (itemsFrom), or null when that can't be found out.
async function answersToItemsOf (client, assessment, q, since) {
  const found = []
  try {
    const col = client.collection(questionBank.COLLECTION)
    const askers = await readOr([], () => col.find({ assessment, itemsFrom: q.questionId }).limit(bank.MAX_QUESTIONS).toArray())
    // those the list doesn't show yet; the ones it shows wrongly only make this keep more
    const missed = () => readOne(col, { assessment, itemsFrom: q.questionId, questionId: { $nin: askers.map((a) => a.questionId) } })
    for (let more = await missed(); more; more = await missed()) {
      if (askers.length >= bank.MAX_QUESTIONS) return null
      askers.push(more)
    }
    for (const asker of askers) {
      const answers = await answersTo(client, assessment, asker, since)
      if (!answers) return null
      found.push(...answers)
    }
    return found
  } catch (e) { return null }
}

// Finds the responses saved since a moment that have an answer to the question, from every audience that uses these questions.
function answeredSince (q, assessment, since) {
  const path = `sections.${q.section}.answers.${q.questionId}`
  const audiences = audiencesOf(assessment)
  const from = new Date(new Date(since).getTime() - CLOCK_SLACK_MS).toISOString()
  return { path, filter: { assessment: audiences.length > 1 ? { $in: audiences } : audiences[0], updatedAt: { $gte: from }, [path]: { $exists: true } } }
}

// Whether a question was answered since a moment; true when that can't be found out.
async function isAnswered (client, assessment, q, since) {
  const { filter } = answeredSince(q, assessment, since)
  try {
    for (const { name } of RESPONSE_COLLECTIONS) if (await readOne(client.collection(name), filter)) return true
    return false
  } catch (e) { return true }
}

// The answers to a question in responses saved since a moment, or null when that can't be found out. A list can miss
// a new or a changed response, and updatedAt doesn't tell: it is set before the write, so a slow request can be saved
// after one with a later time. So each response is read as it is now, also those the list doesn't show.
async function answersTo (client, assessment, q, since) {
  const { path, filter } = answeredSince(q, assessment, since)
  try {
    const found = []
    for (const { name, id } of RESPONSE_COLLECTIONS) {
      const col = client.collection(name)
      const list = await readOr([], () => col.find(filter).project({ [id]: 1 }).limit(MAX_CHECKED + 1).toArray())
      const ids = new Set(list.map((d) => d[id]))
      if (ids.size > MAX_CHECKED || ids.size < list.length || ids.has(undefined)) return null
      const docs = [...(await readKeys(col, (key) => ({ [id]: key }), [...ids])).values()]
      const missed = () => readOne(col, { ...filter, [id]: { $nin: [...ids] } })
      for (let more = await missed(); more; more = await missed()) {
        if (!more[id] || ids.has(more[id]) || ids.size >= MAX_CHECKED) return null
        ids.add(more[id])
        docs.push(more)
      }
      found.push(...docs.map((d) => path.split('.').reduce((o, k) => (o || {})[k], d)))
    }
    return found.filter((answer) => answer !== undefined)
  } catch (e) { return null }
}

// A document in app_settings, by exact key: an assessment's own, or the shared one the CJA assessments use without
// their own. The AI key's document is in the same collection and is never read.
function setting (base, label, contentOf, validate, diff) {
  const keyOf = (assessment) => settings.settingKey(base, assessment === SHARED ? '' : assessment)
  return {
    label,
    shared: false,
    sharedToo: true,
    collection: settings.SETTINGS_COLLECTION,
    indexes: settings.SETTINGS_INDEXES,
    async read (client, assessment) {
      const units = await this.readUnits(client, assessment)
      return { content: units.size ? units.get(base).value : null, units }
    },
    async readUnits (client, assessment, keys, { strict } = {}) {
      const doc = await readOne(client.collection(settings.SETTINGS_COLLECTION), { key: keyOf(assessment) }, { strict })
      return new Map(doc ? [[base, { value: contentOf(doc), meta: metaOf(doc) }]] : [])
    },
    unitsOf: (content) => new Map(content ? [[base, content]] : []),
    where: (assessment) => ({ key: keyOf(assessment) }),
    check (content) {
      if (content === null) return { content, errors: {} }
      const { errors, ...clean } = validate(content)
      return { content: clean, errors }
    },
    async fallback (client, assessment) {
      if (assessment === SHARED) return null
      const doc = await readOr(null, () => guide.findSetting(client.collection(settings.SETTINGS_COLLECTION), base, assessment))
      return doc ? { from: 'shared', content: contentOf(doc) } : null
    },
    diff
  }
}

const skill = setting(settings.SKILL_KEY, 'skill',
  (d) => ({ name: d.name || '', text: d.text || '', files: (d.files || []).map((f) => ({ path: f.path, text: f.text })) }),
  settings.validateSkill, diffs.diffSkill)

const template = setting(settings.TEMPLATE_KEY, 'template', (d) => ({ text: d.text || '' }), settings.validateTemplate, diffs.diffTemplate)

const MAX_PROMPTS = 500
const promptFilter = (promptId) => ({ promptId })
const promptContent = (d) => ({ promptId: d.promptId, name: d.name || '', text: d.text || '' })

const promptUnits = (docs) => new Map(docs.map((d) => [d.promptId, { value: promptContent(d), meta: metaOf(d) }]))

// The wrap-up uses the first saved prompt by name (guide.sharedPrompt). That one is the content here.
const prompt = {
  label: 'prompt',
  shared: true,
  collection: settings.PROMPTS_COLLECTION,
  indexes: settings.PROMPT_INDEXES,
  // There are only a few prompts and any of them can come first, so each is read again.
  async read (client) {
    const col = client.collection(settings.PROMPTS_COLLECTION)
    const list = await readOr([], () => col.find({}).limit(MAX_PROMPTS).toArray())
    const byId = new Map(list.map((d) => [d.promptId, d]))
    await refresh(byId, col, promptFilter, [...byId.keys()])
    while (byId.size < MAX_PROMPTS) {
      const more = await readOne(col, { promptId: { $nin: [...byId.keys()] } })
      if (!more) break
      byId.set(more.promptId, more)
    }
    const docs = [...byId.values()]
    const first = guide.sharedPrompt(docs)
    return {
      content: first ? promptContent(first) : null,
      units: promptUnits(docs),
      others: docs.filter((d) => d !== first).map((d) => ({ promptId: d.promptId, name: d.name || '' }))
    }
  },
  async readUnits (client, assessment, keys, { strict } = {}) {
    return promptUnits([...(await readKeys(client.collection(settings.PROMPTS_COLLECTION), promptFilter, keys, { strict })).values()])
  },
  unitsOf: (content) => new Map(content ? [[content.promptId, content]] : []),
  where: (assessment, key) => promptFilter(key),
  check (content, { live, restoring }) {
    const others = live.others || []
    if (content === null) {
      return { content, errors: others.length ? { prompt: `another saved prompt ("${others[0].name}") would be used instead; delete it first` } : {} }
    }
    const { errors, ...clean } = settings.validatePrompt(content)
    clean.promptId = (live.content && live.content.promptId) || clean.promptId || crypto.randomUUID()
    // an earlier prompt's words go into the prompt in use now, under its name when the old one wouldn't come first
    if (restoring && live.content && (content.promptId !== clean.promptId || guide.sharedPrompt([clean, ...others]) !== clean)) {
      clean.name = live.content.name
    }
    const first = guide.sharedPrompt([clean, ...others])
    if (!errors.name && first !== clean) errors.name = `the prompt whose name comes first alphabetically is the one used, and "${first.name}" would come before this name`
    return { content: clean, errors }
  },
  fallback: async () => ({ from: 'built-in', content: { promptId: '', name: 'Wrap-up guide', text: ai.WRAPUP_PROMPT } }),
  diff: diffs.diffPrompt,
  inUse: (read, content) => same(read.content, content)
}

// Two documents of an added assessment: its name and texts, and whether it is offline. They are kept apart so that taking it
// offline doesn't depend on a draft of its texts, and restoring old texts doesn't change whether it is online.
const inCatalog = (label, part, keyOf, contentOf, check, diff) => ({
  label,
  shared: false,
  collection: catalog.COLLECTION,
  indexes: catalog.INDEXES,
  async read (client, id) {
    const units = await this.readUnits(client, id)
    return { content: units.size ? units.get(part).value : null, units }
  },
  async readUnits (client, id, keys, { strict } = {}) {
    const doc = await readOne(client.collection(catalog.COLLECTION), { key: keyOf(id) }, { strict })
    return new Map(doc ? [[part, { value: contentOf(doc), meta: metaOf(doc) }]] : [])
  },
  unitsOf: (content) => new Map(content ? [[part, content]] : []),
  where: (id) => ({ key: keyOf(id), kind: part, assessmentId: id }),
  check,
  fallback: async () => null,
  diff
})

const assessment = inCatalog('name and texts of the assessment', 'about', catalog.aboutKey,
  (d) => ({ name: d.name, title: d.title, intro: d.intro || '', guideOutput: d.guideOutput }),
  (content) => {
    if (content === null) return { content, errors: { assessment: 'an assessment can\'t be deleted, only taken offline' } }
    const { errors, ...clean } = catalog.validateAssessment(content)
    return { content: clean, errors }
  }, diffs.diffAssessment)

const availability = inCatalog('availability of the assessment', 'availability', catalog.availabilityKey,
  (d) => ({ offline: d.offline === true }),
  (content) => ({ content: { offline: Boolean(content && content.offline === true) }, errors: {} }),
  (before, after) => {
    const offline = (c) => Boolean(c && c.offline)
    return { kind: 'availability', same: offline(before) === offline(after), summary: offline(after) ? 'Taken offline' : 'Online' }
  })

module.exports = { questions, skill, prompt, template, assessment, availability }
