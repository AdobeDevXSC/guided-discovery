// Works out what a question table (table.js) changes in an assessment's questions. Changes nothing itself.
//
// A row belongs to the saved question with its question key; a blank key means a new question. Keys, sections and
// answer types of saved questions never change, and what looks like a mistake with keys is a problem, never a new or
// a reworded question. A question that isn't in the file stays as it is.
//
// A cell counts as changed only when it differs from what a download has for the saved value, so importing a download
// unchanged changes nothing, whatever is saved.
const bank = require('../../lib/versions-questions')
const { inPageOrder } = require('../../lib/versions-diff')
const { questionTable, sectionTitlesOf, templateTable, TYPE_LABELS } = require('../../lib/question-csv')
const { NEW_TYPES, RESERVED_SECTIONS } = require('../../lib/questions')
const { problemLines, quote, warningLines } = require('../describe')
const { inline, plural } = require('../text')
const { clip } = require('./errors')
const { MAX_OPTIONS } = require('./limits')

const FORMULA = /^[=+\-@\t\r]/
const NEW_LABELS = new Map(Object.entries(NEW_TYPES).map(([type, display]) => [TYPE_LABELS[display].toLowerCase(), type]))
const name = (text) => quote(clip(text))
const YES_NO = new Map([['yes', true], ['y', true], ['true', true], ['no', false], ['n', false], ['false', false]])

const tidy = (text) => String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n').trim()
const fold = (text) => inline(text).toLowerCase()
const cellsOf = ({ columns, rows }) => rows.map((r) => Object.fromEntries(columns.map((c) => [c.label, tidy(c.value(r))])))
const guided = (row) => row.values.Section === 'NOTE' || row.values.Section === 'EXAMPLE'
/** Whether this row is guidance of the template and not a question. */
const isGuidance = (row) => guided(row) && !row.values['Question key']
const GUIDANCE = new Set(cellsOf(templateTable()).map((r) => fold(r.Question)))

/** Whether a cell still says what the download had for `saved`, with or without the apostrophe the download may add. */
const isSame = (cell, saved) => cell === saved || (FORMULA.test(saved) && cell === `'${saved}`)
/** What was typed in a cell: without the apostrophe that keeps spreadsheets from reading text as a formula. */
const typed = (cell) => (cell[0] === '\'' && FORMULA.test(cell.slice(1)) ? cell.slice(1) : cell)

// A program that can't write a character puts one of these in its place. Any program can write … itself, and replacing
// it or a full-width question mark with ? is a normal edit.
const LOST = /[?_\ufffd]/
const SPECIAL = /[^\0-\x7f…？]/ // eslint-disable-line no-control-regex
// a character outside the basic range, such as an emoji, is lost as one mark or as two
const UNITS = [(text) => text.split(''), (text) => [...text]]

/** Whether a cell is the saved text with special characters lost, and nothing else changed. */
const isDamaged = (cell, saved) => cell !== saved && UNITS.some((units) => {
  const [a, b] = [units(typed(cell)), units(saved)]
  return a.length === b.length && a.every((c, i) => c === b[i] || (LOST.test(c) && SPECIAL.test(b[i])))
})

/**
 * The special character of the saved text that seems to be lost in an edited cell: a mark with the same characters
 * around it. The word on one side of it may have been edited, and other special characters nearby may be lost or not.
 */
function lostIn (cell, saved) {
  if (cell.length > 5000 || !LOST.test(cell) || !SPECIAL.test(saved)) return null // longer texts are refused anyway
  const marked = (text) => text.replace(/[_\ufffd]/g, '?')
  const [now, was] = [marked(cell), marked(saved)]
  for (const units of UNITS) {
    const all = units(saved)
    const lost = all.map((c) => (SPECIAL.test(c) ? '?' : c))
    for (let i = 0; i < all.length; i += 1) {
      if (!SPECIAL.test(all[i])) continue
      for (const [left, right] of [[2, 1], [1, 2]]) {
        for (const near of [all, lost]) {
          const piece = marked([...near.slice(Math.max(0, i - left), i), '?', ...near.slice(i + 1, i + 1 + right)].join(''))
          if (piece.length > 2 && now.includes(piece) && !was.includes(piece)) return [...saved].find((c, n, chars) => chars.slice(0, n + 1).join('').length > all.slice(0, i).join('').length)
        }
      }
    }
  }
  return null
}

