// CSV files as every download makes them, shared by the admin viewer and the actions. No Node modules here: the viewer
// bundles this file.

// Neutralise spreadsheet formula injection: respondent-supplied text starting with = + - @ is prefixed with '.
const cell = (v) => {
  let s = v === null || v === undefined ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

function toCsv (columns, rows) {
  const head = columns.map((c) => cell(c.label)).join(',')
  const body = rows.map((r) => columns.map((c) => cell(c.value(r))).join(','))
  return [head, ...body].join('\r\n')
}

/** The content of the file; the byte order mark makes Excel read it as UTF-8. */
const fileText = (csv) => `\ufeff${csv}`

module.exports = { toCsv, fileText }
