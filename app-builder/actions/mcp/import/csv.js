// Reads the text of a CSV file into rows, the way Excel shows them. See table.js for what the rows mean.
const { FileError, TOO_BIG } = require('./errors')
const { MAX_ROWS, MAX_CELLS, MAX_CHARS } = require('./limits')

const NOT_CSV = 'This file isn\'t a CSV or Excel (.xlsx) file. Open it in Excel, save it as an Excel Workbook (.xlsx), and send that file.'
const NOT_UNICODE = 'The accents and special characters in this file can\'t be read reliably, because it was saved as a plain "CSV". Open your original file in Excel, choose Save As, pick "CSV UTF-8" or "Excel Workbook (.xlsx)", and send that file.'

/**
 * The text of a CSV file. Excel's plain "CSV" uses another encoding on each kind of computer and doesn't say which, so a
 * file that isn't Unicode is refused: a wrong guess would change letters without anyone noticing.
 */
function decodeCsv (bytes) {
  const read = (encoding, fatal) => new TextDecoder(encoding, { fatal }).decode(bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return read('utf-16le', false)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return read('utf-16be', false)
  try {
    return read('utf-8', true)
  } catch (e) {
    throw new FileError(bytes.includes(0) ? NOT_CSV : NOT_UNICODE)
  }
}

/** Rows as [{ row, cells: Map(column from 0 -> text) }], without the empty ones. `row` is the number Excel shows. */
function parseCsv (source, delimiter) {
  // Excel uses this line to pick the delimiter and doesn't show it
  const text = source.replace(/^\ufeff/, '').replace(/^"?sep=[^\r\n]{1,2}"?(\r\n|\n|\r)/i, '')
  const rows = []
  let cells = new Map()
  let [row, column, total, at] = [1, 0, 0, 0]
  const add = (value) => {
    if (value.trim() === '') return
    cells.set(column, value)
    total += 1
    if (total > MAX_CELLS) throw new FileError(TOO_BIG)
  }
  const endRow = () => {
    if (cells.size) rows.push({ row, cells })
    if (rows.length > MAX_ROWS) throw new FileError(TOO_BIG)
    cells = new Map()
    row += 1
    column = 0
  }
  const plainEnd = delimiter === '\t' ? /[\t\r\n]/g : delimiter === ';' ? /[;\r\n]/g : /[,\r\n]/g
  while (at < text.length) {
    let value = ''
    if (text[at] === '"') {
      const parts = []
      at += 1
      for (;;) {
        const quote = text.indexOf('"', at)
        if (quote < 0) throw new FileError(`Row ${row} has a cell that starts with a quotation mark (") but never ends with one, so the rest of the file can't be read. Open the file in Excel, save it again, and send that file.`)
        parts.push(text.slice(at, quote))
        at = quote + 1
        if (text[at] !== '"') break
        parts.push('"')
        at += 1
      }
      value = parts.join('')
    }
    plainEnd.lastIndex = at
    const found = plainEnd.exec(text)
    const end = found ? found.index : text.length
    add(value + text.slice(at, end))
    at = end
    if (at >= text.length) break
    if (text[at] === delimiter) { column += 1; at += 1; continue }
    at += text[at] === '\r' && text[at + 1] === '\n' ? 2 : 1
    endRow()
  }
  endRow()
  return rows
}

/** Every way to read the file, as [rows]; the one with the headings is the right one. */
function readCsv (text) {
  if (text.length > MAX_CHARS) throw new FileError(TOO_BIG)
  if (text.includes('\0')) throw new FileError(NOT_CSV)
  const tables = []
  let failure = null
  for (const delimiter of [',', ';', '\t']) {
    try { tables.push(parseCsv(text, delimiter)) } catch (e) {
      if (!(e instanceof FileError)) throw e
      failure = failure || e
    }
  }
  if (!tables.length) throw failure
  return { tables, failure }
}

module.exports = { decodeCsv, readCsv }
