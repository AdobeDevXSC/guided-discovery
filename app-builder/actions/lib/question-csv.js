// The question list as spreadsheet rows, shared by the admin viewer's downloads and anything else
// that hands out or reads the same file. No Node modules here: the viewer bundles this file.
//
// Options are one per line, "key | Label". In a new assessment the key can be left out.
// Template rows whose Section is EXAMPLE or NOTE are guidance, not questions.

const TYPE_LABELS = {
  'cards-single': 'Single choice',
  'chips-single': 'Single choice',
  slider: 'Single choice (slider)',
  'cards-multi': 'Multiple choice',
  'chips-multi': 'Multiple choice',
  swipe: 'Multiple choice (swipe)',
  inventory: 'Multiple choice (inventory)',
  text: 'Free text',
  sort: 'Choice per option',
  'per-item': 'Choice per item',
  'owner-cards': 'Owner per option'
}

const lines = (list) => (list || []).map((o) => `${o.id} | ${o.label || ''}`).join('\n')

const COLUMNS = [
  { label: 'Section', value: (q) => q.sectionTitle || q.section },
  { label: 'Section key', value: (q) => q.section },
  { label: 'Question', value: (q) => q.title },
  { label: 'Question key', value: (q) => q.questionId },
  { label: 'Help text', value: (q) => q.help },
  { label: 'Answer type', value: (q) => TYPE_LABELS[q.display] || q.display },
  { label: 'Required', value: (q) => (q.required ? 'Yes' : 'No') },
  { label: 'Options', value: (q) => lines(q.options) }
]
// added only when a question uses them: the first two are for custom layouts
const EXTRA_COLUMNS = [
  { label: 'Choices for each option', used: (q) => (q.choices || []).length > 0, value: (q) => lines(q.choices) },
  { label: 'Options come from question', used: (q) => Boolean(q.itemsFrom), value: (q) => q.itemsFrom },
  { label: 'Retired', used: (q) => q.retired === true, value: (q) => (q.retired === true ? 'Yes' : 'No') }
]

// The CJA pages have this heading of their own for a section whose saved title nobody has changed.
const PAGE_HEADINGS = { 'Start here · Technology-agnostic': 'Discovery' }
const pageHeading = (title) => PAGE_HEADINGS[title] || title

/**
 * The title that visitors see for each section, as a Map by section key. Questions of one section can have different
 * titles saved, because they were added at different times; the pages show the one of the first question in use.
 */
function sectionTitlesOf (questions) {
  const titles = new Map()
  const inOrder = [...questions].sort((a, b) => Boolean(a.retired) - Boolean(b.retired) || (a.sectionOrder - b.sectionOrder) || (a.order - b.order) || 0)
  for (const q of inOrder) {
    const title = q.sectionTitle || q.section
    if (!titles.has(q.section)) titles.set(q.section, pageHeading(title))
  }
  return titles
}

const table = (columns, rows) => ({ columns: columns.map(({ label, value }) => ({ label, value })), rows })

/** Every question given, in page order, with one title per section: { columns:[{label, value(row)}], rows }. */
function questionTable (questions) {
  const titles = sectionTitlesOf(questions)
  return table([...COLUMNS, ...EXTRA_COLUMNS.filter((c) => questions.some(c.used))], questions.map((q) => ({ ...q, sectionTitle: titles.get(q.section) })))
}

const NOTES = [
  'Add one row per question below the examples. Rows marked NOTE or EXAMPLE are not questions; you can delete them.',
  'Questions appear in the order of the rows. Give questions in the same section the same Section name.',
  'Answer type is one of: Single choice, Multiple choice, Free text.',
  'Options: one per line in the same cell (Alt+Enter in Excel on Windows, Option+Return on a Mac). Leave empty for Free text.',
  'Leave Section key and Question key empty to have them created for you. Keys cannot change once saved.',
  'Do not add contact questions such as name, email or company. Every assessment already asks for them.'
]
const EXAMPLES = [
  { title: 'Which channels do you sell through?', help: 'Choose all that apply', display: 'chips-multi', required: true, options: ['Website', 'Mobile app', 'Stores', 'Marketplaces'] },
  { title: 'How often do you update your website?', display: 'chips-single', required: true, options: ['Every day', 'Every week', 'Less often'] },
  { title: 'What would you most like to improve?', display: 'text', required: false, options: [] }
]

/** The blank file for a new assessment: guidance and example rows, same columns as questionTable. */
function templateTable () {
  const byLabel = {
    Section: (r) => (r.note ? 'NOTE' : 'EXAMPLE'),
    'Section key': () => '',
    Question: (r) => r.note || r.title,
    'Question key': () => '',
    Options: (r) => (r.options || []).join('\n')
  }
  const columns = COLUMNS.map((c) => ({
    label: c.label,
    value: byLabel[c.label] || ((r) => (r.note ? '' : c.value(r)))
  }))
  return table(columns, [...NOTES.map((note) => ({ note })), ...EXAMPLES])
}

module.exports = { TYPE_LABELS, pageHeading, sectionTitlesOf, questionTable, templateTable }
