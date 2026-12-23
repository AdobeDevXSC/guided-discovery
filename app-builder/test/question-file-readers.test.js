const { deflateSync } = require('node:zlib')
const { readFile, readText, COLUMNS } = require('../actions/mcp/import/table')
const { FileError } = require('../actions/mcp/import/errors')
const { MAX_PART_BYTES } = require('../actions/mcp/import/limits')
const { workbook, sheetXml, csvOf } = require('./fixtures/xlsx')

const HEAD = ['Section', 'Section key', 'Question', 'Question key', 'Help text', 'Answer type', 'Required', 'Options']
const row = (title, more = {}) => HEAD.map((h) => ({ Section: 'Goals', Question: title, 'Answer type': 'Free text', ...more })[h] || '')
const titles = (table) => table.rows.map((r) => r.values.Question)
const book = (cells, sheet = {}, parts) => workbook([{ name: 'Sheet1', rows: [HEAD, ...cells], ...sheet }], parts)
const inTitle = (xml) => book([row({ xml })])
const refuses = (bytes) => {
  try { readFile(bytes) } catch (e) {
    expect(e).toBeInstanceOf(FileError)
    return e.message
  }
  throw Error('the file was accepted')
}

test('knows every column of the downloads', () => {
  expect(COLUMNS).toEqual([...HEAD, 'Choices for each option', 'Options come from question', 'Retired'])
})

describe('CSV', () => {
  const tricky = 'Is "this", or; that\tok?\nSecond line, café €'
  test.each([[',', '\r\n'], [';', '\r\n'], ['\t', '\n'], [',', '\r']])('reads delimiter %j with line end %j, quotes and new lines in cells', (delimiter, end) => {
    const text = csvOf([HEAD, row(tricky), row('Next')], { delimiter, end })
    const table = readFile(Buffer.from(`\ufeff${text}`))
    expect(titles(table)).toEqual([tricky, 'Next'])
    expect(table.rows.map((r) => r.row)).toEqual([2, 3])
    expect(titles(readText(text))).toEqual([tricky, 'Next'])
  })

  test('refuses text that isn\'t Unicode instead of guessing the letters, and reads UTF-16', () => {
    const text = csvOf([HEAD, row('Où est le café · ici?')], { delimiter: ';' })
    const bytes = (special) => Buffer.from([...text].map((c) => special[c] || c.charCodeAt(0)))
    for (const file of [bytes({}), bytes({ ù: 0x9d, é: 0x8e, '·': 0xe1 })]) { // Windows-1252, Mac Roman
      expect(refuses(file)).toContain('"CSV UTF-8" or "Excel Workbook (.xlsx)"')
    }
    for (const file of [Buffer.from(`\ufeff${text}`, 'utf16le'), Buffer.from(`\ufeff${text}`, 'utf16le').swap16()]) {
      expect(titles(readFile(file))).toEqual(['Où est le café · ici?'])
    }
  })

  test('counts rows as Excel shows them: blank ones too, a sep= line not', () => {
    const text = `sep=;\r\n${csvOf([HEAD, row('One')], { delimiter: ';' })}\r\n;;;;;;;\r\n\r\n${row('Two').join(';')}\r\n`
    expect(readText(text).rows.map((r) => r.row)).toEqual([2, 5])
  })

  test.each([
    ['no question list', 'a,b\n1,2', 'No list of questions'],
    ['a missing column', 'Section,Question,Answer type\nA,B,C', '"Question key"'],
    ['a column twice', `${HEAD.join()},Question\n`, 'two columns named "Question"'],
    ['an open quote', `${HEAD.join()}\nGoals,,"Never closed`, 'Row 2'],
    ['binary data', `${HEAD.join()}\n\0`, 'isn\'t a CSV'],
    ['too many rows', `${HEAD.join()}\n${'a,b\n'.repeat(5001)}`, 'far more'],
    ['too many cells', `${HEAD.join()}\n${`${'a,'.repeat(100)}\n`.repeat(700)}`, 'far more']
  ])('refuses %s in plain words', (what, text, message) => {
    expect(refuses(Buffer.from(text))).toContain(message)
  })

  test('mentions unknown columns, and text that has shifted out of the columns is a problem', () => {
    const table = readText(`${HEAD.join()},Owner\n${row('One').join()},Ada\n${row('Two').join()},Ada,Oops`)
    expect(table.notes.join()).toContain('"Owner"')
    expect(table.rows[0].problems).toEqual([])
    expect(table.rows[1].problems.join()).toContain('Column J has text but no heading')
  })
})

