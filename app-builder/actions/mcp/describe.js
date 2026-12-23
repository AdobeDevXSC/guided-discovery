// Changes to content in plain words. The assistant repeats what is here to people who aren't developers.
const { diffQuestions, diffSkill, diffPrompt, diffTemplate } = require('../lib/versions-diff')
const { TYPE_LABELS } = require('../lib/question-csv')
const { CODE_CONTROLLED } = require('../lib/code-controlled-questions')
const { plainReason } = require('./page-reasons')
const { inline, plural } = require('./text')

const DIFFS = { questions: diffQuestions, skill: diffSkill, prompt: diffPrompt, template: diffTemplate }
const diffOf = (kind, before, after) => DIFFS[kind](before, after)

const quote = (text) => `"${inline(text)}"`
const label = (o) => quote(o.label || o.key)
const typeOf = (q) => TYPE_LABELS[q.display] || q.display
const byId = (content) => new Map(((content && content.questions) || []).map((q) => [q.questionId, q]))

/* ---- questions ---- */

const FIELDS = {
  title: 'Wording', help: 'Help text', groupHeading: 'Heading above the question', guidedTitle: 'Short title', noteLabel: 'Label before each note',
  outsideTitle: 'Title of the extra options', outsideMessage: 'Message about the extra options'
}

function fieldLines (f, q) {
  if (f.field === 'options' || f.field === 'choices') {
    const one = f.field === 'options' ? 'option' : 'choice'
    const list = ((q && q[f.field]) || []).map((o) => quote(o.label)).join(', ')
    return [
      ...f.relabelled.map((o) => `The ${one} ${quote(o.before)} now reads ${quote(o.after)}`),
      ...f.added.map((o) => `New ${one}: ${label(o)}`),
      ...f.removed.map((o) => `Without the ${one} ${label(o)}`),
      ...(f.reordered ? [`The ${one}s are in a new order${list ? `: ${list}` : ''}`] : []),
      ...(f.settingsChanged.length ? [`Settings behind ${plural(f.settingsChanged.length, one)} changed`] : [])
    ]
  }
  if (f.field === 'required') return [f.after ? 'An answer is now required' : 'An answer is no longer required']
  if (FIELDS[f.field] && [f.before, f.after].every((v) => v === null || typeof v === 'string')) {
    if (!f.before) return [`${FIELDS[f.field]} added: ${quote(f.after)}`]
    if (!f.after) return [`${FIELDS[f.field]} removed (it was ${quote(f.before)})`]
    return [`${FIELDS[f.field]} was: ${quote(f.before)}`, `${FIELDS[f.field]} is now: ${quote(f.after)}`]
  }
  return ['A setting that isn\'t wording changed']
}

const nameLine = (q) => `${quote(q.title)} (key: ${q.question})`

const orderIn = (content, section) => content.questions
  .filter((q) => q.section === section && !q.retired)
  .sort((a, b) => a.order - b.order)
  .map((q, i) => `${i + 1}. ${quote(q.title)}`).join(' ')

function newQuestionLines (q) {
  return [
    `    Answer type: ${typeOf(q)}. ${q.required ? 'An answer is required.' : 'An answer is optional.'}`,
    ...(q.help ? [`    Help text: ${quote(q.help)}`] : []),
    ...((q.options || []).length ? [`    Options: ${q.options.map((o) => quote(o.label)).join(', ')}`] : [])
  ]
}

