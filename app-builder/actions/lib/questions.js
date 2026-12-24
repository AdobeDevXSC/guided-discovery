// The question bank (collection assessment_questions): one document per question, edited in the
// admin viewer. The responses API validates answers and scores results against it.
//
// A question keeps the field names of the original section schema
// (guided-discovery-section) so validation and scoring read it unchanged:
//   { assessment, questionId, section, sectionTitle, sectionOrder, order,
//     title, help, display, required, options:[{id, label, ...}], choices, itemsFrom, ...,
//     retired?, createdAt, updatedAt, updatedBy }
// A question with `retired: true` is no longer asked: it is left out of what the pages are given
// (publicSections) but stays in the bank, so saved answers keep their labels and scores, and answers
// from pages that still show it are accepted.
const crypto = require('crypto')
const { questionSetOf } = require('./question-sets')

const COLLECTION = 'assessment_questions'
const INDEXES = [
  { spec: { assessment: 1, questionId: 1 }, options: { unique: true } },
  { spec: { assessment: 1, sectionOrder: 1, order: 1 }, options: {} }
]

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const RESERVED_SECTIONS = ['summary', 'overview']

// Answer types an editor can create; the rest exist only on seeded questions and are kept as-is.
const NEW_TYPES = {
  single: 'chips-single', // one option
  multiple: 'chips-multi', // any number of options
  text: 'text' // free text, one value up to 500 characters
}
const TYPE_OF_DISPLAY = {
  'cards-single': 'single',
  'chips-single': 'single',
  slider: 'single',
  'cards-multi': 'multiple',
  'chips-multi': 'multiple',
  swipe: 'multiple',
  inventory: 'multiple',
  text: 'text',
  sort: 'choice per option',
  'per-item': 'choice per item',
  'owner-cards': 'owner per option'
}

const str = (v) => (typeof v === 'string' ? v.trim() : '')

// Sections per assessment, rebuilt from the bank at most every 30 seconds per warm container.
const TTL_MS = 30 * 1000
const cache = new Map()
function forget (assessment) { cache.delete(assessment); cache.delete(questionSetOf(assessment)) }

/** Map sectionId -> { data: { sectionId, eyebrow, questions:[{ id, ... }] } } in page order, from stored questions. */
function sectionsFrom (docs) {
  const sections = new Map()
  for (const d of [...docs].sort((a, b) => (a.sectionOrder - b.sectionOrder) || (a.order - b.order))) {
    if (!sections.has(d.section)) sections.set(d.section, { data: { sectionId: d.section, eyebrow: d.sectionTitle, questions: [] } })
    sections.get(d.section).data.questions.push(asQuestion(d))
  }
  return sections
}

/** The same for the live questions an assessment uses (see question-sets.js), with a `hash` of each section. */
const sectionsOf = (client, key) => storedSectionsOf(client, questionSetOf(key))

/** The same for the set stored under exactly this key, even when no assessment uses it any more. */
async function storedSectionsOf (client, assessment) {
  const hit = cache.get(assessment)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.sections
  const docs = await client.collection(COLLECTION).find({ assessment }).limit(1000).toArray()
  const out = new Map()
  for (const [id, { data }] of sectionsFrom(docs)) {
    const hash = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16)
    out.set(id, { data, hash })
  }
  cache.set(assessment, { at: Date.now(), sections: out })
  return out
}

// The stored document in section-schema shape (id instead of questionId, bookkeeping dropped).
function asQuestion (d) {
  const {
    _id, assessment, questionId, section, sectionTitle, sectionOrder, order, createdAt, updatedAt, updatedBy, retired, ...rest
  } = d
  return { id: questionId, ...rest, ...(retired === true ? { retired: true } : {}) }
}

/**
 * What a caller needs to show the questions and post answers (public, no bookkeeping). Retired
 * questions are left out, and so is a section with nothing else in it.
 */
