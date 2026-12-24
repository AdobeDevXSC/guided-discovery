// Builds small Excel workbooks for tests, the way Excel writes them.
const { zipSync, strToU8 } = require('fflate')

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const letter = (i) => (i > 25 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26))

/** Sheet XML. A cell is text (as a shared string), null for none, or { xml(ref) } for anything else. */
function sheetXml (rows, strings, after = '') {
  const body = rows.map((cells, r) => `<row r="${r + 1}">${cells.map((c, i) => {
    const ref = `${letter(i)}${r + 1}`
    if (c === null || c === '') return ''
    if (typeof c === 'object') return c.xml(ref)
    if (!strings.has(c)) strings.set(c, strings.size)
    return `<c r="${ref}" t="s"><v>${strings.get(c)}</v></c>`
  }).join('')}</row>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<worksheet xmlns="${MAIN}"><sheetData>${body}</sheetData>${after}</worksheet>`
}

/** `sheets`: [{ name, rows, state?, after?, xml? }]. `parts` replaces or adds files; null leaves one out. */
function workbook (sheets, parts = {}) {
  const strings = new Map()
  const files = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': `<Relationships><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ''} r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rIdS" Type="${REL}/sharedStrings" Target="/xl/sharedStrings.xml"/><Relationship Id="rIdT" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${MAIN}"><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="9"/><xf numFmtId="49"/><xf numFmtId="1"/></cellXfs></styleSheet>`
  }
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = s.xml || sheetXml(s.rows, strings, s.after) })
  files['xl/sharedStrings.xml'] = `<sst xmlns="${MAIN}">${[...strings.keys()].map((t) => `<si><t xml:space="preserve">${esc(t)}</t></si>`).join('')}</sst>`
  Object.assign(files, parts)
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).filter(([, v]) => v !== null).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v]))))
}

/** The cells of a downloaded CSV: every cell is quoted there. */
function cellsOf (csv) {
  const rows = [[]]
  for (const [, cell, end] of csv.replace(/^\ufeff/, '').matchAll(/"((?:[^"]|"")*)"(,|\r\n|$)/g)) {
    rows[rows.length - 1].push(cell.replace(/""/g, '"'))
    if (end === '\r\n') rows.push([])
  }
  return rows.filter((r) => r.length)
}
const csvOf = (rows, { delimiter = ',', end = '\r\n' } = {}) => rows.map((r) => r.map((c) => (/["\n\r;,\t]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(delimiter)).join(end)

module.exports = { workbook, sheetXml, cellsOf, csvOf }