/** One option per line: "key | Label", or only a label. */
const optionLines = (cell) => cell.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
  const bar = line.indexOf('|')
  const key = bar < 0 ? '' : line.slice(0, bar).trim()
  return bank.ID_RE.test(key) ? { key, label: line.slice(bar + 1).trim(), line } : { label: line, line }
})
const tooMany = (options, max) => `There are ${options.length.toLocaleString('en-US')} options in the Options column. A question can have at most ${max}. Remove some, one per line, or check that no other text was pasted there.`

const listOf = (options) => `${options.slice(0, 10).map((o) => `"${o.id} | ${clip(o.label)}"`).join(', ')}${options.length > 10 ? ` and ${options.length - 10} more` : ''}`

// The options of a saved question after the change, for updateQuestion.
function savedOptions (cell, was) {
  const saved = was.options || []
  const given = optionLines(cell)
  const max = Math.max(MAX_OPTIONS, saved.length)
  if (given.length > max) return { options: [], problems: [tooMany(given, max)], lost: null }
  const problems = []
  let lost = null
  const byLabel = new Map(saved.map((o) => [fold(o.label), o.id]))
  const byKey = new Map(saved.map((o) => [o.id, o]))
  const options = given.map((o) => {
    if (!o.key) return { key: byLabel.get(fold(o.label)), label: o.label }
    const was = byKey.has(o.key) ? tidy(byKey.get(o.key).label) : ''
    if (!byKey.has(o.key)) problems.push(`"${clip(o.line)}" has a key that isn't one of this question's options. Keys of options can't be changed or made up. For a new option write only its label, without a key. For an option it already has, put its key back.`)
    else if (isDamaged(o.label, was)) problems.push(`"${clip(o.line)}": ${DAMAGED}`)
    else if (fold(was) !== fold(o.label) && byLabel.has(fold(o.label))) problems.push(`"${clip(o.line)}" has the label of another option, "${byLabel.get(fold(o.label))}". To change the order, move whole lines, with their keys.`)
    else lost = lost || lostIn(o.label, was)
    return { key: o.key, label: o.label }
  })
  const left = new Set(options.map((o) => o.key))
  const gone = problems.length ? [] : saved.filter((o) => !left.has(o.id))
  if (gone.length) problems.push(`Saved options can't be removed. Put back: ${listOf(gone)}.`)
  return { options: options.map((o) => (o.key ? o : { label: o.label })), problems: [...problems, ...repeated(options)], lost }
}

function repeated (options) {
  const seen = new Set()
  const twice = new Set()
  for (const o of options) {
    const label = fold(o.label)
    if (label && seen.has(label)) twice.add(clip(o.label))
    seen.add(label)
  }
  return [...twice].map((label) => `The option "${label}" is there twice. Remove one.`)
}

/* ---- order ---- */

/** `now` in the order of `wanted`. Items that aren't in `wanted` stay where they are, the others swap places among themselves. */
function arrange (now, wanted) {
  const known = new Set(now)
  const named = new Set(wanted)
  const old = wanted.filter((x) => known.has(x))
  let i = 0
  return now.map((x) => (named.has(x) ? old[i++] : x))
}

/** `now` with the items of `wanted` that it doesn't have, each after the item before it in `wanted`. */
function insert (now, wanted) {
  const known = new Set(now)
  const out = [...now]
  wanted.forEach((x, at) => {
    if (known.has(x)) return
    const next = wanted.slice(at + 1).find((y) => known.has(y))
    const place = at > 0 ? out.indexOf(wanted[at - 1]) + 1 : next === undefined ? out.length : out.indexOf(next)
    out.splice(place, 0, x)
  })
  return out
}

/** Order numbers for a new sequence. Keeps the numbers there are, and the gaps between them, as far as possible. */
function numbered (sequence, numberOf) {
  const old = sequence.map(numberOf).filter((n) => Number.isInteger(n) && n >= 0).sort((a, b) => a - b)
  let [last, i] = [-1, 0]
  return new Map(sequence.map((x) => {
    const known = numberOf(x) !== undefined && i < old.length ? old[i++] : -1
    last = Math.max(last + 1, known)
    return [x, last]
  }))
}

