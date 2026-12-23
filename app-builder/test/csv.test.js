const { toCsv, fileText } = require('../actions/lib/csv')

const one = (value) => toCsv([{ label: 'A', value: (r) => r.a }], [{ a: value }])

test.each([
  ['=1+1', '"\'=1+1"'],
  ['+1', '"\'+1"'],
  ['-1', '"\'-1"'],
  ['@SUM(A1)', '"\'@SUM(A1)"'],
  ['\t=1', '"\'\t=1"'],
  ['\r=1', '"\'\r=1"'],
  ['="x"', '"\'=""x"""'],
  ['a=b', '"a=b"'],
  ['say "hi", ok', '"say ""hi"", ok"'],
  ['one\ntwo\r\nthree', '"one\ntwo\r\nthree"'],
  [0, '"0"'],
  [null, '""'],
  [undefined, '""']
])('the value %j is written as %s', (value, cell) => {
  expect(one(value)).toBe(`"A"\r\n${cell}`)
})

test('columns, rows and the byte order mark', () => {
  const columns = [{ label: 'Say "A"', value: (r) => r[0] }, { label: '=B', value: (r) => r[1] }]
  expect(fileText(toCsv(columns, [['1', '2'], ['3', '4']]))).toBe('\ufeff"Say ""A""","\'=B"\r\n"1","2"\r\n"3","4"')
})