function publicSections (sections) {
  const asked = [...sections.values()].map(({ data }) => ({ ...data, questions: data.questions.filter((q) => !q.retired) }))
  return asked.filter((data) => data.questions.length).map((data) => ({
    section: data.sectionId,
    title: data.eyebrow || data.sectionId,
    questions: data.questions.map((q) => ({
      question: q.id,
      text: q.title || '',
      ...(q.help ? { help: q.help } : {}),
      type: TYPE_OF_DISPLAY[q.display] || q.display,
      display: q.display,
      required: Boolean(q.required),
      options: (q.options || []).map((o) => ({ key: o.id, label: o.label })),
      ...(q.choices ? { choices: q.choices.map((c) => ({ key: c.id, label: c.label })) } : {}),
      ...(q.itemsFrom ? { itemsFrom: q.itemsFrom } : {})
    }))
  }))
}

/**
 * Checks an editor's create/update. Keys (question, section, options) are fixed once saved:
 * existing options can be relabelled but not removed, and the answer type can't change.
 * Returns { doc, errors } where doc holds the fields to store.
 */
function validateEdit (input, existing, now, user) {
  const errors = {}
  const q = input && typeof input === 'object' ? input : {}
  const questionId = existing ? existing.questionId : str(q.questionId)
  if (!existing && !ID_RE.test(questionId)) errors.questionId = 'use lowercase letters, numbers and hyphens'
  const section = existing ? existing.section : str(q.section)
  if (!existing && (!ID_RE.test(section) || RESERVED_SECTIONS.includes(section))) errors.section = 'invalid section key'
  const title = str(q.title)
  if (!title) errors.title = 'required'
  else if (title.length > 500) errors.title = 'at most 500 characters'
  const help = str(q.help)
  if (help.length > 1000) errors.help = 'at most 1000 characters'
  const sectionTitle = str(q.sectionTitle) || (existing && existing.sectionTitle) || ''
  if (sectionTitle.length > 120) errors.sectionTitle = 'at most 120 characters'

  let display = existing ? existing.display : NEW_TYPES[q.type]
  if (!existing && !display) errors.type = `type must be ${Object.keys(NEW_TYPES).join(', ')}`
  if (existing && q.type && TYPE_OF_DISPLAY[existing.display] !== q.type) errors.type = 'the answer type of a saved question cannot change'
  display = display || 'chips-single'

  const given = Array.isArray(q.options) ? q.options : []
  const before = existing ? existing.options || [] : []
  const seen = new Set()
  const options = []
  given.forEach((o, i) => {
    const id = str(o && (o.key || o.id))
    const label = str(o && o.label)
    if (!ID_RE.test(id)) { errors[`options.${i}.key`] = 'use lowercase letters, numbers and hyphens'; return }
    if (seen.has(id)) { errors[`options.${i}.key`] = 'duplicate key'; return }
    if (!label) { errors[`options.${i}.label`] = 'required'; return }
    if (label.length > 200) { errors[`options.${i}.label`] = 'at most 200 characters'; return }
    seen.add(id)
    const prior = before.find((b) => b.id === id)
    options.push({ ...(prior || {}), id, label }) // keep seeded extras (capabilities, bucket, ...)
  })
  const removed = before.filter((b) => !seen.has(b.id)).map((b) => b.id)
  if (removed.length) errors.options = `saved options cannot be removed: ${removed.join(', ')}`
  if (display !== 'text' && display !== 'per-item' && !options.length) errors.options = 'add at least one option'
  if (display === 'text' && options.length) errors.options = 'free-text questions have no options'

  const doc = {
    questionId,
    section,
    sectionTitle,
    title,
    help,
    display,
    required: q.required === true,
    options,
    updatedAt: now,
    updatedBy: user || ''
  }
  if (!existing) doc.createdAt = now
  return { doc, errors }
}