describe('Excel', () => {
  test('reads shared, inline and rich text, numbers, yes/no and the stored result of formulas', () => {
    const table = readFile(book([
      row('Plain & <simple>\nsecond line'),
      row({ xml: (r) => `<c r="${r}" t="inlineStr"><is><r><rPr><b/></rPr><t>Rich </t></r><r><t xml:space="preserve">te&#120;t</t></r><rPh sb="0" eb="1"><t>aside</t></rPh></is></c>` }),
      row({ xml: (r) => `<c r="${r}" t="str"><f>HYPERLINK("http://x","y")</f><v>Result</v></c>` }),
      row({ xml: (r) => `<c r="${r}"><v>4.5</v></c>` }),
      row({ xml: (r) => `<c r="${r}" t="b"><v>1</v></c>` }),
      row({ xml: (r) => `<c r="${r}" t="inlineStr"><is><t>a_x000D_\nb<![CDATA[<c>]]></t></is></c>` })
    ]))
    expect(titles(table)).toEqual(['Plain & <simple>\nsecond line', 'Rich text', 'Result', '4.5', 'TRUE', 'a\nb<c>'])
    expect(table.notes.join()).toContain('formulas')
    expect(table.rows.flatMap((r) => r.problems)).toEqual([])
  })

  test('a cell with an empty value is an empty cell, and the rest of the file is read', () => {
    const empty = [
      (r) => `<c r="${r}"><v></v></c>`, (r) => `<c r="${r}"><v/></c>`, (r) => `<c r="${r}" t="s"><v></v></c>`, (r) => `<c r="${r}" t="b"><v> </v></c>`,
      (r) => `<c r="${r}" t="str"><f>""</f><v></v></c>` // how Excel saves a formula with an empty text as its result
    ]
    const table = readFile(book(empty.map((xml) => row('Asked?', { 'Help text': { xml } }))))
    expect(table.rows.map((r) => [r.values.Question, r.values['Help text'] || '', r.problems])).toEqual(empty.map(() => ['Asked?', '', []]))
  })

  test.each([
    ['a date', (r) => `<c r="${r}" s="1"><v>45000</v></c>`, 'date'],
    ['an ISO date', (r) => `<c r="${r}" t="d"><v>2026-01-01</v></c>`, 'date'],
    ['a percentage', (r) => `<c r="${r}" s="2"><v>0.5</v></c>`, 'percentage'],
    ['a rounded number', (r) => `<c r="${r}" s="4"><v>0.5</v></c>`, 'special number'],
    ['an error', (r) => `<c r="${r}" t="e"><v>#REF!</v></c>`, '#REF!'],
    ['a formula without a result', (r) => `<c r="${r}"><f>1+1</f></c>`, 'formula without a saved result'],
    ['a formula with an empty result', (r) => `<c r="${r}"><f>1+1</f><v></v></c>`, 'formula without a saved result']
  ])('%s is a problem of its row, never a guess', (what, xml, message) => {
    const [r] = readFile(inTitle(xml)).rows
    expect(r.row).toBe(2)
    expect(r.problems.join()).toMatch(/^Column "Question": /)
    expect(r.problems.join()).toContain(message)
  })

  test('uses the one visible sheet with questions, and asks when that isn\'t clear', () => {
    const questions = { name: 'Q', rows: [HEAD, row('One')] }
    const other = { name: 'Notes', rows: [['Just notes']] }
    expect(titles(readFile(workbook([other, questions, { ...questions, name: 'Old', state: 'hidden' }])))).toEqual(['One'])
    expect(refuses(workbook([questions, { ...questions, name: 'Q2' }]))).toContain('"Q", "Q2"')
    expect(refuses(workbook([other, { ...questions, state: 'veryHidden' }]))).toContain('hidden sheet: "Q"')
    expect(refuses(workbook([other]))).toContain('No list of questions')
  })

  test('merged cells among the questions are a problem, elsewhere they aren\'t', () => {
    const merged = (ref) => readFile(book([row('One'), row('Two')], { after: `<mergeCells><mergeCell ref="${ref}"/></mergeCells>` })).rows.flatMap((r) => r.problems)
    expect(merged('A2:A3').join()).toContain('A2 to A3 are merged')
    expect(merged('K2:L3')).toEqual([])
    expect(merged('A10:A12')).toEqual([])
  })

  test('refuses old and protected Excel files, other zips and damaged ones', () => {
    expect(refuses(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2]))).toContain('password')
    expect(refuses(workbook([], { '_rels/.rels': null }))).toContain('isn\'t an Excel workbook')
    const good = book([row('One')])
    expect(refuses(good.subarray(0, good.length - 40))).toContain('can\'t be read')
    expect(refuses(Buffer.from('PK\x03\x04nonsense'))).toContain('can\'t be read')
    expect(refuses(Buffer.alloc(0))).toContain('empty')
  })
})