// `rows` (question key -> row in a spreadsheet) is said before each question.
// `keepsLater`: "removed" can only mean added live after the draft began, and publishing keeps those.
function questionsText (diff, before, after, { keepsLater, rows } = {}) {
  const named = (q) => `${rows && rows.has(q.question) ? `Row ${rows.get(q.question)}: ` : ''}${nameLine(q)}`
  const now = byId(after)
  const sections = new Map([...((before && before.questions) || []), ...((after && after.questions) || [])].map((q) => [q.section, q.sectionTitle || q.section]))
  const groups = [
    ['NEW QUESTIONS', diff.added.flatMap((q) => [`- ${named(q)}, in the section ${quote(sections.get(q.section))}`, ...(now.has(q.question) ? newQuestionLines(now.get(q.question)) : [])])],
    ['CHANGED QUESTIONS', diff.changed.flatMap((q) => [`- ${named(q)}`, ...q.fields.flatMap((f) => fieldLines(f, now.get(q.question))).map((l) => `    ${l}`)])],
    ['RETIRED QUESTIONS (no longer asked, saved answers are kept)', diff.retired.map((q) => `- ${named(q)}`)],
    ['QUESTIONS BROUGHT BACK', diff.unretired.map((q) => `- ${named(q)}`)],
    ['MOVED QUESTIONS', [
      ...diff.moved.map((q) => `- ${named(q)}: from place ${q.from} to place ${q.to} in the section ${quote(sections.get(q.section))}`),
      ...[...new Set(diff.moved.map((q) => q.section))].map((s) => `  New order in ${quote(sections.get(s))}: ${orderIn(after, s)}`)
    ]],
    ['SECTIONS', [
      ...diff.sections.added.map((s) => `- New section: ${quote(s.title)}`),
      ...diff.sections.renamed.map((s) => `- The section ${quote(s.before)} is now called ${quote(s.after)}`),
      ...diff.sections.moved.map((s) => `- The section ${quote(s.title)} moved from place ${s.from} to place ${s.to}`)
    ]],
    [keepsLater ? 'ADDED LIVE IN THE MEANTIME (kept as they are)' : 'NOT IN THIS VERSION', diff.removed.map((q) => `- ${named(q)}`)]
  ].filter(([, lines]) => lines.length)
  if (!groups.length) return diff.same ? 'No changes.' : 'Only the internal numbering changed. People see the same questions in the same order.'
  return groups.map(([title, lines]) => [title, ...lines].join('\n')).join('\n\n')
}

/* ---- texts ---- */

const LONG = 300
const AROUND = 80

// Of a long line that changed, only the part that differs with some text around it.
function trimmedPair (a, b) {
  if (a.length <= LONG && b.length <= LONG) return [a, b]
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  const from = Math.max(0, start - AROUND)
  const cut = (s) => {
    const to = Math.min(s.length, s.length - end + AROUND)
    return `${from ? '…' : ''}${s.slice(from, to)}${to < s.length ? '…' : ''}`
  }
  return [cut(a), cut(b)]
}

function textLines (diff, before, after) {
  const [a, b] = [before, after].map((t) => String(t || '').split('\n'))
  // without the content there is only the diff's own copy of a line, which may be cut
  const full = (l) => {
    const line = l.op === 'added' ? b[l.after - 1] : a[l.before - 1]
    return line === undefined || !line.startsWith(l.text.slice(0, 50)) ? l.text : line
  }
  const out = []
  let last = 0
  for (let i = 0; i < diff.lines.length;) {
    const l = diff.lines[i]
    if (l.op === 'same') {
      if (out.length && l.before > last + 1) out.push('  ...')
      out.push(`  ${l.text}`)
      last = l.before
      i += 1
      continue
    }
    const removed = []
    const added = []
    for (; i < diff.lines.length && diff.lines[i].op !== 'same'; i += 1) (diff.lines[i].op === 'removed' ? removed : added).push(diff.lines[i])
    if (removed.length) last = removed[removed.length - 1].before
    const olds = removed.map(full)
    const news = added.map(full)
    for (let k = 0; k < Math.min(olds.length, news.length); k += 1) [olds[k], news[k]] = trimmedPair(olds[k], news[k])
    out.push(...olds.map((t) => `- ${t}`), ...news.map((t) => `+ ${t}`))
  }
  if (diff.added + diff.removed > diff.lines.filter((l) => l.op !== 'same').length) out.push('  (There are more changes than can be listed here.)')
  return out
}

const CUT = 'Lines that start with - were taken out, lines that start with + were added.'