const sameOrder = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * Puts `list` in the order of the file: `sequence` is [{ id, section }] by row. Only rows of saved questions can move
 * something that is already there; new questions and sections find their place in that order.
 */
function inFileOrder (list, sequence, before) {
  const now = inPageOrder(before)
  const old = new Map(before.map((q) => [q.questionId, q]))
  const orders = new Map()
  const unique = (values) => [...new Set(values)]

  const sectionsNow = unique(now.map((q) => q.section))
  const savedRows = sequence.filter((s) => old.has(s.id))
  const sections = insert(arrange(sectionsNow, unique(savedRows.map((s) => s.section))), unique(sequence.map((s) => s.section)))
  if (!sameOrder(sections, sectionsNow)) {
    const first = new Map(sectionsNow.map((s) => [s, now.find((q) => q.section === s).sectionOrder]))
    for (const [s, n] of numbered(sections, (x) => first.get(x))) orders.set(s, n)
  }
  let moved = !sameOrder(sections.filter((s) => sectionsNow.includes(s)), sectionsNow)
  const places = new Map()
  for (const section of sections) {
    const idsNow = now.filter((q) => q.section === section).map((q) => q.questionId)
    const inSection = (rows) => rows.filter((s) => s.section === section).map((s) => s.id)
    const ids = insert(arrange(idsNow, inSection(savedRows)), inSection(sequence))
    if (sameOrder(ids, idsNow)) continue
    if (!sameOrder(ids.filter((id) => old.has(id)), idsNow)) moved = true
    for (const [id, n] of numbered(ids, (x) => (old.has(x) ? old.get(x).order : undefined))) places.set(id, n)
  }
  const sectionOrder = new Map(sectionsNow.map((s) => [s, now.find((q) => q.section === s).sectionOrder]))
  return {
    moved,
    list: list.map((q) => ({
      ...q,
      ...(places.has(q.questionId) ? { order: places.get(q.questionId) } : {}),
      ...(orders.has(q.section) ? { sectionOrder: orders.get(q.section) } : old.has(q.questionId) ? {} : { sectionOrder: sectionOrder.get(q.section) })
    }))
  }
}

/* ---- the plan ---- */

/**
 * { content, problems, warnings, notes, rows, missing, skipped }:
 *   content   the whole new content; only to be used when there are no problems
 *   problems  sentences that start with the row
 *   rows      Map of question key -> row in the file
 *   missing   questions in use that aren't in the file
 */
