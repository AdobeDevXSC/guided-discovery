// Editing a questions snapshot, { questions: [{ questionId, section, sectionTitle, sectionOrder, order,
// title, help, display, required, options, retired?, ... }] }, without a database. The content tools
// and the spreadsheet import change a draft with these helpers; lib/versions.js uses the checks.
//
// Every helper returns { content, errors, warnings }: a new snapshot (the given one is never changed),
// errors by field ({} when it worked; content is then unchanged), and warnings
// [{ code, question, option?, message }] that don't stop the change.
//
// Fixed once saved: a question's key, section and answer type, and an option's key. Responses are stored
// under them. Questions are retired and options relabelled; neither is ever removed.
const questionBank = require('./questions')
const SCORING = require('./scoring-rules')
const { same, clone } = require('./versions-util')
const { inPageOrder } = require('./versions-diff')

const { ID_RE, RESERVED_SECTIONS, NEW_TYPES, TYPE_OF_DISPLAY } = questionBank
const MAX_QUESTIONS = 1000 // the bank is read with this limit everywhere
const KEY_CHARS = 50
const TYPE_OF_NEW_DISPLAY = Object.fromEntries(Object.entries(NEW_TYPES).map(([type, display]) => [display, type]))
// what a layout that can't be copied looks like, for people
const LAYOUTS = {
  'cards-single': 'the answers are cards',
  'cards-multi': 'the answers are cards',
  slider: 'the answer is given with a slider',
  swipe: 'the answers are cards to swipe',
  inventory: 'the answers are a list to tick off',
  sort: 'the answers are sorted into groups',
  'per-item': 'there is an answer for each item in a list',
  'owner-cards': 'an owner is chosen for each card'
}
const BOOKKEEPING = ['_id', 'assessment', 'createdAt', 'updatedAt', 'updatedBy']
const EDITABLE = ['title', 'help', 'sectionTitle', 'required', 'options', 'order', 'sectionOrder', 'retired']
const FIXED = ['questionId', 'section', 'display']

const str = (v) => (typeof v === 'string' ? v.trim() : '')
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const name = (q) => `"${String(q.title || q.questionId).slice(0, 80)}"`
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

/** A stored question as it is kept in a snapshot: no bookkeeping, and `retired` only when true. */
function cleanQuestion (doc) {
  const q = clone(doc)
  BOOKKEEPING.forEach((f) => { delete q[f] })
  if (q.retired !== true) delete q.retired
  return q
}

const toContent = (list) => ({ questions: inPageOrder(list) })

/* ---- keys ---- */

const slug = (text, fallback) => {
  const plain = String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const cut = plain.length > KEY_CHARS ? plain.slice(0, KEY_CHARS + 1).replace(/-[^-]*$/, '').slice(0, KEY_CHARS) : plain
  return cut || fallback
}