function longText (kind, diff, before, after) {
  const what = { skill: 'INSTRUCTIONS', prompt: 'PROMPT', template: 'TEMPLATE' }[kind]
  const old = before || {}
  const now = after || {}
  const parts = []
  if (diff.created) parts.push(`There was no ${kind} of its own before.`)
  if (diff.deleted) return kind === 'prompt' ? 'The prompt is removed.' : `There is no separate ${kind} any more. An assessment that can use the shared ${kind} goes back to that one.`
  if (diff.name) parts.push(`NAME\n${diff.name.before ? `Was: ${quote(diff.name.before)}\nIs now: ${quote(diff.name.after)}` : quote(diff.name.after)}`)
  if (!diff.text.same) parts.push(`${what} (${CUT})\n${textLines(diff.text, old.text, now.text).join('\n')}`)
  if (diff.files) {
    const at = (content, path) => ((content.files || []).find((f) => f.path === path) || {}).text || ''
    if (diff.files.added.length) parts.push(`FILES ADDED\n${diff.files.added.map((p) => `- ${p}: ${plural(at(now, p).length, 'character')}`).join('\n')}`)
    if (diff.files.removed.length) parts.push(`FILES REMOVED\n${diff.files.removed.map((p) => `- ${p}`).join('\n')}`)
    for (const f of diff.files.changed) parts.push(`FILE ${f.path} (${CUT})\n${textLines(f.text, at(old, f.path), at(now, f.path)).join('\n')}`)
    if (diff.files.reordered) parts.push('The files are in a new order.')
  }
  return parts.join('\n\n') || 'No changes.'
}

/** What `diff` changes, as text for inside block(). `before` and `after` are the contents it was made from. */
function changesText (kind, diff, before, after, options) {
  return kind === 'questions' ? questionsText(diff, before, after, options) : longText(kind, diff, before, after)
}

/* ---- notes about question changes ---- */

/** What the assessment page decides itself about the questions that a diff changes. */
function pageNotes (assessment, diff) {
  const notes = []
  const add = (q, wanted) => {
    for (const c of CODE_CONTROLLED) {
      if (c.assessment === assessment && c.question === q.question && c.section === q.section && wanted(c)) notes.push(`About ${quote(q.title)}: ${plainReason(c.reason)}`)
    }
  }
  for (const q of diff.changed) {
    const options = q.fields.find((f) => f.field === 'options')
    const relabelled = new Set(((options && options.relabelled) || []).map((o) => o.key))
    const added = Boolean(options && options.added.length)
    const wording = q.fields.some((f) => f.field === 'title' || f.field === 'help')
    add(q, (c) => {
      if (c.option) return relabelled.has(c.option)
      if (c.kind === 'text') return wording || relabelled.size > 0 || added
      if (c.kind === 'layout') return added || Boolean(options && options.reordered)
      if (c.kind === 'rule') return added || relabelled.size > 0 || q.fields.some((f) => f.field === 'title')
      return false
    })
  }
  for (const q of diff.moved) add(q, (c) => !c.option && (c.kind === 'layout' || c.kind === 'order'))
  for (const q of diff.retired) add(q, (c) => !c.option && c.kind === 'rule')
  return [...new Set(notes)]
}

/** The messages of warnings, each once. */
const warningLines = (warnings) => [...new Set((warnings || []).map((w) => inline(w.message)))]

/* ---- problems ---- */

const PROBLEM_FIELDS = {
  title: 'question wording', help: 'help text', options: 'options', required: 'required setting', sectionTitle: 'section title', section: 'section', questionId: 'question',
  text: 'text', name: 'name', files: 'resource files', position: 'position', type: 'answer type', prompt: 'prompt', note: 'note', retired: 'question', display: 'answer type'
}

// "options.2.label" and "questions.q1.title" as words
function fieldName (field) {
  const parts = field.split('.')
  let about = ''
  if ((parts[0] === 'questions' || parts[0] === 'questionIds') && parts.length > 1) {
    about = `question "${inline(parts[1])}"`
    parts.splice(0, 2)
    if (!parts.length) return about
  }
  const [name, index] = parts
  const what = name === 'options' && index !== undefined ? `option ${Number(index) + 1}` : PROBLEM_FIELDS[name] || 'content'
  return about ? `${about}, ${what}` : what
}

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1)

/** Errors by field, as the checks return them, in sentences. */
function problemLines (errors) {
  return Object.entries(errors).map(([field, message]) => `${capital(fieldName(field))}: ${inline(message).replace(/\.$/, '').replace(/^required$/, 'this can\'t be empty')}.`)
}

module.exports = { diffOf, changesText, pageNotes, warningLines, problemLines, quote }