function planImport (table, before, assessment) {
  const saved = (before && before.questions) || []
  const byKey = new Map(saved.map((q) => [q.questionId, q]))
  const byTitle = new Map(inPageOrder(saved).reverse().map((q) => [fold(q.title), q]))
  const has = (column) => table.columns.includes(column)
  const problems = []
  const warnings = []
  const rowOf = new Map()
  const say = (row, text) => problems.push({ row, text: `Row ${row}: ${text}` })

  // guidance of the template
  const skipped = table.rows.filter(isGuidance)
  const edited = skipped.filter((r) => !GUIDANCE.has(fold(typed(r.values.Question || ''))))
  if (edited.length) warnings.push(`${edited.length > 1 ? 'Rows' : 'Row'} ${ranges(edited.map((r) => r.row))} ${edited.length > 1 ? 'are' : 'is'} marked NOTE or EXAMPLE in the Section column but ${edited.length > 1 ? 'have' : 'has'} other text than the template. Such rows are never imported. If it is a real question, write the name of its section there.`)
  const rows = table.rows.filter((r) => !skipped.includes(r))
  if (!rows.length) {
    return { content: before, problems: ['The file has no questions. Rows marked NOTE or EXAMPLE don\'t count.'], warnings, notes: table.notes, rows: rowOf, missing: [], skipped: skipped.length }
  }

  /* which question each row is about */
  const olds = []
  const news = []
  const newTitles = new Map()
  for (const r of rows) {
    r.problems.forEach((p) => say(r.row, p))
    const key = r.values['Question key'] || ''
    const title = typed(r.values.Question || '')
    const twin = title ? byTitle.get(fold(title)) : undefined
    if (!title) {
      // the cell may be there but unreadable, which is already said
      if (!r.problems.length) say(r.row, 'The Question column is empty. Write the question, or delete the whole row.')
      if (byKey.has(key)) rowOf.set(key, r.row)
      continue
    }
    if (key) {
      const was = byKey.get(key)
      if (!was) {
        say(r.row, `The question key "${clip(key)}" doesn't exist in this assessment. ${twin ? `This looks like the saved question with the key "${twin.questionId}": put that key back.` : 'Keys can\'t be changed or made up. For a new question leave the key empty. For a saved question put its key back.'}`)
      } else if (rowOf.has(key)) {
        say(r.row, `The question key "${key}" is also in row ${rowOf.get(key)}. Each question can be in the file once. For a new question, leave the key empty.`)
      } else {
        rowOf.set(key, r.row)
        if (twin && twin.questionId !== key && fold(was.title) !== fold(title)) say(r.row, `This row has the key "${key}" but the wording of another question, "${twin.questionId}". The keys may have moved to other rows, for example when only one column was sorted. Put the right key next to each question.`)
        else olds.push({ r, was })
      }
    } else if (twin) {
      say(r.row, `The question ${name(title)} is already saved, but its key is missing here. Put its key back in the Question key column: ${twin.questionId}${twin.retired ? '. It is retired; write No in the Retired column to ask it again' : ''}.`)
    } else if (newTitles.has(fold(title))) {
      say(r.row, `The same question is also in row ${newTitles.get(fold(title))}. Remove one.`)
    } else {
      newTitles.set(fold(title), r.row)
      news.push({ r, title })
    }
  }

  /*
   * Sections. The questions of one section can have different names for it, because questions were added from different
   * files. A download has the one that visitors see in every row; older downloads had each question's own. All of them stand
   * for the section and change nothing. A file renames a section only when every row of it says so.
   */
  const sectionTitles = new Map() // key -> title after the import
  for (const q of inPageOrder(saved)) if (!sectionTitles.has(q.section)) sectionTitles.set(q.section, q.sectionTitle || q.section)
  const oldTitles = new Map(sectionTitles)
  const savedNames = new Map([...sectionTitles.keys()].map((s) => [s, new Set()])) // key -> every name its questions have
  for (const q of saved) savedNames.get(q.section).add(fold(q.sectionTitle || q.section))
  const visible = new Map([...sectionTitlesOf(saved)].map(([key, title]) => [key, tidy(title)]))
  visible.forEach((title, key) => savedNames.get(key).add(fold(title)))
  const renamed = new Map()
  const inFile = new Map()
  for (const o of olds) {
    const { r, was } = o
    const key = r.values['Section key'] || ''
    if (key && key !== was.section) { say(r.row, `The section key was changed from "${was.section}" to "${clip(key)}". A saved question can't move to another section, because answers are saved by section. Put the key back.`); continue }
    const cell = r.values.Section || ''
    const own = tidy(was.sectionTitle || was.section)
    const seen = visible.get(was.section)
    const now = isSame(cell, own) ? own : seen
    if (!inFile.has(was.section)) inFile.set(was.section, [])
    inFile.get(was.section).push({ row: r.row, title: isSame(cell, now) ? null : typed(cell), cell, now, own })
  }
  const wanted = new Map() // section -> { row, title, was }, the names that were given in every row
  for (const [section, list] of inFile) {
    const changed = list.filter((x) => x.title !== null)
    if (!changed.length) continue
    const isKnown = (x) => savedNames.get(section).has(fold(x.title === null ? x.now : x.title))
    const other = changed.filter((x) => !isKnown(x))
    const empty = changed.find((x) => !x.title)
    const damaged = other.find((x) => isDamaged(x.cell, x.now) || isDamaged(x.cell, x.own))
    if (empty) { say(empty.row, `The Section column is empty. Put back ${name(empty.now)}.`); continue }
    if (damaged) { say(damaged.row, `Column "Section": ${DAMAGED}`); continue }
    const now = list.find((x) => x.title === null) // the spelling of a name that is already there comes first
    const title = now ? now.now : changed[0].title
    const agree = list.every((x) => fold(x.title === null ? x.now : x.title) === fold(title))
    if (other.length && !agree) {
      const { row, now } = other[0]
      say(row, `The section ${name(now)} has different names in the file. To rename a section, change the name in every row of it. ${STAYS}`)
      continue
    }
    const ofSection = saved.filter((q) => q.section === section)
    const complete = ofSection.every((q) => q.retired || rowOf.has(q.questionId))
    if (!other.length && (title === visible.get(section) || !(agree && complete))) {
      const [{ row, title }] = changed
      warnings.push(`Row ${row}: ${name(title)} is already a name of this section (key: ${section}), so its name stays as it is. To rename the section, write the new name in every row of it, in a file with all its questions.`)
      continue
    }
    if (ofSection.every((q) => tidy(q.sectionTitle || q.section) === title)) continue
    const { row, now: was } = changed[0]
    wanted.set(section, { row, title, was })
    const lost = other.length ? lostIn(title, was) : null
    if (lost) warnings.push(maybeLost(row, 'Section', lost))
  }
  const namesAfter = (section) => (wanted.has(section) ? new Set([fold(wanted.get(section).title)]) : savedNames.get(section))
  for (const [section, { row, title, was }] of wanted) {
    const old = name(was)
    const twin = [...oldTitles.keys()].find((s) => s !== section && namesAfter(s).has(fold(title)))
    const absent = saved.filter((q) => q.section === section && !q.retired && !rowOf.has(q.questionId))
    if (twin && wanted.has(twin)) say(row, `The sections ${old} and ${name(oldTitles.get(twin))} would both be called ${name(title)}. Give each section its own name.`)
    else if (twin) say(row, `${name(title)} is the name of another section. ${STAYS} Put back ${old}.`)
    else if (absent.length) say(row, `The section name was changed from ${old} to ${name(title)}, but ${plural(absent.length, 'question')} of that section ${absent.length > 1 ? 'aren\'t' : 'isn\'t'} in the file, such as ${name(absent[0].title)}. To rename the whole section, start from a new download with all its questions and change the name in every row of it, or ask Copilot to rename it. Otherwise put back ${old}. ${STAYS}`)
    else {
      const rep = saved.find((q) => q.section === section)
      const { content, errors } = bank.updateQuestion({ questions: [rep] }, rep.questionId, { sectionTitle: title }, { assessment })
      const lines = problemLines(errors)
      lines.forEach((p) => say(row, p))
      if (!lines.length) {
        renamed.set(section, content.questions[0].sectionTitle)
        sectionTitles.set(section, content.questions[0].sectionTitle)
      }
    }
  }

  /* saved questions */
  const after = new Map(saved.map((q) => [q.questionId, renamed.has(q.section) ? { ...q, sectionTitle: renamed.get(q.section) } : q]))
  for (const { r, was } of olds) {
    const { changes, retired, problems: found, warnings: doubts } = savedRow(r, was, has)
    warnings.push(...doubts)
    found.forEach((p) => say(r.row, p))
    if (found.length) continue
    let q = after.get(was.questionId)
    if (Object.keys(changes).length) {
      const { content, errors } = bank.updateQuestion({ questions: [q] }, was.questionId, changes, { assessment })
      problemLines(errors).forEach((p) => say(r.row, p))
      q = content.questions[0]
    }
    if (retired !== undefined && retired !== Boolean(was.retired)) {
      q = { ...q }
      if (retired) q.retired = true
      else delete q.retired
    }
    after.set(was.questionId, q)
  }

  /* new questions */
  const taken = new Set(saved.map((q) => q.questionId))
  const sectionKeys = new Set([...sectionTitles.keys(), ...RESERVED_SECTIONS])
  const byName = new Map() // name, before or after the import -> the keys of the sections with it
  const named = (title, key) => byName.set(fold(title), new Set([...(byName.get(fold(title)) || []), key]))
  savedNames.forEach((names, key) => names.forEach((n) => named(n, key)))
  sectionTitles.forEach(named)
  const added = new Map()
  for (const { r, title } of news) {
    const place = sectionOf(r, byName, sectionTitles)
    const { input, problems: found } = newRow(r, title)
    if (place.problem) found.unshift(place.problem)
    found.forEach((p) => say(r.row, p))
    if (found.length) continue
    if (!place.section) {
      place.section = bank.makeKey(place.sectionTitle, sectionKeys, 'section')
      sectionKeys.add(place.section)
      sectionTitles.set(place.section, place.sectionTitle)
      named(place.sectionTitle, place.section)
    }
    const { content, errors, questionId } = bank.addQuestion({ questions: [] }, { ...input, ...place }, { assessment, reserved: [...taken] })
    problemLines(errors).forEach((p) => say(r.row, p))
    if (Object.keys(errors).length) continue
    taken.add(questionId)
    rowOf.set(questionId, r.row)
    added.set(r.row, content.questions[0])
  }

  const missing = inPageOrder(saved).filter((q) => !q.retired && !rowOf.has(q.questionId))
  const result = { warnings, notes: [...table.notes], rows: rowOf, missing, skipped: skipped.length }
  if (problems.length) {
    problems.sort((a, b) => a.row - b.row)
    return { ...result, content: before, problems: [...new Set(problems.map((p) => p.text))] }
  }

  const sequence = rows.map((r) => {
    const q = added.get(r.row) || byKey.get(r.values['Question key'])
    return { id: q.questionId, section: q.section }
  })
  const { list, moved } = inFileOrder([...after.values(), ...added.values()], sequence, saved)
  if (moved) result.warnings.push('Questions or sections are in a different order in the file. If that wasn\'t intended, the rows may have been sorted by accident: undo that in the file and import it again.')
  if (saved.length && added.size && news.length === rows.length) result.warnings.push(`None of the rows has a question key, so all ${plural(news.length, 'question')} will be added next to the questions there are.`)

  const checked = bank.checkQuestions(bank.toContent(list), { ref: before })
  const wrong = Object.entries(checked.errors).map(([field, message]) => {
    const row = rowOf.get(field.split('.')[1])
    return `${row ? `Row ${row}: ` : ''}${problemLines({ [field]: message })[0]}`
  })
  const content = wrong.length ? before : checked.content
  result.warnings.push(...warningLines(bank.changeWarnings(assessment, before, content)))
  return { ...result, content, problems: wrong }
}

