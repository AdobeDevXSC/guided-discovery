// The kinds of content the history (lib/versions.js) can hold: one adapter each. To add a kind, add an adapter.
//
// An adapter reads and writes live content as units, one per live document, so a publish writes only the
// documents that change. It has:
//   label            what people call it
//   shared           true when every assessment uses the same one
//   sharedToo        true when there is also one without an assessment, a separate item with its own history
//   collection       the live collection, and its indexes
//   alsoIndexes      optional [{ collection, indexes }] for other collections it reads
//   read(client, assessment, { strict }) -> { content, units: Map key -> { value, meta }, others }
//                    content is the whole snapshot, or null when nothing is saved. strict: the content is known to
//                    exist, so finding no collection (or no questions at all) is a failed read
//   unitsOf(content) -> Map key -> value
//   where(assessment, key) -> the filter for one unit's document; the fields go in when it is inserted
//   check(content, { ref, live, restoring }) -> { content, errors, warnings? }: cleans and checks a snapshot.
//                    ref is the snapshot it started from; live is the result of read()
//   fallback(client, assessment) -> { from, content } used while nothing is saved, or null
//   diff(before, after), and optionally
//   warnings, forRestore, carryOver, newKeys, sameKey, rekey: see lib/versions-questions.js
//   keepAnswered(client, assessment, changes, since) -> Map key -> what must stay live when a publish is undone
//   inUse(read, content): whether content is what the assessments really use after a write
const crypto = require('crypto')
const settings = require('./settings')
const guide = require('./guide')
const ai = require('./ai')
const questionBank = require('./questions')
const bank = require('./versions-questions')
const diffs = require('./versions-diff')
const { SHARED, same, readOr, readOne } = require('./versions-util')

// where answers are stored, both under sections.<section>.answers.<question>
const RESPONSE_COLLECTIONS = [require('../guided-discovery/schema').COLLECTION, require('../assessments/schema').COLLECTION]
const CLOCK_SLACK_MS = 5 * 60 * 1000
const MAX_CHECKED = 1000 // responses read per collection; with more, everything counts as answered

// The options named by a stored answer. guided-discovery/schema.js stores 'option', 'option:choice', 'option=Owner'
// or 'option:follow-up', and for a question that lists another one's options 'item:choice'. Keys have no : or =.
const optionsNamed = (answers) => new Set(answers.flat().map((v) => String(v).split(/[:=]/)[0]))

const metaOf = (doc) => ({ updatedAt: doc.updatedAt, updatedBy: doc.updatedBy, createdAt: doc.createdAt })

const questions = {
  label: 'questions',
  shared: false,
  collection: questionBank.COLLECTION,
  indexes: questionBank.INDEXES,
  // for answersTo; made here because only orgs with a history need it
  alsoIndexes: RESPONSE_COLLECTIONS.map((collection) => ({ collection, indexes: [{ spec: { assessment: 1, updatedAt: -1 }, options: {} }] })),
  async read (client, assessment, { strict } = {}) {
    const docs = await readOr([], () => client.collection(questionBank.COLLECTION).find({ assessment }).limit(bank.MAX_QUESTIONS).toArray(), { strict })
    if (strict && !docs.length) throw Error('no questions could be read')
    return {
      content: bank.toContent(docs.map(bank.cleanQuestion)),
      units: new Map(docs.map((d) => [d.questionId, { value: bank.cleanQuestion(d), meta: metaOf(d) }]))
    }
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
  rekey: bank.rekey,
  async keepAnswered (client, assessment, changes, since) {
    const kept = new Map()
    for (const c of changes) {
      const added = bank.newKeys({ questions: [c.next] }, { questions: c.prev ? [c.prev] : [] })
      if (!added.length) continue
      const answers = await answersTo(client, assessment, c.next, since)
      if (!c.prev) {
        if (!answers || answers.length) kept.set(c.key, { ...c.next, retired: true })
        continue
      }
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
    const askers = await readOr([], () => client.collection(questionBank.COLLECTION).find({ assessment, itemsFrom: q.questionId }).limit(bank.MAX_QUESTIONS).toArray())
    for (const asker of askers) {
      const answers = await answersTo(client, assessment, asker, since)
      if (!answers) return null
      found.push(...answers)
    }
    return found
  } catch (e) { return null }
}

// The answers to a question in responses saved since a moment, or null when that can't be found out.
async function answersTo (client, assessment, q, since) {
  const path = `sections.${q.section}.answers.${q.questionId}`
  const from = new Date(new Date(since).getTime() - CLOCK_SLACK_MS).toISOString()
  try {
    const found = []
    for (const name of RESPONSE_COLLECTIONS) {
      const docs = await readOr([], () => client.collection(name).find({ assessment, updatedAt: { $gte: from }, [path]: { $exists: true } }).project({ [path]: 1 }).limit(MAX_CHECKED + 1).toArray())
      if (docs.length > MAX_CHECKED) return null
      found.push(...docs.map((d) => path.split('.').reduce((o, k) => (o || {})[k], d)))
    }
    return found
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
    async read (client, assessment, { strict } = {}) {
      const doc = await readOne(client.collection(settings.SETTINGS_COLLECTION), { key: keyOf(assessment) }, { strict })
      if (!doc) return { content: null, units: new Map() }
      const content = contentOf(doc)
      return { content, units: new Map([[base, { value: content, meta: metaOf(doc) }]]) }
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

const promptContent = (d) => ({ promptId: d.promptId, name: d.name || '', text: d.text || '' })

// The wrap-up uses the first saved prompt by name (guide.sharedPrompt). That one is the content here.
const prompt = {
  label: 'prompt',
  shared: true,
  collection: settings.PROMPTS_COLLECTION,
  indexes: settings.PROMPT_INDEXES,
  async read (client, assessment, { strict } = {}) {
    const docs = await readOr([], () => client.collection(settings.PROMPTS_COLLECTION).find({}).limit(500).toArray(), { strict })
    const first = guide.sharedPrompt(docs)
    return {
      content: first ? promptContent(first) : null,
      units: new Map(docs.map((d) => [d.promptId, { value: promptContent(d), meta: metaOf(d) }])),
      others: docs.filter((d) => d !== first).map((d) => ({ promptId: d.promptId, name: d.name || '' }))
    }
  },
  unitsOf: (content) => new Map(content ? [[content.promptId, content]] : []),
  where: (assessment, key) => ({ promptId: key }),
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

module.exports = { questions, skill, prompt, template }
