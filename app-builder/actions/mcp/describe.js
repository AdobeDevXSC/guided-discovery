// Changes to content in plain words. The assistant repeats what is here to people who aren't developers.
const { diffQuestions, diffSkill, diffPrompt, diffTemplate, diffAssessment } = require('../lib/versions-diff')
const { TYPE_LABELS, pageHeading, sectionTitlesOf } = require('../lib/question-csv')
const { CODE_CONTROLLED, PAGE_RULES } = require('../lib/code-controlled-questions')
const { DIFFERS, HAS, overall, questionStates, textState } = require('./carried')
const { inline, plural } = require('./text')

const DIFFS = { questions: diffQuestions, skill: diffSkill, prompt: diffPrompt, template: diffTemplate, assessment: diffAssessment }
function diffOf (kind, before, after) {
  const diff = DIFFS[kind](before, after)
  if (kind !== 'questions') return diff
  // for pageNotes: the full question
  const now = byId(after)
  const full = (q) => ({ ...q, content: now.get(q.question) })
  return { ...diff, added: diff.added.map(full), changed: diff.changed.map(full) }
}

const inOrder = (content) => [...((content && content.questions) || [])].filter((q) => !q.retired).sort((a, b) => a.order - b.order)
const placesOf = (list) => new Map([...new Set(list)].map((x, i) => [x, i + 1]))
const questionPlaces = (content, section) => placesOf(inOrder(content).filter((q) => q.section === section).map((q) => q.questionId))

/**
 * The diff with the questions and sections someone asked to move as the moved ones (`moved`, see edit() in drafts.js).
 * Two orders only show that some changed places, not which of them was meant. Sections nobody was asked about keep what
 * the orders show, and what was asked but undone since isn't listed.
 */
function withMoves (diff, before, after, moved = []) {
  const asked = (what) => [...new Set(moved.map((m) => m[what]).filter(Boolean))]
  const going = (from, to) => (from && to && from !== to ? [{ from, to, asked: true }] : [])
  const now = byId(after)
  const questions = asked('question').flatMap((id) => {
    const { title, section } = now.get(id) || {}
    if (!diff.moved.some((m) => m.section === section)) return []
    return going(questionPlaces(before, section).get(id), questionPlaces(after, section).get(id)).map((m) => ({ question: id, title, section, ...m }))
  })
  const [was, is] = [before, after].map((c) => placesOf(inOrder(c).map((q) => q.section)))
  const sections = asked('section').flatMap((section) => going(diff.sections.moved.length && was.get(section), is.get(section))
    .map((m) => ({ section, title: inOrder(after).find((q) => q.section === section).sectionTitle || section, ...m })))
  return {
    ...diff,
    moved: [...questions, ...diff.moved.filter((m) => !questions.some((q) => q.section === m.section))],
    sections: { ...diff.sections, moved: sections.length ? sections : diff.sections.moved }
  }
}

const quote = (text) => `"${inline(text)}"`
const label = (o) => quote(o.label || o.key)
const typeOf = (q) => TYPE_LABELS[q.display] || q.display
const byId = (content) => new Map(((content && content.questions) || []).map((q) => [q.questionId, q]))

/* ---- questions ---- */

const FIELDS = {
  title: 'Wording', help: 'Help text', groupHeading: 'Heading above the question', guidedTitle: 'Short title', noteLabel: 'Label before each note',
  outsideTitle: 'Title of the extra options', outsideMessage: 'Message about the extra options'
}