describe('hostile Excel files', () => {
  const quick = (bytes) => {
    const start = Date.now()
    const message = refuses(bytes)
    expect(Date.now() - start).toBeLessThan(5000)
    return message
  }

  test('a zip bomb is refused before it is unpacked', () => {
    const bytes = book([row('One')], {}, { 'xl/sharedStrings.xml': new Uint8Array(MAX_PART_BYTES + 1) })
    expect(bytes.length).toBeLessThan(100000)
    expect(quick(bytes)).toContain('far more')
  })

  test('a bomb spread over several sheets is refused', () => {
    const xml = `<worksheet><sheetData/>${' '.repeat(9 * 1024 * 1024)}</worksheet>`
    expect(quick(workbook(['A', 'B', 'C'].map((name) => ({ name, xml }))))).toContain('far more')
  })

  test('a bomb that lies about its size yields no more than it said', () => {
    const real = Buffer.from(`${sheetXml([HEAD, row('One')], new Map())}${' '.repeat(5000000)}`)
    const bytes = book([row('One')], {}, { 'xl/worksheets/sheet1.xml': new Uint8Array(real) })
    // the unpacked size is written in the local header and in the directory
    const size = Buffer.alloc(4)
    size.writeUInt32LE(real.length)
    const small = Buffer.alloc(4)
    small.writeUInt32LE(100)
    let at = -1
    let count = 0
    while ((at = bytes.indexOf(size, at + 1)) >= 0) { small.copy(bytes, at); count += 1 }
    expect(count).toBe(2)
    expect(deflateSync(real).length).toBeGreaterThan(100)
    expect(quick(bytes)).toMatch(/can't be read|No list/)
  })

  test('document types and unknown entities are refused, so entities can\'t multiply or open files', () => {
    const dtd = '<!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b SYSTEM "file:///etc/passwd">]>'
    const sheet = sheetXml([HEAD, row('One')], new Map())
    expect(quick(book([], { xml: `${dtd}${sheet}` }))).toContain('can\'t be read')
    expect(quick(inTitle((r) => `<c r="${r}" t="inlineStr"><is><t>&b;</t></is></c>`))).toContain('can\'t be read')
  })

  test('one text repeated in many cells, far away cells and many cells are refused', () => {
    const long = 'x'.repeat(30000)
    expect(quick(book(Array(60).fill(row(long))))).toContain('far more')
    expect(quick(book([], { xml: '<worksheet><sheetData><row r="99999999"><c r="A99999999"><v>1</v></c></row></sheetData></worksheet>' }))).toContain('can\'t be read')
    expect(quick(book(Array(5100).fill(row('x'))))).toContain('far more')
  })

  test('a malformed ZIP64 file ends quickly', () => {
    const bytes = book([row('One')])
    const entry = bytes.indexOf(Buffer.from('PK\x01\x02'))
    bytes.fill(0xff, entry + 20, entry + 28)
    bytes.fill(0xff, entry + 42, entry + 46)
    expect(quick(bytes)).toContain('can\'t be read')
  })

  test('markup made to be slow or broken ends quickly', () => {
    const wrap = (inside) => book([], { xml: `<worksheet><sheetData><row r="1">${inside}</row></sheetData></worksheet>` })
    expect(quick(wrap(`<c ${'a '.repeat(500000)}>`))).toContain('can\'t be read')
    expect(quick(wrap('<c r="A1"'.repeat(200000)))).toContain('can\'t be read')
    expect(quick(wrap('<!--'.repeat(500000)))).toContain('can\'t be read')
    expect(quick(wrap(`<c r="A1" t="inlineStr"><is><t>${'&'.repeat(500000)}</t></is></c>`))).toContain('can\'t be read')
    expect(quick(wrap('<c r="__proto__"><v>1</v></c>'))).toContain('can\'t be read')
  })

  test('links out of the workbook are never followed, and row numbers can\'t repeat', () => {
    const rels = '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="file:///etc/passwd" TargetMode="External"/></Relationships>'
    expect(refuses(book([row('One')], {}, { 'xl/_rels/workbook.xml.rels': rels }))).toContain('No list')
    expect(refuses(book([], { xml: '<worksheet><sheetData><row r="2"/><row r="2"/></sheetData></worksheet>' }))).toContain('can\'t be read')
  })
})
