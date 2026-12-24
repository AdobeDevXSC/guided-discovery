const { TYPE_LABELS, questionTable, templateTable } = require('../actions/lib/question-csv')
const { TYPE_OF_DISPLAY } = require('../actions/lib/questions')

const cells = ({ columns, rows }) => rows.map((r) => Object.fromEntries(columns.map((c) => [c.label, c.value(r)])))

const channels = {
  questionId: 'channels', section: 'estate', sectionTitle: 'Current estate', title: 'Which channels?', help: 'All that apply', display: 'chips-multi', required: true, options: [{ id: 'web', label: 'Web' }, { id: 'app', label: 'App | mobile' }]
}

test('a question row keeps its keys, text, type and options', () => {
  expect(cells(questionTable([channels]))).toEqual([{
    Section: 'Current estate',
    'Section key': 'estate',
    Question: 'Which channels?',
    'Question key': 'channels',
    'Help text': 'All that apply',
    'Answer type': 'Multiple choice',
    Required: 'Yes',
    Options: 'web | Web\napp | App | mobile'
  }])
})

test('custom layouts add their choices and source question', () => {
  const perItem = { questionId: 'gaps', section: 'estate', title: 'Gaps?', display: 'per-item', itemsFrom: 'channels', choices: [{ id: 'gap', label: 'Gap' }] }
  const [first, second] = cells(questionTable([channels, perItem]))
  expect(first['Choices for each option']).toBe('')
  expect(second).toMatchObject({ Section: 'Current estate', 'Answer type': 'Choice per item', 'Choices for each option': 'gap | Gap', 'Options come from question': 'channels' })
})

test('every row of a section has the title that visitors see', () => {
  const q = (questionId, order, sectionTitle, more) => ({ questionId, section: 's', sectionOrder: 0, order, sectionTitle, title: questionId, display: 'text', ...more })
  const titles = (list) => new Set(cells(questionTable(list)).map((r) => r.Section))
  expect(titles([q('c', 2, 'Later'), q('b', 1, 'Shown'), q('a', 0, 'Old', { retired: true })])).toEqual(new Set(['Shown']))
  // the CJA pages call this one Discovery until it is renamed
  expect(titles([q('a', 0, 'Start here · Technology-agnostic'), q('b', 1, 'Discovery')])).toEqual(new Set(['Discovery']))
  expect(titles([q('a', 0, 'Your goals'), q('b', 1, 'Discovery')])).toEqual(new Set(['Your goals']))
})

test('a Retired column is added only when a question is retired', () => {
  const gone = { ...channels, questionId: 'gone', retired: true }
  expect(cells(questionTable([channels, gone])).map((r) => r.Retired)).toEqual(['No', 'Yes'])
  expect(questionTable([channels, { ...channels, retired: false }]).columns.map((c) => c.label)).toEqual(questionTable([channels]).columns.map((c) => c.label))
})

test('the template has the same columns and only guidance rows', () => {
  const template = templateTable()
  expect(template.columns.map((c) => c.label)).toEqual(questionTable([]).columns.map((c) => c.label))
  const rows = cells(template)
  expect(rows.every((r) => ['NOTE', 'EXAMPLE'].includes(r.Section))).toBe(true)
  expect(rows.filter((r) => r.Section === 'EXAMPLE').map((r) => r['Answer type'])).toEqual(['Multiple choice', 'Single choice', 'Free text'])
})

test('every answer type in the bank has a label', () => {
  expect(Object.keys(TYPE_LABELS).sort()).toEqual(Object.keys(TYPE_OF_DISPLAY).sort())
})
