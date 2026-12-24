// Reads the cells of an Excel workbook (.xlsx), which is a zip of XML files. Only what a question list needs: text,
// numbers and yes/no values, as they are stored. Nothing is calculated, no link is followed, and macros, styles, pictures and
// comments are never opened.
//
// The file comes from outside, so sizes are checked before anything is unpacked (fflate writes into a buffer of the
// checked size and can't grow it), the XML is read in one pass, and document types and their entities are refused.
const { unzipSync } = require('fflate')
const { FileError, TOO_BIG } = require('./errors')
const { MAX_ROWS, MAX_CELLS, MAX_CHARS, MAX_PART_BYTES, MAX_UNPACKED_BYTES } = require('./limits')

const BROKEN = 'This Excel file can\'t be read. It may be damaged. Open it in Excel, save it again as an Excel Workbook (.xlsx), and send that file.'
const MAX_SHEETS = 50
const MAX_MERGES = 5000
const LAST_ROW = 1048576
const LAST_COLUMN = 16384
const broken = () => new FileError(BROKEN)

/* ---- zip ---- */

function openZip (bytes) {
  const sizes = new Map()
  const unzip = (filter) => {
    try { return unzipSync(bytes, { filter }) } catch (e) { throw broken() }
  }
  unzip(({ name, originalSize }) => {
    if (sizes.has(name)) sizes.set(name, NaN) // two files with one name: which one counts is anyone's guess
    else sizes.set(name, originalSize)
    return false
  })
  let left = MAX_UNPACKED_BYTES
  return {
    has: (name) => sizes.has(name),
    read (name) {
      const size = sizes.get(name)
      if (!Number.isFinite(size)) throw broken()
      if (size > MAX_PART_BYTES || size > left) throw new FileError(TOO_BIG)
      left -= size
      const part = unzip((file) => file.name === name)[name]
      try { return new TextDecoder('utf-8', { fatal: true }).decode(part) } catch (e) { throw broken() }
    }
  }
}

/* ---- XML ---- */

const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: '\'' }
const decode = (text) => (text.includes('&')
  ? text.replace(/&([^;&]{0,10});?/g, (all, name) => {
    if (!all.endsWith(';')) throw broken()
    if (name[0] !== '#') {
      if (!Object.prototype.hasOwnProperty.call(NAMED, name)) throw broken()
      return NAMED[name]
    }
    const n = /^#x[0-9a-f]+$/i.test(name) ? parseInt(name.slice(2), 16) : /^#\d+$/.test(name) ? Number(name.slice(1)) : NaN
    if (!(n <= 0x10ffff)) throw broken()
    return String.fromCodePoint(n)
  })
  : text)

const local = (name) => name.slice(name.indexOf(':') + 1)