// `future`: the change hasn't happened, as when an older version might be restored
function fieldLines (f, q, future) {
  if (f.field === 'options' || f.field === 'choices') {
    const one = f.field === 'options' ? 'option' : 'choice'
    const list = ((q && q[f.field]) || []).map((o) => quote(o.label)).join(', ')
    return [
      ...f.relabelled.map((o) => `The ${one} ${quote(o.before)} ${future ? 'would read' : 'now reads'} ${quote(o.after)}`),
      ...f.added.map((o) => (future ? `The ${one} ${label(o)} would be added` : `New ${one}: ${label(o)}`)),
      ...f.removed.map((o) => (future ? `The ${one} ${label(o)} would no longer be there` : `Without the ${one} ${label(o)}`)),
      ...(f.reordered ? [`The ${one}s ${future ? 'would be' : 'are'} in a new order${list ? `: ${list}` : ''}`] : []),
      ...(f.settingsChanged.length ? [`Settings behind ${plural(f.settingsChanged.length, one)} ${future ? 'would change' : 'changed'}`] : [])
    ]
  }
  if (f.field === 'required') return [future
    ? `An answer would ${f.after ? 'be' : 'no longer be'} required`
    : f.after ? 'An answer is now required' : 'An answer is no longer required']
  if (FIELDS[f.field] && [f.before, f.after].every((v) => v === null || typeof v === 'string')) {
    if (!f.before) return [`${FIELDS[f.field]} ${future ? 'would be ' : ''}added: ${quote(f.after)}`]
    if (!f.after) return [`${FIELDS[f.field]} ${future ? 'would be removed (it is' : 'removed (it was'} ${quote(f.before)})`]
    if (future) return [`${FIELDS[f.field]} is now: ${quote(f.before)}`, `${FIELDS[f.field]} would become: ${quote(f.after)}`]
    return [`${FIELDS[f.field]} was: ${quote(f.before)}`, `${FIELDS[f.field]} is now: ${quote(f.after)}`]
  }
  return [`A setting that isn't wording ${future ? 'would change' : 'changed'}`]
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

// Two neighbours that changed places, when nobody said which of them was moved: the other one, or undefined.
function swappedWith (diff, after, { question, section, from, to, asked }) {
  const here = (q) => q.section === section
  if (asked || Math.abs(from - to) !== 1 || !after) return undefined
  if ([diff.added, diff.removed, diff.retired, diff.unretired].some((list) => list.some(here)) || diff.moved.filter(here).length > 1) return undefined
  const other = inOrder(after).filter(here)[from - 1]
  return other && other.questionId !== question ? { question: other.questionId, title: other.title } : undefined
}

// `rows` (question key -> row in a spreadsheet) is said before each question.
// `inDraft`: the content of a draft that was started before these changes. After each change it says whether the draft has it.
// `keepsLater`: "removed" can only mean added live after the draft began, and publishing keeps those.
function questionsText (diff, before, after, { keepsLater, rows, future, inDraft } = {}) {
  const states = []
  const state = inDraft && questionStates(after, inDraft)
  const said = (make, by = '    ') => {
    if (!state) return []
    states.push(make(state))
    return [`${by}(${states[states.length - 1]})`]
  }
  const heading = (past, then) => (future ? `QUESTIONS THAT WOULD ${then}` : past)
  const named = (q) => `${rows && rows.has(q.question) ? `Row ${rows.get(q.question)}: ` : ''}${nameLine(q)}`
  const now = byId(after)
  const sections = new Map([before, after].flatMap((c) => [...sectionTitlesOf((c && c.questions) || [])]))
  const oldTitle = (s) => (pageHeading(s.before) === s.after ? s.before : pageHeading(s.before))
  const groups = [
    [heading('NEW QUESTIONS', 'BE ADDED'), diff.added.flatMap((q) => [`- ${named(q)}, in the section ${quote(sections.get(q.section))}${(now.get(q.question) || {}).retired ? ' (already retired, so not asked)' : ''}`, ...(now.has(q.question) ? newQuestionLines(now.get(q.question)) : []), ...said((s) => s.added(q.question))])],
    [heading('CHANGED QUESTIONS', 'CHANGE'), diff.changed.flatMap((q) => [`- ${named(q)}`, ...q.fields.flatMap((f) => [...fieldLines(f, now.get(q.question), future).map((l) => `    ${l}`), ...said((s) => s.field(q.question, f), '      ')])])],
    [`${heading('RETIRED QUESTIONS', 'BE RETIRED')} (no longer asked, saved answers are kept)`, diff.retired.flatMap((q) => [`- ${named(q)}`, ...said((s) => s.retired(q.question))])],
    [heading('QUESTIONS BROUGHT BACK', 'COME BACK'), diff.unretired.flatMap((q) => [`- ${named(q)}`, ...said((s) => s.retired(q.question))])],
    [heading('MOVED QUESTIONS', 'MOVE'), [
      ...diff.moved.map((q) => {
        const other = swappedWith(diff, after, q)
        return other
          ? `- ${named(q)} and ${nameLine(other)} ${future ? 'would change' : 'changed'} places in the section ${quote(sections.get(q.section))}`
          : `- ${named(q)}: from place ${q.from} to place ${q.to} in the section ${quote(sections.get(q.section))}`
      }),
      ...[...new Set(diff.moved.map((q) => q.section))].flatMap((s) => [`  ${future ? 'The order' : 'New order'} in ${quote(sections.get(s))}${future ? ' would be' : ''}: ${orderIn(after, s)}`, ...said((x) => x.order(s))])
    ]],
    ['SECTIONS', [
      ...diff.sections.added.flatMap((s) => [future ? `- The section ${quote(s.title)} would be added` : `- New section: ${quote(s.title)}`, ...said((x) => x.newSection(s.section))]),
      ...diff.sections.renamed.flatMap((s) => [`- The section ${quote(oldTitle(s))} ${future ? 'would be' : 'is now'} called ${quote(s.after)}`, ...said((x) => x.sectionTitle(s.section))]),
      ...diff.sections.moved.flatMap((s) => [`- The section ${quote(sections.get(s.section) || s.title)} ${future ? 'would move' : 'moved'} from place ${s.from} to place ${s.to}`, ...said((x) => x.sectionOrder())])
    ]],
    [keepsLater ? 'ADDED LIVE IN THE MEANTIME (kept as they are)' : 'NOT IN THIS VERSION', diff.removed.flatMap((q) => [`- ${named(q)}`, ...said((s) => s.removed(q.question))])]
  ].filter(([, lines]) => lines.length)
  if (!groups.length) return diff.same ? 'No changes.' : 'Only the internal numbering changed. People see the same questions in the same order.'
  return [states.length && overall(states), ...groups.map(([title, lines]) => [title, ...lines].join('\n'))].filter(Boolean).join('\n\n')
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

// The name and texts of an added assessment.
function assessmentText ({ fields }, { future, inDraft } = {}) {
  const say = (text) => (text ? quote(text) : '(none)')
  return fields.map((f) => `${f.label.toUpperCase()}\n${f.before ? `${future ? 'Is now' : 'Was'}: ${say(f.before)}\n${future ? 'Would become' : 'Is now'}: ${say(f.after)}` : say(f.after)}${inDraft ? `\n(${(inDraft[f.field] || '') === f.after ? HAS : DIFFERS})` : ''}`).join('\n\n') || 'No changes.'
}

// `owner` (see ownerOf in content.js) tells what is used when there is nothing of its own.
const beforeIt = (kind, owner, future) => {
  if (kind === 'prompt') return future ? 'The built-in prompt is used now.' : 'The built-in prompt was used before.'
  if (owner === 'shared') return future ? `There is no shared ${kind} now.` : `There was no shared ${kind} before.`
  if (owner === 'fallback') return future ? `It uses the shared ${kind} now. It would get a ${kind} of its own.` : `It used the shared ${kind} before. This gave it a ${kind} of its own.`
  return future ? `There is no ${kind} of its own now.` : `There was no ${kind} of its own before.`
}
const withoutIt = (kind, owner, future) => {
  if (kind === 'prompt') return future ? 'The prompt would be removed.' : 'The prompt is removed.'
  if (owner === 'shared') return future ? `The shared ${kind} would be removed.` : `The shared ${kind} is removed.`
  if (owner === 'fallback') return future ? `It would go back to the shared ${kind}. Its own ${kind} would no longer be used.` : `It went back to the shared ${kind}. Its own ${kind} is no longer used.`
  return future ? `There would be no ${kind} any more.` : `There is no ${kind} any more.`
}

function longText (kind, diff, before, after, { future, owner, inDraft, base } = {}) {
  const CUT = `Lines that start with - ${future ? 'would be' : 'were'} taken out, lines that start with + ${future ? 'would be' : 'were'} added.`
  const what = { skill: 'INSTRUCTIONS', prompt: 'PROMPT', template: 'TEMPLATE' }[kind]
  const old = before || {}
  const now = after || {}
  const parts = []
  const states = []
  const said = (state) => {
    if (!inDraft) return ''
    states.push(state)
    return `\n(${state})`
  }
  if (diff.created) parts.push(beforeIt(kind, owner, future))
  if (diff.deleted) return `${withoutIt(kind, owner, future)}${said(DIFFERS)}`
  if (diff.name) parts.push(`NAME\n${diff.name.before ? `${future ? 'Is now' : 'Was'}: ${quote(diff.name.before)}\n${future ? 'Would become' : 'Is now'}: ${quote(diff.name.after)}` : quote(diff.name.after)}${said((inDraft || {}).name === diff.name.after ? HAS : DIFFERS)}`)
  if (!diff.text.same) parts.push(`${what} (${CUT})\n${textLines(diff.text, old.text, now.text).join('\n')}${said(textState((base || {}).text, now.text, (inDraft || {}).text))}`)
  if (diff.files) {
    const fileIn = (content, path) => (content.files || []).find((f) => f.path === path)
    const at = (content, path) => (fileIn(content, path) || {}).text || ''
    const own = inDraft || {}
    if (diff.files.added.length) parts.push(`FILES ${future ? 'THAT WOULD BE ' : ''}ADDED\n${diff.files.added.map((p) => `- ${p}: ${plural(at(now, p).length, 'character')}${said(fileIn(own, p) && at(own, p) === at(now, p) ? HAS : DIFFERS)}`).join('\n')}`)
    if (diff.files.removed.length) parts.push(`FILES ${future ? 'THAT WOULD BE ' : ''}REMOVED\n${diff.files.removed.map((p) => `- ${p}${said(fileIn(own, p) ? DIFFERS : HAS)}`).join('\n')}`)
    for (const f of diff.files.changed) parts.push(`FILE ${f.path} (${CUT})\n${textLines(f.text, at(old, f.path), at(now, f.path)).join('\n')}${said(textState(at(base || {}, f.path), at(now, f.path), at(own, f.path)))}`)
    if (diff.files.reordered) parts.push(`The files ${future ? 'would be' : 'are'} in a new order.`)
  }
  return [states.length && overall(states), ...parts].filter(Boolean).join('\n\n') || 'No changes.'
}

/** What `diff` changes, as text for inside block(). `before` and `after` are the contents it was made from. options: { future, keepsLater, rows, owner, inDraft, base }: the last two are the draft that may already have these changes, and what it was started from. */
function changesText (kind, diff, before, after, options) {
  if (kind === 'assessment') return assessmentText(diff, options)
  return kind === 'questions' ? questionsText(diff, before, after, options) : longText(kind, diff, before, after, options)
}

/* ---- notes about question changes ---- */

// Reasons in lib/code-controlled-questions.js that say where the page puts a question, whatever its place in the order is.
const OWN_PLACE = /always (the first|comes? )|its place|comes? first (among|in this section)|on one scale|text field under|field in the form|don't see this as a question/
const NO_EFFECT = 'So this move has little or no effect on the page.'

/** The questions in use that `question` was before and is now after, or the other way round. */
function passedBy (question, section, before, after) {
  const [was, is] = [before, after].map((c) => questionPlaces(c, section))
  const flipped = (id) => was.has(id) && is.has(id) && (was.get(id) < was.get(question)) !== (is.get(id) < is.get(question))
  return inOrder(after).filter((q) => q.section === section && q.questionId !== question && flipped(q.questionId))
    .map((q) => ({ question: q.questionId, title: q.title, section }))
}

// About the page's own button (`notSure` of PAGE_RULES), which every question has, one with a text field too.
const SAME_ANSWER = 'An answer with the same text makes two buttons that look the same, and only yours is saved as an answer. Please use other words, or leave it out.'
const CAN_BE_PASSED = 'Someone who picks it can go on, but no answer is saved. A required question can therefore still have no answer.'

/**
 * What the assessment page decides itself about the questions that a diff changes. `before` and `after` are its contents.
 * Shared questions are listed there under the key they are stored under, and each reason names the page when it isn't all.
 */
function pageNotes (assessment, diff, before, after) {
  const notes = []
  const rules = PAGE_RULES[assessment]
  const checkRules = (q, options, required) => {
    if (!rules) return
    const note = (text) => notes.push(`About ${quote(q.title)}: the page adds its own button "${rules.notSure}" below every question. ${text}`)
    if (options.some((o) => String(o.label).trim().toLowerCase() === rules.notSure.toLowerCase())) note(SAME_ANSWER)
    if (required) note(CAN_BE_PASSED)
  }
  const add = (q, wanted) => {
    for (const c of CODE_CONTROLLED) {
      if (c.assessment === assessment && c.question === q.question && c.section === q.section && wanted(c)) notes.push(`About ${quote(q.title)}: ${c.reason}`)
    }
  }
  for (const q of diff.changed) {
    const options = q.fields.find((f) => f.field === 'options')
    const relabelled = new Set(((options && options.relabelled) || []).map((o) => o.key))
    const added = Boolean(options && options.added.length)
    const mustAnswer = q.fields.find((f) => f.field === 'required')
    if (options) checkRules(q, [...options.added, ...(options.relabelled || []).map((o) => ({ label: o.after }))])
    if (mustAnswer && mustAnswer.after) checkRules(q, [], true)
    const wording = q.fields.some((f) => f.field === 'title' || f.field === 'help')
    add(q, (c) => {
      if (c.option) return relabelled.has(c.option)
      if (c.kind === 'text') return wording || relabelled.size > 0 || added
      if (c.kind === 'layout') return added || Boolean(options && options.reordered)
      if (c.kind === 'required') return Boolean(mustAnswer)
      if (c.kind === 'rule') return added || relabelled.size > 0 || q.fields.some((f) => f.field === 'title')
      return false
    })
  }
  for (const q of diff.added) {
    const { options = [], required } = q.content || {}
    checkRules(q, options, required)
  }
  const seen = new Set()
  for (const moved of diff.moved) {
    for (const q of [moved, ...(before && after ? passedBy(moved.question, moved.section, before, after) : [])]) {
      if (seen.has(q.question)) continue
      seen.add(q.question)
      const from = notes.length
      add(q, (c) => !c.option && (c.kind === 'layout' || c.kind === 'order') && OWN_PLACE.test(c.reason))
      if (notes.length > from) notes[notes.length - 1] += ` ${NO_EFFECT}`
    }
  }
  for (const q of diff.retired) add(q, (c) => !c.option && c.kind === 'rule')
  return [...new Set(notes)]
}

/** The messages of warnings, each once. */
const warningLines = (warnings) => [...new Set((warnings || []).map((w) => inline(w.message)))]

/* ---- problems ---- */

const PROBLEM_FIELDS = {
  title: 'question wording', help: 'help text', options: 'options', required: 'required setting', sectionTitle: 'section title', section: 'section', questionId: 'question',
  text: 'text', name: 'name', intro: 'introduction', guideOutput: 'guide output', files: 'resource files', position: 'position', type: 'answer type', prompt: 'prompt', note: 'note', retired: 'question', display: 'answer type'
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

module.exports = { diffOf, withMoves, changesText, pageNotes, warningLines, problemLines, quote }