/** A new key made from a title or label, not in `taken` (anything with has()). */
function makeKey (text, taken, fallback = 'question') {
  const base = slug(text, fallback)
  let key = base
  for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`
  return key
}

/* ---- scoring ---- */

/**
 * How the assessment's scoring uses a question: { question: bool, options: Set of option keys, reasons: [text] }.
 * Readiness counts the options of one question; an option or choice can unlock capabilities; an upgrade compares
 * the picks of two questions; the aem-sites signals name exact answers (see lib/scoring.js).
 */
function scoringUse (assessment, q, all) {
  const rules = SCORING[assessment]
  const use = { question: false, options: new Set(), reasons: [], ordered: false }
  if (!rules) return use
  const mark = (reason) => { use.question = true; if (!use.reasons.includes(reason)) use.reasons.push(reason) }
  if (rules.model === 'signals') {
    for (const c of rules.capabilities || []) {
      for (const ref of c.any || []) {
        if (ref.section === q.section && ref.question === q.questionId) { mark('recommendations'); use.options.add(ref.option) }
      }
    }
    return use
  }
  const options = q.options || []
  if (rules.readinessFrom === `${q.section}.${q.questionId}`) {
    mark('the readiness score')
    options.forEach((o) => use.options.add(o.id))
    use.counted = true
  }
  if (!(rules.sections || []).includes(q.section)) return use
  options.filter((o) => (o.capabilities || []).length).forEach((o) => { mark('recommendations'); use.options.add(o.id) })
  if ((q.choices || []).some((c) => (c.capabilities || []).length)) mark('recommendations')
  const upgrades = (x) => x.section === q.section && x.upgradeFrom && (x.upgradeCapabilities || []).length
  if (all.some((x) => upgrades(x) && (x.questionId === q.questionId || x.upgradeFrom === q.questionId))) {
    mark('recommendations')
    options.forEach((o) => use.options.add(o.id))
    use.ordered = true
  }
  return use
}

const LINKS = {
  itemsFrom: 'lists the items picked in it',
  filterByQuestion: 'is filtered by its answer',
  differentFrom: 'is compared with its answer',
  upgradeFrom: 'is compared with its answer'
}

/** Warnings about what a change from one snapshot to another does to scoring and to linked questions. */
function changeWarnings (assessment, before, after) {
  const old = new Map(((before && before.questions) || []).map((q) => [q.questionId, q]))
  const list = (after && after.questions) || []
  const out = []
  const warn = (code, q, message, option) => out.push({ code, question: q.questionId, ...(option ? { option } : {}), message })
  for (const q of list) {
    const was = old.get(q.questionId)
    if (!was) continue
    const use = scoringUse(assessment, was, [...old.values()])
    const reasons = use.reasons.join(' and ')
    if (use.question) {
      if (q.retired && !was.retired) warn('scoring-retired', q, `${name(was)} is used for ${reasons}. New responses won’t have an answer to it, so their results will change.`)
      if (q.title !== was.title) warn('scoring-reworded', q, `${name(was)} is used for ${reasons}. The score still reads its answers the same way, so keep the meaning the same.`)
      const labels = new Map((was.options || []).map((o) => [o.id, o.label]))
      for (const o of q.options || []) {
        if (use.options.has(o.id) && labels.has(o.id) && labels.get(o.id) !== o.label) {
          warn('scoring-option-reworded', q, `The option "${labels.get(o.id)}" of ${name(was)} is used for ${reasons}. Keep its meaning the same.`, o.id)
        }
      }
      const added = (q.options || []).filter((o) => !labels.has(o.id))
      if (use.counted && added.length) warn('scoring-options-added', q, `The readiness score is the share of options picked in ${name(was)}, so adding options lowers it for the same answers.`)
      const order = (x) => (x.options || []).map((o) => o.id).filter((id) => labels.has(id))
      if (use.ordered && (added.length || !same(order(q), order(was)))) warn('scoring-options-order', q, `Recommendations depend on the order of the options of ${name(was)}, from first to last.`)
    }
    if (q.retired && !was.retired) {
      for (const other of list.filter((x) => !x.retired && x.section === q.section && x.questionId !== q.questionId)) {
        const link = Object.keys(LINKS).find((f) => other[f] === q.questionId)
        if (link) warn('linked-question', q, `${name(other)} ${LINKS[link]}, so check whether it should be retired too.`)
      }
      if (!list.some((x) => x.section === q.section && !x.retired)) warn('empty-section', q, `The section "${q.sectionTitle || q.section}" has no questions left in use, so it won’t be shown.`)
    }
  }
  return out
}

/* ---- checking a whole snapshot ---- */

/**
 * Checks a snapshot against `ref`, the snapshot it started from (or null). Returns { content, errors }, with errors
 * keyed 'questions.<key>.<field>'. A question equal to its counterpart in `ref` is not checked again, so older
 * questions that don't meet today's rules don't block other changes. Settings an editor can't see (scoring links,
 * layout) are filled in when missing and refused when different. With `restoring`, those settings and texts
 * come from the older version as they were, and only keys, sections, answer types and options are checked.
 */
function checkQuestions (input, { ref, restoring } = {}) {
  const errors = {}
  if (!isObj(input) || !Array.isArray(input.questions)) return { content: null, errors: { questions: 'a list of questions is required' } }
  if (input.questions.length > MAX_QUESTIONS) return { content: null, errors: { questions: `at most ${MAX_QUESTIONS} questions, retired ones included` } }
  const known = new Map(((ref && ref.questions) || []).map((q) => [q.questionId, q]))
  const seen = new Set()
  const out = []

  input.questions.forEach((raw, i) => {
    if (!isObj(raw)) { errors[`questions.${i}`] = 'must be a question'; return }
    const key = str(raw.questionId)
    const fail = (field, message) => { errors[`questions.${key || i}.${field}`] = message }
    if (seen.has(key)) { fail('questionId', 'this key is used twice'); return }
    seen.add(key)
    const was = known.get(key)
    const given = cleanQuestion({ ...raw, questionId: key })
    if (given.retired === undefined && raw.retired !== undefined && raw.retired !== false && raw.retired !== null) fail('retired', 'must be true or false')
    for (const f of ['order', 'sectionOrder']) {
      const value = was && !has(given, f) ? was[f] : given[f]
      if ((!Number.isInteger(value) || value < 0) && !(was && same(value, was[f]))) fail(f, 'must be a whole number from 0')
    }
    if (was) {
      if (has(given, 'section') && given.section !== was.section) fail('section', 'a saved question can’t move to another section')
      if (has(given, 'display') && given.display !== was.display) fail('display', 'the answer type of a saved question can’t change')
    }
    if (restoring) {
      const left = new Set((given.options || []).map((o) => o.id))
      if (was && (was.options || []).some((o) => !left.has(o.id))) fail('options', 'saved options can’t be removed')
      out.push(given)
      return
    }
    if (!was) {
      out.push(checkNew(given, fail))
      return
    }
    const { retired, ...rest } = was
    const merged = { ...clone(rest), ...given }
    if (same(merged, was)) { out.push(merged); return }
    for (const f of Object.keys(given)) {
      if (!EDITABLE.includes(f) && !FIXED.includes(f) && !same(given[f], was[f])) fail(f, 'this setting can’t be changed here')
    }
    const { doc, errors: found } = questionBank.validateEdit(merged, was, '', '')
    Object.entries(found).forEach(([f, message]) => fail(f, message))
    for (const f of ['title', 'help', 'sectionTitle', 'required', 'options']) {
      // the check turns a missing value into '' or false; that isn't a change
      if (has(merged, f) || !same(doc[f], { help: '', required: false, sectionTitle: '', options: [] }[f])) merged[f] = doc[f]
    }
    out.push(merged)
  })

  for (const q of known.values()) {
    if (!seen.has(q.questionId)) errors[`questions.${q.questionId}`] = 'a saved question can’t be removed; retire it instead'
  }
  if (!Object.keys(errors).length && !out.some((q) => !q.retired)) errors.questions = 'at least one question must stay in use'
  return { content: toContent(out), errors }
}

function checkNew (q, fail) {
  const type = TYPE_OF_NEW_DISPLAY[q.display]
  if (!type) fail('display', `a new question can be ${Object.values(NEW_TYPES).join(', ')}`)
  const { doc, errors } = questionBank.validateEdit({ ...q, type: type || 'single' }, null, '', '')
  Object.entries(errors).forEach(([f, message]) => fail(f, message))
  if (!doc.sectionTitle) fail('sectionTitle', 'required for a new question')
  const extra = Object.keys(q).filter((f) => !EDITABLE.includes(f) && !FIXED.includes(f))
  extra.forEach((f) => fail(f, 'this setting can’t be added to a new question'))
  return { ...cleanQuestion(doc), order: q.order, sectionOrder: q.sectionOrder, ...(q.retired ? { retired: true } : {}) }
}

// Options (or choices) of `list`, then the ones only `current` has, which stay with their labels.
const withLater = (list, current) => {
  const have = new Set((list || []).map((o) => o.id))
  return [...(list || []), ...(current || []).filter((o) => !have.has(o.id))]
}
const union = (q, live) => ({
  ...q,
  ...(q.options || live.options ? { options: withLater(q.options, live.options) } : {}),
  ...(q.choices || live.choices ? { choices: withLater(q.choices, live.choices) } : {})
})

/** An older snapshot made fit to replace `live`: later questions are retired and later options kept. */
function forRestore (old, live) {
  const now = new Map(live.questions.map((q) => [q.questionId, q]))
  const had = new Set(old.questions.map((q) => q.questionId))
  const back = old.questions.map((q) => (now.has(q.questionId) ? union(q, now.get(q.questionId)) : q))
  const later = live.questions.filter((q) => !had.has(q.questionId))
  return {
    content: clone(toContent([...back, ...later.map((q) => ({ ...q, retired: true }))])),
    warnings: later.filter((q) => !q.retired).map((q) => ({
      code: 'retired-by-restore', question: q.questionId, message: `${name(q)} was added after this version, so it is retired. Its answers are kept.`
    }))
  }
}

/* ---- keys that were used before ---- */

// Keys are written as '<question>' and '<question>/<option>'.
const optionKey = (q, o) => `${q.questionId}/${o.id}`
const listOf = (content) => (Array.isArray((content || {}).questions) ? content.questions.filter(isObj) : [])
const optionsOf = (q) => (Array.isArray((q || {}).options) ? q.options.filter(isObj) : [])
const byKey = (content) => new Map(listOf(content).map((q) => [q.questionId, q]))

/** The question and option keys `content` has and `before` doesn't. */
function newKeys (content, before) {
  const old = byKey(before)
  return listOf(content).flatMap((q) => {
    const was = old.get(q.questionId)
    const had = new Set(optionsOf(was).map((o) => o.id))
    return [...(was ? [] : [q.questionId]), ...optionsOf(q).filter((o) => !had.has(o.id)).map((o) => optionKey(q, o))]
  })
}

/** Whether a key stands for the same thing in two snapshots: an equal question (place and retired aside), or an equal label. */
function sameKey (key, a, b) {
  const [id, option] = key.split('/')
  const [x, y] = [byKey(a).get(id), byKey(b).get(id)]
  if (!x || !y) return false
  if (option !== undefined) {
    const label = (q) => str((optionsOf(q).find((o) => o.id === option) || {}).label).toLowerCase()
    return label(x) === label(y)
  }
  const core = ({ order, sectionOrder, sectionTitle, retired, ...rest }) => rest
  return same(core(x), core(y))
}

/** The same for wording that may have changed: a question with this key in the same section and of the same type. */
function sameThing (key, a, b) {
  const [x, y] = [byKey(a).get(key.split('/')[0]), byKey(b).get(key.split('/')[0])]
  return Boolean(x && y) && x.section === y.section && x.display === y.display
}

/** Gives the questions and options in `clash` (a Set of keys) new keys that aren't in `taken`. Returns { content, warnings }. */
function rekey (content, clash, taken) {
  const used = new Set([...taken, ...newKeys(content, null)])
  const warnings = []
  const questions = listOf(content).map((q) => {
    if (clash.has(q.questionId)) {
      const questionId = makeKey(q.title, used)
      used.add(questionId)
      warnings.push({ code: 'new-key', question: questionId, message: `${name(q)} got the key "${questionId}", because "${q.questionId}" was already used for another question.` })
      return { ...q, questionId }
    }
    if (!optionsOf(q).some((o) => clash.has(optionKey(q, o)))) return q
    return {
      ...q,
      options: q.options.map((o) => {
        if (!isObj(o) || !clash.has(optionKey(q, o))) return o
        const id = makeKey(o.label, { has: (k) => used.has(`${q.questionId}/${k}`) }, 'option')
        used.add(`${q.questionId}/${id}`)
        warnings.push({ code: 'new-key', question: q.questionId, option: id, message: `The option "${o.label}" of ${name(q)} got the key "${id}", because "${o.id}" was already used for another option.` })
        return { ...o, id }
      })
    }
  })
  return { content: { ...content, questions }, warnings }
}

/**
 * A draft made fit to publish over a `live` it didn't start from: what it doesn't know about is kept as it is.
 * `base` is what the draft started from. A question or option that isn't in it, but whose key is in both, was added
 * twice independently: the draft's gets a new key, unless the two are equal. `taken` has more keys not to use.
 */
function carryOver (draft, live, base, taken = []) {
  const inLive = new Set(newKeys(live, null))
  const clash = new Set(base ? newKeys(draft, base).filter((k) => inLive.has(k) && !sameKey(k, draft, live)) : [])
  const { content, warnings } = clash.size ? rekey(draft, clash, [...taken, ...inLive]) : { content: draft, warnings: [] }
  const given = listOf(content)
  const now = byKey(live)
  const had = new Set(given.map((q) => q.questionId))
  const merged = given.map((q) => {
    const current = now.get(q.questionId)
    if (!current) return q
    const settings = Object.fromEntries(Object.entries(current).filter(([f]) => !EDITABLE.includes(f)))
    const edits = Object.fromEntries(Object.entries(q).filter(([f]) => EDITABLE.includes(f) || FIXED.includes(f)))
    return { ...settings, ...edits, ...(Array.isArray(edits.options) ? { options: withLater(edits.options, current.options) } : {}) }
  })
  const later = live.questions.filter((q) => !had.has(q.questionId))
  return {
    content: { questions: [...merged, ...clone(later)] },
    warnings: [...warnings, ...later.map((q) => ({ code: 'kept-from-live', question: q.questionId, message: `${name(q)} was added after the draft began and is kept as it is.` }))]
  }
}

/* ---- the helpers ---- */

const read = (content) => (((content || {}).questions) || []).map(clone)
const failed = (content, errors) => ({ content, errors, warnings: [] })
const done = (assessment, before, list, more = []) => {
  const content = toContent(list)
  return { content, errors: {}, warnings: [...more, ...changeWarnings(assessment, before, content)] }
}
const find = (list, id) => list.find((q) => q.questionId === id)
const NOT_FOUND = { questionId: 'there is no question with this key' }

// Gives `list` (in its new sequence) order numbers. The numbers in use are kept when they can be, so only the
// items that really move change, and the gaps left for questions from other files stay.
function renumber (list, field) {
  const used = list.map((q) => q[field]).sort((a, b) => a - b)
  const distinct = used.every((n, i) => Number.isInteger(n) && (i === 0 || n > used[i - 1]))
  return list.map((q, i) => ({ ...q, [field]: distinct ? used[i] : i }))
}

// Options given as labels or { key?, label }: a known key or label keeps its key, anything else gets a new one.
function keyedOptions (given, before) {
  const old = before || []
  const claimed = new Set(given.map((o) => (isObj(o) ? str(o.key || o.id) : '')).filter(Boolean))
  const taken = new Set([...old.map((o) => o.id), ...claimed])
  return given.map((o) => {
    const label = isObj(o) ? str(o.label) : str(o)
    const key = isObj(o) ? str(o.key || o.id) : ''
    if (key) return { id: key, label }
    const match = old.find((x) => !claimed.has(x.id) && String(x.label || '').toLowerCase() === label.toLowerCase())
    const id = match ? match.id : makeKey(label, taken, 'option')
    claimed.add(id)
    taken.add(id)
    return { id, label }
  })
}

const titleOf = (inSection, section) => (inSection.find((q) => q.sectionTitle) || {}).sectionTitle || section

/**
 * The { sectionOrder, order } of a new question: last in its section, or first in a new section after the others.
 * Where stored questions have no numbers, counts stand in for them.
 */
function nextPlace (list, section) {
  const after = (numbers, count) => {
    const known = numbers.filter(Number.isFinite)
    return known.length ? Math.floor(Math.max(...known)) + 1 : count
  }
  const inSection = inPageOrder(list.filter((q) => q.section === section))
  const sections = [...new Set(inPageOrder(list).map((q) => q.section))]
  if (!inSection.length) return { sectionOrder: after(list.map((q) => q.sectionOrder), sections.length), order: 0 }
  const known = inSection.map((q) => q.sectionOrder).find(Number.isFinite)
  return {
    sectionOrder: known === undefined ? sections.indexOf(section) : Math.max(0, Math.floor(known)),
    order: Math.max(0, after(inSection.map((q) => q.order), inSection.length))
  }
}

// Where a question goes: an existing section by key or title, or a new one after the others.
function placeIn (list, { section, sectionTitle }) {
  const key = str(section)
  const title = str(sectionTitle)
  const found = list.find((q) => q.section === key) ||
    (!key && title && list.find((q) => String(q.sectionTitle || '').toLowerCase() === title.toLowerCase()))
  if (found) {
    const inSection = inPageOrder(list.filter((q) => q.section === found.section))
    return {
      section: found.section,
      sectionTitle: inSection[0].sectionTitle || title || titleOf(inSection, found.section),
      ...nextPlace(list, found.section)
    }
  }
  const taken = new Set([...list.map((q) => q.section), ...RESERVED_SECTIONS])
  return {
    section: key || makeKey(title, taken, 'section'),
    sectionTitle: title,
    ...nextPlace(list, key)
  }
}

/**
 * Adds a question. `input`: { title, type: 'single' | 'multiple' | 'text', help?, required?, options?: [label or { key?, label }],
 * section (key) or sectionTitle (an existing or a new section), position? (from 1, otherwise last), questionId? }.
 * Keys that aren't given are made from the title and labels. The result also has `questionId`.
 * `reserved` lists more keys that must not be used.
 */
function addQuestion (content, input, { assessment, reserved = [] } = {}) {
  const list = read(content)
  const q = isObj(input) ? input : {}
  const taken = new Set([...list.map((x) => x.questionId), ...reserved])
  const errors = {}
  const given = str(q.questionId)
  if (given && taken.has(given)) errors.questionId = 'this key is already used'
  if (!str(q.section) && !str(q.sectionTitle)) errors.section = 'say which section it goes in'
  if (list.length >= MAX_QUESTIONS) errors.questions = `at most ${MAX_QUESTIONS} questions, retired ones included`
  const place = placeIn(list, q)
  const questionId = given || makeKey(q.title, taken)
  const options = keyedOptions(Array.isArray(q.options) ? q.options : [], [])
  const { doc, errors: found } = questionBank.validateEdit({ ...q, ...place, questionId, options }, null, '', '')
  Object.assign(errors, found, errors)
  if (!place.sectionTitle) errors.sectionTitle = errors.sectionTitle || 'required for a new section'
  if (q.position !== undefined && !(Number.isInteger(q.position) && q.position >= 1)) errors.position = 'must be a whole number from 1'
  if (Object.keys(errors).length) return failed(content, errors)
  const added = [...list, { ...cleanQuestion(doc), ...place }]
  const placed = q.position === undefined ? added : moveQuestion(added, questionId, q.position)
  return { ...done(assessment, content, placed), questionId }
}

/**
 * Changes a question. `changes` may have title, help, required, options and sectionTitle (which renames the section
 * for all its questions). `options` is the full list: every saved option must be in it, in the order to show.
 */
function updateQuestion (content, questionId, changes, { assessment } = {}) {
  const list = read(content)
  const was = find(list, questionId)
  if (!was) return failed(content, NOT_FOUND)
  const c = isObj(changes) ? changes : {}
  const errors = {}
  for (const f of Object.keys(c)) {
    if (f === 'type') continue // checked by validateEdit
    if (FIXED.includes(f) && c[f] === was[f]) continue
    if (!['title', 'help', 'required', 'options', 'sectionTitle'].includes(f)) errors[f] = FIXED.includes(f) ? 'can’t be changed once saved' : 'can’t be changed here'
  }
  if (has(c, 'sectionTitle') && !str(c.sectionTitle)) errors.sectionTitle = 'required'
  if (has(c, 'options') && !Array.isArray(c.options)) errors.options = 'must be a list'
  const next = { ...was, ...c }
  if (Array.isArray(c.options)) next.options = keyedOptions(c.options, was.options)
  const { doc, errors: found } = questionBank.validateEdit(next, was, '', '')
  Object.assign(errors, found, errors)
  if (Object.keys(errors).length) return failed(content, errors)
  const changed = { ...was }
  for (const f of ['title', 'help', 'required', 'options', 'sectionTitle']) if (has(c, f)) changed[f] = doc[f]
  return done(assessment, content, list.map((q) => {
    if (q.questionId === questionId) return changed
    return has(c, 'sectionTitle') && q.section === was.section ? { ...q, sectionTitle: doc.sectionTitle } : q
  }))
}

// Moves a question to `position` (from 1) among the questions in use in its section.
function moveQuestion (list, questionId, position) {
  const target = find(list, questionId)
  const rest = inPageOrder(list.filter((q) => q.section === target.section && q !== target))
  const shown = rest.filter((q) => !q.retired)
  const before = shown[position - 1]
  const last = shown[shown.length - 1]
  const at = before ? rest.indexOf(before) : rest.indexOf(last) + 1
  const sequence = renumber([...rest.slice(0, at), target, ...rest.slice(at)], 'order')
  const orders = new Map(sequence.map((q) => [q.questionId, q.order]))
  return list.map((q) => (orders.has(q.questionId) ? { ...q, order: orders.get(q.questionId) } : q))
}

/**
 * Moves a question within its section, { questionId, position }, or a whole section, { section, position }.
 * Positions start at 1 and count what is in use; a position past the end means last.
 */
function reorder (content, { questionId, section, position } = {}, { assessment } = {}) {
  const list = read(content)
  if (!Number.isInteger(position) || position < 1) return failed(content, { position: 'must be a whole number from 1' })
  if (questionId) {
    if (!find(list, questionId)) return failed(content, NOT_FOUND)
    return done(assessment, content, moveQuestion(list, questionId, position))
  }
  const sections = new Map()
  for (const q of inPageOrder(list)) {
    if (!sections.has(q.section)) sections.set(q.section, { section: q.section, sectionOrder: q.sectionOrder, shown: false })
    if (!q.retired) sections.get(q.section).shown = true
  }
  const target = sections.get(section)
  if (!target) return failed(content, { section: 'there is no section with this key' })
  const rest = [...sections.values()].filter((s) => s !== target)
  const shown = rest.filter((s) => s.shown)
  const at = shown[position - 1] ? rest.indexOf(shown[position - 1]) : rest.indexOf(shown[shown.length - 1]) + 1
  const orders = new Map(renumber([...rest.slice(0, at), target, ...rest.slice(at)], 'sectionOrder').map((s) => [s.section, s.sectionOrder]))
  return done(assessment, content, list.map((q) => ({ ...q, sectionOrder: orders.get(q.section) })))
}

function setRetired (content, questionId, retired, assessment) {
  const list = read(content)
  const q = find(list, questionId)
  if (!q) return failed(content, NOT_FOUND)
  if (Boolean(q.retired) === retired) {
    return { content: toContent(list), errors: {}, warnings: [{ code: 'no-change', question: questionId, message: `${name(q)} is already ${retired ? 'retired' : 'in use'}.` }] }
  }
  if (retired) q.retired = true
  else delete q.retired
  return done(assessment, content, list)
}

/** Stops asking a question. Its saved answers, labels and scores stay. */
const retire = (content, questionId, { assessment } = {}) => setRetired(content, questionId, true, assessment)

/** Asks a retired question again, in its old place. */
const unretire = (content, questionId, { assessment } = {}) => setRetired(content, questionId, false, assessment)

/**
 * Copies questions from another assessment's snapshot to the end of their sections here (a missing section is added).
 * `questionIds` picks them; without it, every question in use is copied. `section`/`sectionTitle` puts them all in
 * one section. Also returns copied: [{ from, to }] and skipped: [{ question, title, reason }]: questions with a custom
 * layout (cards, slider, sort...) can't be copied, because a new question can't have one.
 */
function copyFrom (content, source, { questionIds, section, sectionTitle, assessment, reserved = [] } = {}) {
  const all = inPageOrder(read(source))
  const wanted = Array.isArray(questionIds) ? questionIds.map(String) : null
  const errors = {}
  if (wanted) wanted.filter((id) => !find(all, id)).forEach((id) => { errors[`questionIds.${id}`] = 'there is no question with this key to copy' })
  if (Object.keys(errors).length) return { ...failed(content, errors), copied: [], skipped: [] }
  const picked = wanted ? all.filter((q) => wanted.includes(q.questionId)) : all.filter((q) => !q.retired)

  let next = content || { questions: [] }
  const copied = []
  const skipped = []
  const warnings = []
  for (const q of picked) {
    const type = TYPE_OF_NEW_DISPLAY[q.display]
    const skip = (reason) => {
      skipped.push({ question: q.questionId, title: q.title || '', reason })
      warnings.push({ code: 'not-copied', question: q.questionId, message: `${name(q)} was not copied: ${reason}.` })
    }
    if (!type) { skip(`it has a custom layout (${LAYOUTS[q.display] || 'one of its own'}) that only exists where it was built`); continue }
    const input = {
      title: q.title,
      help: q.help,
      type,
      required: q.required,
      options: (q.options || []).map((o) => ({ key: o.id, label: o.label })),
      ...(section || sectionTitle ? { section, sectionTitle } : { section: q.section, sectionTitle: q.sectionTitle })
    }
    const taken = new Set([...next.questions.map((x) => x.questionId), ...reserved])
    const res = addQuestion(next, { ...input, questionId: taken.has(q.questionId) ? makeKey(q.questionId, taken) : q.questionId }, { assessment, reserved })
    if (Object.keys(res.errors).length) { skip(Object.values(res.errors).join('; ')); continue }
    next = res.content
    copied.push({ from: q.questionId, to: res.questionId })
    const plain = (o) => Object.keys(o).every((f) => f === 'id' || f === 'label')
    const extras = Object.keys(q).filter((f) => !EDITABLE.includes(f) && !FIXED.includes(f) && f !== 'condition' && f !== 'itemsFrom')
    const only = [
      q.condition && `It was asked only for "${q.condition}"; the copy is asked of everyone.`,
      q.itemsFrom && 'It was asked about each answer to another question; the copy is asked once.'
    ].filter(Boolean)
    if (only.length) {
      warnings.push({ code: 'condition-not-copied', question: res.questionId, message: `${name(q)}: ${only.join(' ')}${q.help ? ' Check that its help text still fits.' : ''}` })
    }
    if (extras.length || !(q.options || []).every(plain)) {
      warnings.push({ code: 'settings-not-copied', question: res.questionId, message: `${name(q)} was copied without its special settings (such as scoring links and layout).` })
    }
  }
  return { content: toContent(read(next)), errors: {}, warnings, copied, skipped }
}

module.exports = {
  MAX_QUESTIONS,
  cleanQuestion,
  toContent,
  makeKey,
  nextPlace,
  titleOf,
  scoringUse,
  changeWarnings,
  checkQuestions,
  forRestore,
  carryOver,
  newKeys,
  sameKey,
  sameThing,
  rekey,
  addQuestion,
  updateQuestion,
  reorder,
  retire,
  unretire,
  copyFrom,
  ID_RE
}