/** A key as words, for an answer whose option is no longer in the bank: "data-is-siloed" is "Data is siloed". */
const wordsOf = (key) => {
  const words = String(key).replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

// One stored value with its labels: option keys, "item:choice", "option=owner" and free text.
function labelValue (q, value, questionsOfSection) {
  const label = (list, id) => ((list || []).find((o) => o.id === id) || {}).label || wordsOf(id)
  if (!q) return { value }
  if (q.display === 'text') return { value, label: value }
  const owner = /^([a-z0-9][a-z0-9-]*)=(.*)$/.exec(value)
  if (owner) return { value, option: owner[1], optionLabel: label(q.options, owner[1]), text: owner[2] }
  const pair = /^([a-z0-9][a-z0-9-]*):([a-z0-9][a-z0-9-]*)$/.exec(value)
  if (pair) {
    // per-item answers are about the options of the itemsFrom question
    const items = q.itemsFrom ? ((questionsOfSection.find((x) => x.id === q.itemsFrom) || {}).options) : q.options
    if (pair[2] === 'follow-up') return { value, option: pair[1], optionLabel: label(items, pair[1]), followUp: true }
    return { value, option: pair[1], optionLabel: label(items, pair[1]), choice: pair[2], choiceLabel: label(q.choices, pair[2]) }
  }
  return { value, label: label(q.options, value) }
}

/**
 * The options of an answered question that weren't picked, as [{ value, label }] in page order:
 * for a per-item question, the items picked in its itemsFrom question that got no answer; for a
 * sort or owner question, the options not sorted or given no owner. Empty when the question is
 * unanswered or free text.
 */
function notSelected (q, raw, questionsOfSection, sectionAnswers) {
  if (!q || !raw || !raw.length || q.display === 'text') return []
  let options = q.options || []
  if (q.itemsFrom) {
    const source = (questionsOfSection || []).find((x) => x.id === q.itemsFrom)
    const picked = new Set((sectionAnswers || {})[q.itemsFrom] || [])
    options = ((source && source.options) || []).filter((o) => picked.has(o.id))
  }
  const answered = new Set(raw.map((v) => String(v).split(/[:=]/)[0]))
  return options.filter((o) => !answered.has(o.id)).map((o) => ({ value: o.id, label: o.label }))
}

/**
 * One response's answers laid out against the whole bank: every section and question in page order,
 * with its labelled values (empty when unanswered), plus answers to questions no longer in the bank.
 * A retired question is marked `retired: true`.
 */
function answerSheet (sections, responseSections) {
  const out = []
  for (const [sectionId, { data }] of sections) {
    const given = ((responseSections || {})[sectionId] || {}).answers || {}
    out.push({
      section: sectionId,
      title: data.eyebrow || sectionId,
      savedAt: ((responseSections || {})[sectionId] || {}).savedAt || null,
      questions: data.questions.map((q) => ({
        question: q.id,
        text: q.title || '',
        help: q.help || '',
        type: TYPE_OF_DISPLAY[q.display] || q.display,
        values: (given[q.id] || []).map((v) => labelValue(q, v, data.questions)),
        notSelected: notSelected(q, given[q.id], data.questions, given),
        ...(q.retired ? { retired: true } : {})
      }))
    })
  }
  // answers saved for sections or questions the bank doesn't have (kept, shown as-is)
  for (const [sectionId, entry] of Object.entries(responseSections || {})) {
    const known = sections.get(sectionId)
    const extra = Object.entries(entry.answers || {})
      .filter(([qid]) => !known || !known.data.questions.some((q) => q.id === qid))
      .map(([qid, values]) => ({ question: qid, text: '', help: '', type: '', values: values.map((v) => ({ value: v })), notSelected: [] }))
    if (extra.length) out.push({ section: sectionId, title: sectionId, savedAt: entry.savedAt || null, questions: extra, unknown: true })
  }
  return out
}

/** A labelled value as plain text, e.g. "Consent & Identity Governance: Gap for us". */
function valueText (v) {
  if (v.followUp) return `${v.optionLabel || v.option}: needs a follow-up`
  if (v.choice) return `${v.optionLabel || v.option}: ${v.choiceLabel || v.choice}`
  if (v.text !== undefined) return `${v.optionLabel || v.option}: ${v.text}`
  return v.label || v.value
}

module.exports = {
  COLLECTION, INDEXES, ID_RE, RESERVED_SECTIONS, NEW_TYPES, TYPE_OF_DISPLAY, sectionsFrom, sectionsOf, storedSectionsOf, publicSections, validateEdit, forget, asQuestion,
  labelValue, notSelected, answerSheet, valueText
}