const STAYS = 'A saved question can\'t move to another section, because answers are saved by section: retire it and add a new one there.'
const DAMAGED = 'Special characters were replaced by question marks when the file was saved. Save it as "CSV UTF-8" or as an Excel Workbook (.xlsx) and copy the text again from a new download.'

const maybeLost = (row, column, char) => `Row ${row}, column "${column}": there is a question mark where the saved text has "${char}". Check in the preview that no special characters were lost when the file was saved. If they were, save it as "CSV UTF-8" or as an Excel Workbook (.xlsx) and correct the text.`

/** What a row changes in its saved question: { changes, retired, problems, warnings }. */
function savedRow (r, was, has) {
  const [cells] = cellsOf(questionTable([was]))
  const changes = {}
  const problems = []
  const warnings = []
  const warn = (column, char) => { if (char) warnings.push(maybeLost(r.row, column, char)) }
  const given = (column) => r.values[column] || ''
  const differs = (column) => {
    // a cell that can't be read already has its problem
    if (!has(column) || r.problems.some((p) => p.startsWith(`Column "${column}":`))) return false
    const saved = cells[column] || ''
    if (isSame(given(column), saved)) return false
    if (isDamaged(given(column), saved)) { problems.push(`Column "${column}": ${DAMAGED}`); return false }
    return true
  }
  for (const [column, field] of [['Question', 'title'], ['Help text', 'help']]) {
    if (!differs(column)) continue
    changes[field] = typed(given(column))
    warn(column, lostIn(changes[field], cells[column] || ''))
  }
  if (differs('Answer type') && fold(given('Answer type')) !== fold(cells['Answer type'])) problems.push(`The answer type of a saved question can't change. Put back "${cells['Answer type']}". To ask it in another way, retire this question and add a new one.`)
  if (differs('Required')) {
    const required = YES_NO.get(fold(given('Required')))
    if (required === undefined) problems.push('Write Yes or No in the Required column.')
    else if (required !== (was.required === true)) changes.required = required
  }
  if (differs('Options')) {
    if (!(was.options || []).length) problems.push(was.itemsFrom ? `This question is asked about each answer to another question ("${was.itemsFrom}"), so it has no options of its own. Empty the Options column and change the options of that question instead.` : 'People type an answer to this question, so it has no options. Empty the Options column.')
    else {
      const { options, problems: found, lost } = savedOptions(typed(given('Options')), was)
      warn('Options', lost)
      problems.push(...found.map((p) => `Options: ${p}`))
      changes.options = options
    }
  }
  for (const column of ['Choices for each option', 'Options come from question']) {
    if (differs(column)) problems.push(`The column "${column}" can't be changed here. Put back what the download had${cells[column] ? `: ${name(cells[column])}` : ' (nothing)'}.`)
  }
  let retired
  if (has('Retired') && given('Retired')) {
    retired = YES_NO.get(fold(given('Retired')))
    if (retired === undefined) problems.push('Write Yes or No in the Retired column.')
  }
  return { changes, retired, problems, warnings }
}

