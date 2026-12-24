// Finds the question table in an uploaded file: the same columns as the downloads (lib/question-csv.js), in any order.
//   readFile(bytes) / readText(text) -> { columns, rows, notes }
//   rows   [{ row, values: { <column>: text }, problems: [sentence] }], `row` as Excel numbers them
// Only the headings and cells are kept, so the result is plain data that can be stored. What it says is checked in plan.js.
const { questionTable } = require('../../lib/question-csv')
const { inline } = require('../text')
const { FileError, clip } = require('./errors')
const { decodeCsv, readCsv } = require('./csv')
const { readXlsx } = require('./xlsx')

// a question that uses every column
const COLUMNS = questionTable([{ choices: [{ id: 'x' }], itemsFrom: 'x', retired: true }]).columns.map((c) => c.label)
const NEEDED = ['Section', 'Question', 'Question key', 'Answer type']
const HEADING_ROWS = 20

const plain = (text) => inline(text).toLowerCase()
const BY_NAME = new Map(COLUMNS.map((c) => [plain(c), c]))
const textOf = (cell) => (typeof cell === 'string' ? cell : '')
const letter = (column) => {
  let s = ''
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

/** The row with the most known headings among the first ones: { index, known }. */
function headingsIn (rows) {
  let best = { index: -1, known: 0 }
  for (let index = 0; index < rows.length && rows[index].row <= HEADING_ROWS; index += 1) {
    const known = new Set([...rows[index].cells.values()].map((c) => BY_NAME.get(plain(textOf(c)))).filter(Boolean)).size
    if (known > best.known) best = { index, known }
  }
  return best
}
const hasTable = ({ rows }) => headingsIn(rows).known >= 3

function tableOf ({ rows, merges = [], formulas = 0 }) {
  const { index } = headingsIn(rows)
  const heading = rows[index]
  const columns = new Map()
  const unknown = []
  for (const [at, cell] of heading.cells) {
    const label = BY_NAME.get(plain(textOf(cell)))
    if (!label) unknown.push(clip(textOf(cell)) || `column ${letter(at)}`)
    else if ([...columns.values()].includes(label)) throw new FileError(`The file has two columns named "${label}". Keep only one of them.`)
    else columns.set(at, label)
  }
  const missing = NEEDED.filter((c) => ![...columns.values()].includes(c))
  if (missing.length) {
    throw new FileError(`The file has no column named ${missing.map((c) => `"${c}"`).join(' or ')}. The first row must have the same headings as the questions download. Start from a new download, or put the heading back.`)
  }
  const out = rows.slice(index + 1).map(({ row, cells }) => {
    const values = {}
    const problems = []
    for (const [at, cell] of cells) {
      const label = columns.get(at)
      if (!label) {
        if (!heading.cells.has(at)) problems.push(`Column ${letter(at)} has text but no heading, so its cells may have shifted. Move the text to the right column or remove it.`)
      } else if (typeof cell === 'string') values[label] = cell.replace(/\r\n?/g, '\n').trim()
      else problems.push(`Column "${label}": ${cell.problem}`)
    }
    return { row, values, problems }
  }).filter((r) => Object.keys(r.values).length || r.problems.length)

  const last = out.length ? out[out.length - 1].row : heading.row
  const known = [...columns.keys()]
  for (const { from, to } of merges) {
    if (to.row < heading.row || from.row > last || !known.some((c) => c >= from.column && c <= to.column)) continue
    const row = Math.max(from.row, heading.row)
    const target = out.find((r) => r.row >= row)
    if (target) target.problems.push(`Cells ${letter(from.column)}${from.row} to ${letter(to.column)}${to.row} are merged, so it isn't clear which row the text belongs to. In Excel, choose Home > Merge & Center > Unmerge Cells, and fill in each row.`)
  }
  const notes = []
  if (unknown.length) notes.push(`These columns aren't part of a question list, so they were ignored: ${unknown.slice(0, 10).map((c) => `"${c}"`).join(', ')}${unknown.length > 10 ? ' and more' : ''}.`)
  if (formulas) notes.push('The file has formulas. The results that were last saved in the file were used.')
  return { columns: [...columns.values()], rows: out, notes }
}

/** The question table in the text of a CSV file. Throws a FileError when there is none. */
function readText (text) {
  const { tables, failure } = readCsv(text)
  const best = tables.map((rows) => ({ rows, known: headingsIn(rows).known })).sort((a, b) => b.known - a.known)[0]
  if (!best || best.known < 3) throw failure || new FileError(NO_TABLE)
  return tableOf(best)
}

const NO_TABLE = 'No list of questions was found in this file. The first row must have the same headings as the questions download, such as Section, Question, Question key and Answer type. Start from a new download.'

function fromXlsx (bytes) {
  const sheets = readXlsx(bytes)
  const found = sheets.filter((s) => !s.hidden && hasTable(s))
  const names = (list) => list.map((s) => `"${clip(s.title)}"`).join(', ')
  if (found.length > 1) throw new FileError(`More than one sheet in this workbook has a list of questions: ${names(found)}. Keep only the sheet to import, and delete or hide the others.`)
  if (!found.length) {
    const hidden = sheets.filter((s) => s.hidden && hasTable(s))
    throw new FileError(hidden.length ? `The list of questions is on a hidden sheet: ${names(hidden)}. Right-click a sheet tab in Excel, choose Unhide, save, and send the file again.` : NO_TABLE)
  }
  return tableOf(found[0])
}

/** The same for the bytes of a .csv or .xlsx file. */
function readFile (bytes) {
  const starts = (...head) => head.every((b, i) => bytes[i] === b)
  if (!bytes.length) throw new FileError('The file is empty.')
  if (starts(0x50, 0x4b)) return fromXlsx(bytes)
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) throw new FileError('This is an older Excel file (.xls) or one with a password. Open it in Excel, remove the password if it has one, save it as an Excel Workbook (.xlsx), and send that file.')
  return readText(decodeCsv(bytes))
}

module.exports = { COLUMNS, readFile, readText }