function attributes (source) {
  const out = {}
  const one = /\s*([^\s=<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y
  while (one.lastIndex < source.length) {
    const from = one.lastIndex
    const m = one.exec(source)
    if (!m) {
      if (source.slice(from).trim() === '') break
      throw broken()
    }
    out[local(m[1])] = decode(m[2] === undefined ? m[3] : m[2])
  }
  return out
}

/** Goes through XML once, calling open(name, attributes()), close(name) and text(value). Names come without prefix. */
function scan (xml, { open, close, text }) {
  const until = (mark, from) => {
    const i = xml.indexOf(mark, from)
    if (i < 0) throw broken()
    return i
  }
  let at = 0
  while (at < xml.length) {
    const start = xml.indexOf('<', at)
    if (text && start !== at) text(decode(xml.slice(at, start < 0 ? xml.length : start)))
    if (start < 0) return
    if (xml.startsWith('<!--', start)) { at = until('-->', start + 4) + 3; continue }
    if (xml.startsWith('<![CDATA[', start)) {
      const end = until(']]>', start)
      if (text) text(xml.slice(start + 9, end))
      at = end + 3
      continue
    }
    if (xml[start + 1] === '?') { at = until('?>', start) + 2; continue }
    if (xml[start + 1] === '!') throw broken()
    let end = start + 1
    for (;;) {
      const c = xml[end]
      if (c === undefined) throw broken()
      if (c === '>') break
      end = c === '"' || c === '\'' ? until(c, end + 1) + 1 : end + 1
    }
    at = end + 1
    if (xml[start + 1] === '/') { close(local(xml.slice(start + 2, end).trim())); continue }
    const empty = xml[end - 1] === '/'
    const inside = xml.slice(start + 1, empty ? end - 1 : end)
    const space = inside.search(/\s/)
    const name = local(space < 0 ? inside : inside.slice(0, space))
    open(name, () => (space < 0 ? {} : attributes(inside.slice(space))))
    if (empty) close(name)
  }
}

// Excel writes characters XML can't hold as _x000D_
const unescaped = (text) => text.replace(/_x([0-9a-f]{4})_/gi, (all, hex) => String.fromCharCode(parseInt(hex, 16)))

/** Collects the text of <t> in <si> or <is>: all runs of rich text, without the reading aids of <rPh>. */
function textReader () {
  let [parts, inText, aside] = [[], false, 0]
  return {
    start () { [parts, inText, aside] = [[], false, 0] },
    open (name) { if (name === 't') inText = true; else if (name === 'rPh') aside += 1 },
    close (name) { if (name === 't') inText = false; else if (name === 'rPh') aside -= 1 },
    text (value) { if (inText && !aside) parts.push(value) },
    value: () => unescaped(parts.join(''))
  }
}

/* ---- parts of the workbook ---- */

function relations (zip, path) {
  const out = new Map()
  if (!zip.has(path)) return out
  const base = path.replace(/_rels\/[^/]*$/, '')
  scan(zip.read(path), {
    open (name, attrs) {
      if (name !== 'Relationship') return
      const { Id, Type = '', Target = '', TargetMode } = attrs()
      if (TargetMode === 'External') return
      const parts = []
      for (const p of (Target.startsWith('/') ? Target : `${base}${Target}`).split('/')) {
        if (p === '..') parts.pop()
        else if (p && p !== '.') parts.push(p)
      }
      out.set(Id, { type: Type.slice(Type.lastIndexOf('/') + 1), path: parts.join('/') })
    },
    close () {}
  })
  return out
}
const partOf = (rels, type) => ([...rels.values()].find((r) => r.type === type) || {}).path

function sheetList (zip, path) {
  const rels = relations(zip, path.replace(/([^/]+)$/, '_rels/$1.rels'))
  const sheets = []
  scan(zip.read(path), {
    open (name, attrs) {
      if (name !== 'sheet') return
      const { name: title = '', state, id } = attrs()
      const rel = rels.get(id)
      if (rel && rel.type === 'worksheet') sheets.push({ title, hidden: state === 'hidden' || state === 'veryHidden', path: rel.path })
      if (sheets.length > MAX_SHEETS) throw new FileError(TOO_BIG)
    },
    close () {}
  })
  return { sheets, strings: partOf(rels, 'sharedStrings'), styles: partOf(rels, 'styles') }
}

function sharedStrings (zip, path) {
  const out = []
  if (!path || !zip.has(path)) return out
  const reader = textReader()
  scan(zip.read(path), {
    open (name) { if (name === 'si') reader.start(); else reader.open(name) },
    close (name) { if (name === 'si') out.push(reader.value()); else reader.close(name) },
    text: reader.text
  })
  return out
}

/** The number format of each cell style. */
function numberFormats (zip, path) {
  const out = []
  if (!path || !zip.has(path)) return out
  let inside = false
  scan(zip.read(path), {
    open (name, attrs) {
      if (name === 'cellXfs') inside = true
      else if (inside && name === 'xf') out.push(Number(attrs().numFmtId || 0))
    },
    close (name) { if (name === 'cellXfs') inside = false }
  })
  return out
}

function place (ref) {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(ref || '')
  if (!m) throw broken()
  const column = [...m[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
  const row = Number(m[2])
  if (row < 1 || row > LAST_ROW || column >= LAST_COLUMN) throw broken()
  return { row, column }
}

const TEXT_FIX = 'Format the cell as Text (Home > Number Format > Text) and type it again.'
const problem = (text) => ({ problem: text })

// Dates, percentages and amounts are stored as bare numbers, so what the person sees isn't what is in the file.
function numberValue (raw, format) {
  const n = Number(raw)
  if (!Number.isFinite(n)) throw broken()
  const plain = format === 0 || format === 49 || (format === 1 && Number.isInteger(n))
  return plain ? String(n) : problem(`Excel turned this into a date, percentage or other special number. ${TEXT_FIX}`)
}

function cellValue ({ type, format, raw, inline, formula }, strings) {
  if (type === 'inlineStr') return inline
  // an empty text is a real result of a formula; any other type needs a value
  if (raw === null || (type !== 'str' && raw.trim() === '')) return formula ? problem('This is a formula without a saved result. Replace it with plain text.') : ''
  if (type === 's') {
    const i = Number(raw)
    if (!Number.isInteger(i) || i < 0 || i >= strings.length) throw broken()
    return strings[i]
  }
  if (type === 'str') return unescaped(raw)
  if (type === 'b') return raw.trim() === '1' ? 'TRUE' : 'FALSE'
  if (type === 'e') return problem(`This cell shows an error (${raw.slice(0, 20)}). Replace it with plain text.`)
  if (type === 'd') return problem(`Excel turned this into a date. ${TEXT_FIX}`)
  return numberValue(raw, format)
}

/** One worksheet as { rows: [{ row, cells: Map(column -> text or { problem }) }], merges, formulas }. */
function readSheet (zip, path, strings, formats, total) {
  const rows = []
  const merges = []
  const reader = textReader()
  let [row, column, cell, rowNumber, inValue, formulas] = [null, -1, null, 0, false, 0]
  const add = (value) => {
    if (typeof value === 'string' && value.trim() === '') return
    if (!row.cells.size) rows.push(row)
    row.cells.set(column, value)
    total.cells += 1
    total.chars += typeof value === 'string' ? value.length : 0
    if (total.cells > MAX_CELLS || total.chars > MAX_CHARS || rows.length > MAX_ROWS) throw new FileError(TOO_BIG)
  }
  scan(zip.read(path), {
    open (name, attrs) {
      if (name === 'row') {
        const { r } = attrs()
        const next = r === undefined ? rowNumber + 1 : Number(r)
        // rows are in order; a repeated number would make two rows look like one
        if (!Number.isInteger(next) || next <= rowNumber || next > LAST_ROW) throw broken()
        rowNumber = next
        row = { row: rowNumber, cells: new Map() }
        column = -1
      } else if (name === 'c') {
        if (!row) throw broken()
        const { r, t = 'n', s } = attrs()
        if (r === undefined) column += 1
        else {
          const at = place(r)
          if (at.row !== rowNumber || at.column <= column) throw broken()
          column = at.column
        }
        cell = { type: t, format: formats[Number(s || 0)] || 0, raw: null, inline: '', formula: false }
      } else if (name === 'mergeCell') {
        const [from, to] = String(attrs().ref || '').split(':').map(place)
        if (to) merges.push({ from, to })
        if (merges.length > MAX_MERGES) throw new FileError(TOO_BIG)
      } else if (cell) {
        if (name === 'v') { inValue = true; cell.raw = '' } else if (name === 'f') cell.formula = true
        else if (name === 'is') reader.start()
        else reader.open(name)
      }
    },
    close (name) {
      if (name === 'row') row = null
      else if (name === 'c' && cell) {
        if (cell.formula) formulas += 1
        add(cellValue(cell, strings))
        cell = null
      } else if (name === 'v') inValue = false
      else if (name === 'is' && cell) cell.inline = reader.value()
      else if (cell) reader.close(name)
    },
    text (value) {
      if (!cell) return
      if (inValue) cell.raw += value
      else reader.text(value)
    }
  })
  return { rows, merges, formulas }
}

/** The worksheets as [{ title, hidden, rows, merges, formulas }]. */
function readXlsx (bytes) {
  const zip = openZip(bytes)
  const workbook = partOf(relations(zip, '_rels/.rels'), 'officeDocument')
  if (!workbook || !zip.has(workbook)) throw new FileError('This isn\'t an Excel workbook (.xlsx) or a CSV file. Open it in Excel, save it as an Excel Workbook (.xlsx), and send that file.')
  const { sheets, strings: stringsPath, styles } = sheetList(zip, workbook)
  const strings = sharedStrings(zip, stringsPath)
  const formats = numberFormats(zip, styles)
  const total = { cells: 0, chars: 0 }
  return sheets.map((s) => ({ title: s.title, hidden: s.hidden, ...readSheet(zip, s.path, strings, formats, total) }))
}

module.exports = { readXlsx }