/** The section of a new question: { section, sectionTitle } or { sectionTitle } for a new one, or { problem }. */
function sectionOf (r, byName, titles) {
  const key = r.values['Section key'] || ''
  const title = typed(r.values.Section || '')
  if (key) {
    if (!titles.has(key)) return { problem: `There is no section with the key "${clip(key)}". Leave the Section key empty and write the name of the section; its key is made for you.` }
    if (title && !(byName.get(fold(title)) || new Set()).has(key)) return { problem: `The section key "${key}" belongs to the section ${name(titles.get(key))}, but the row says ${name(title)}. Correct one of them, or leave the Section key empty.` }
    return { section: key, sectionTitle: titles.get(key) }
  }
  if (!title) return { problem: 'The Section column is empty. Write the name of the section the question belongs in.' }
  const found = [...(byName.get(fold(title)) || [])]
  if (found.length > 1) return { problem: `The name ${name(title)} fits more than one section. Write the key of the right one in the Section key column: ${found.slice(0, 10).map((s) => `"${s}"`).join(' or ')}.` }
  return found.length ? { section: found[0], sectionTitle: titles.get(found[0]) } : { sectionTitle: title }
}

/** The question a row without a key describes, for addQuestion. */
function newRow (r, title) {
  const problems = []
  const given = (column) => r.values[column] || ''
  const type = NEW_LABELS.get(fold(given('Answer type')))
  const types = `${[...NEW_LABELS.keys()].map((t) => `"${t[0].toUpperCase()}${t.slice(1)}"`).join(', ')}`
  if (!type) problems.push(given('Answer type') ? `"${clip(given('Answer type'))}" can't be used for a new question. The answer type must be one of ${types}.` : `The Answer type column is empty. Write one of ${types}.`)
  const required = given('Required') ? YES_NO.get(fold(given('Required'))) : false
  if (required === undefined) problems.push('Write Yes or No in the Required column.')
  const options = optionLines(typed(given('Options')))
  if (options.length > MAX_OPTIONS) problems.push(tooMany(options, MAX_OPTIONS))
  if (type === 'text' && options.length) problems.push('A free text question has no options. Empty the Options column or choose another answer type.')
  if ((type === 'single' || type === 'multiple') && !options.length) problems.push('Add the options in the Options column, one per line in the same cell (Alt+Enter in Excel on Windows, Option+Return on a Mac).')
  if (options.length <= MAX_OPTIONS) problems.push(...repeated(options).map((p) => `Options: ${p}`))
  for (const column of ['Choices for each option', 'Options come from question']) if (given(column)) problems.push(`The column "${column}" can't be used for a new question. Empty it.`)
  if (given('Retired') && YES_NO.get(fold(given('Retired'))) !== false) problems.push('A new question can\'t be retired. Write No in the Retired column or leave it empty.')
  return { input: { title, type, help: typed(given('Help text')), required, options: options.map((o) => (o.key ? { key: o.key, label: o.label } : { label: o.label })) }, problems }
}

/** Row numbers in short: "2-5, 9". */
function ranges (numbers) {
  const out = []
  for (const n of [...numbers].sort((a, b) => a - b)) {
    const last = out[out.length - 1]
    if (last && n === last[1] + 1) last[1] = n
    else out.push([n, n])
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ')
}

module.exports = { planImport, inFileOrder, isGuidance, ranges }
