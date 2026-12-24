// The tools that change questions. Each takes a list and makes all of it or nothing, in one draft; see ../drafts.js.
const bank = require('../../lib/versions-questions')
const { NEW_TYPES } = require('../../lib/questions')
const { assessmentArgument, bankName, loadQuestions, nameOf } = require('../content')
const { Refusal, draftArgument, edit, guarded } = require('../drafts')
const { problemLines, quote, warningLines } = require('../describe')
const { inline } = require('../text')
const { pageHeading, sectionTitlesOf } = require('../../lib/question-csv')

const MAX_ITEMS = 100
const MAX_OPTIONS = 100
// longer than any limit, so that the shared checks answer with the real one
const TEXT = 5000

const key = (description) => ({ type: 'string', minLength: 1, maxLength: 100, description })
const text = (description) => ({ type: 'string', maxLength: TEXT, description })
const list = (items, description, maxItems = MAX_ITEMS) => ({ type: 'array', minItems: 1, maxItems, description, items })
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const position = (what) => ({ type: 'integer', minimum: 1, maximum: 1000, description: what })
const questionKeys = (description) => list(key('Key of a question, as show_questions shows it.'), description)

const annotations = { readOnlyHint: false, destructiveHint: false }
const DRAFT = 'Saves to a draft that visitors don\'t see: nothing goes live until publish_draft. Say that before asking the question about rebuilding that the reply ends with.'

const titled = (content, id) => content.questions.find((q) => q.questionId === id)
const noQuestion = (id) => `There is no question with the key "${inline(id)}" in this assessment. show_questions lists the keys.`
// the questions of one section can have different titles for it
const sectionList = (content) => [...new Set(content.questions.map((q) => q.section))]
  .map((s) => `${s} (${[...new Set(content.questions.filter((q) => q.section === s).map((q) => inline(pageHeading(q.sectionTitle))))].join(' / ')})`).join(', ')
const sameText = (a, b) => inline(a).toLowerCase() === inline(b).toLowerCase()
// by the title that is saved or the one that visitors see
const inSectionCalled = (q, title) => sameText(q.sectionTitle, title) || sameText(pageHeading(q.sectionTitle), title)
const helperErrors = (label, errors) => problemLines(errors).map((p) => `${label}: ${p}`)

// Where new questions go. A section is only added when that was asked for, never because of a typo in its name.
function sectionFor (content, { section, new_section: title }) {
  if ((section === undefined) === (title === undefined)) return { problem: `Say where it goes: either \`section\` for a section there is, or \`new_section\` for a new one. The sections are: ${sectionList(content) || 'none yet'}.` }
  const wanted = section === undefined ? title : section
  const named = content.questions.filter((q) => inSectionCalled(q, wanted))
  const found = content.questions.find((q) => q.section === wanted) || named[0]
  const keys = [...new Set(named.map((q) => q.section))]
  if (found && found.section !== wanted && keys.length > 1) return { problem: `More than one section is called ${quote(wanted)}. Give the key of the right one in \`section\`: ${keys.map((k) => `"${k}"`).join(' or ')}.` }
  if (section === undefined) return { place: found ? { section: found.section } : { sectionTitle: title } }
  if (!found) return { problem: `There is no section "${inline(section)}". The sections are: ${sectionList(content) || 'none yet'}. For a new section, use \`new_section\`.` }
  return { place: { section: found.section } }
}

// Labels that more than one option would have, so that people couldn't tell them apart.
function repeatedLabels (labels) {
  const seen = new Set()
  const again = new Map()
  for (const label of labels) {
    const plain = inline(label).toLowerCase()
    if (plain && seen.has(plain)) again.set(plain, label)
    seen.add(plain)
  }
  return [...again.values()].map((l) => `There would be more than one option that reads ${quote(l)}.`)
}

// What to say when a question reads like one there is already.
function twinOf (content, title, exceptKey) {
  const twin = content.questions.find((x) => !x.retired && x.questionId !== exceptKey && sameText(x.title, title))
  return twin ? [`There is already a question that reads ${quote(title)} (key: ${twin.questionId}).`] : []
}

// What to say when a "new" section was there before this call.
function sectionReused (before, title) {
  const found = title !== undefined && before.questions.find((q) => inSectionCalled(q, title))
  return found ? [`There is already a section ${quote(pageHeading(found.sectionTitle))} (key: ${found.section}), so it is used. No new section was added.`] : []
}

/**
 * Makes `items` one after the other. step(content, item, index, before) => { content, problems?, warnings?, moved? }, the first two
 * as sentences and `moved` the { question } or { section } it was asked to move; `before` is the content before the first item. What the changes do to the scoring is said once, about all of them together.
 */
function each (assessment, items, step) {
  return (live) => {
    const before = live || { questions: [] }
    let content = before
    const problems = []
    const warnings = []
    const moved = []
    items.forEach((item, i) => {
      const r = step(content, item, i, before)
      if (r.problems && r.problems.length) problems.push(...r.problems)
      else content = r.content
      if (r.moved) moved.push(r.moved)
      warnings.push(...(r.warnings || []))
    })
    return { content, problems, moved, warnings: [...new Set(warnings), ...warningLines(bank.changeWarnings(assessment, before, content))] }
  }
}

const tool = (definition, items) => ({
  ...definition,
  annotations,
  handler: guarded(({ client, user, args }) => edit({ client, user }, {
    kind: 'questions', assessment: args.assessment, code: args.draft, change: each(args.assessment, args[items] || [], (content, item, i, before) => definition.step(content, item, i, args.assessment, before))
  }))
})
const input = (properties, required) => object({ assessment: assessmentArgument, ...properties, draft: draftArgument }, ['assessment', ...required])
const without = ({ step, ...definition }) => definition

/* ---- add ---- */

const addQuestions = tool({
  name: 'add_questions',
  title: 'Add questions',
  description: `Adds one or more questions to an assessment, in an existing or a new section. Keys are made from the wording. ${DRAFT} Ask the person for anything that isn't clear, such as the section, the answer type or the options, instead of making it up. The answer type can't be changed once the question is live.`,
  inputSchema: input({
    questions: list(object({
      title: text('The question, as people read it.'),
      type: { type: 'string', enum: Object.keys(NEW_TYPES), description: 'How it is answered: single (pick one option), multiple (pick any number of options) or text (type an answer).' },
      help: text('Help text shown with the question.'),
      required: { type: 'boolean', description: 'Whether an answer is required. Not required when left out.' },
      options: list(text('Label of an option.'), 'The options in the order to show them. For single and multiple only.', MAX_OPTIONS),
      section: text('Key or title of a section that exists.'),
      new_section: text('Title of a new section, added after the others. Give this instead of `section`. For more questions in it, repeat the same title.'),
      position: position('Place among the questions of the section, from 1. Last when left out.')
    }, ['title', 'type']), 'The questions to add.')
  }, ['questions']),
  step (content, q, i, assessment, before) {
    const label = `Question ${i + 1} (${quote(q.title)})`
    const { place, problem } = sectionFor(content, q)
    if (problem) return { problems: [`${label}: ${problem}`] }
    const r = bank.addQuestion(content, { title: q.title, type: q.type, help: q.help, required: q.required === true, options: q.options, position: q.position, ...place }, { assessment })
    return {
      content: r.content,
      problems: [...helperErrors(label, r.errors), ...repeatedLabels(q.options || []).map((p) => `${label}: ${p}`)],
      warnings: [...twinOf(content, q.title), ...sectionReused(before, q.new_section)]
    }
  }
}, 'questions')

/* ---- update ---- */

// The full list of options after a change, which is what the bank's helper takes.
function optionsAfter (was, change) {
  const problems = []
  const options = (was.options || []).map((o) => ({ key: o.id, label: o.label }))
  const at = (id) => options.findIndex((o) => o.key === id)
  const unknown = new Set()
  const missing = (id) => unknown.add(id)
  for (const o of change.relabel_options || []) at(o.option) < 0 ? missing(o.option) : (options[at(o.option)].label = o.label)
  for (const o of change.add_options || []) {
    if (options.some((x) => sameText(x.label, o.label))) problems.push(`There is already an option ${quote(o.label)}.`)
    else if (o.before !== undefined && at(o.before) < 0) missing(o.before)
    else options.splice(o.before === undefined ? options.length : at(o.before), 0, { label: o.label })
  }
  if (change.relabel_options) problems.push(...repeatedLabels(options.map((o) => o.label)))
  for (const id of change.option_order || []) if (at(id) < 0) missing(id)
  // the options are listed once, however many keys are wrong
  if (unknown.size) {
    const [first, ...others] = [...unknown].map((id) => `"${inline(id)}"`)
    problems.push(`There is no option with the key ${[first, ...others.slice(0, 9)].join(' or ')}${others.length > 9 ? ` (and ${others.length - 9} more keys)` : ''}. Its options are: ${(was.options || []).map((o) => `${o.id} (${short(o.label)})`).join(', ') || 'none'}.`)
  }
  if (!change.option_order) return { options, problems }
  const known = options.filter((o) => o.key)
  const left = known.filter((o) => !change.option_order.includes(o.key))
  if (left.length || new Set(change.option_order).size !== change.option_order.length) problems.push(`The new order must name each option once.${left.length ? ` Not named: ${left.map((o) => o.key).join(', ')}.` : ''}`)
  if (problems.length) return { options, problems }
  return { options: [...change.option_order.map((id) => options[at(id)]), ...options.filter((o) => !o.key)], problems }
}

// Enough of a label to recognise the option.
const short = (label) => (inline(label).length > 60 ? `${inline(label).slice(0, 60)}…` : inline(label))

function updateOne (content, c, assessment) {
  const was = titled(content, c.question)
  if (!was) return { problems: [noQuestion(c.question)] }
  const label = quote(was.title)
  const changes = {}
  for (const f of ['title', 'help', 'required']) if (c[f] !== undefined) changes[f] = c[f]
  if (c.relabel_options || c.add_options || c.option_order) {
    if (was.display === 'text') return { problems: [`${label}: people type an answer to this question, so it has no options.`] }
    if (was.itemsFrom && !(was.options || []).length) return { problems: [`${label}: this question is asked about each answer to another question (key: ${was.itemsFrom}), so it has no options of its own. Change the options of that question instead.`] }
    const { options, problems } = optionsAfter(was, c)
    if (problems.length) return { problems: problems.map((p) => `${label}: ${p}`) }
    changes.options = options
  }
  if (!Object.keys(changes).length) return { problems: [`${label}: say what should change.`] }
  const r = bank.updateQuestion(content, c.question, changes, { assessment })
  return { content: r.content, problems: helperErrors(label, r.errors), warnings: [...(was.retired ? [`${label} is retired, so nobody is asked it.`] : []), ...(c.title === undefined || was.retired ? [] : twinOf(content, c.title, was.questionId))] }
}

function renameOne (content, { section, title }, assessment) {
  const q = content.questions.find((x) => x.section === section)
  if (!q) return { problems: [`There is no section with the key "${inline(section)}". The sections are: ${sectionList(content)}.`] }
  const other = content.questions.find((x) => x.section !== section && inSectionCalled(x, title))
  if (other) return { problems: [`There is already a section ${quote(pageHeading(other.sectionTitle))} (key: ${other.section}), so the section ${quote(pageHeading(q.sectionTitle))} can't get that title too.`] }
  const r = bank.updateQuestion(content, q.questionId, { sectionTitle: title }, { assessment })
  return { content: r.content, problems: helperErrors(`Section ${quote(pageHeading(q.sectionTitle))}`, r.errors) }
}

const updateQuestions = {
  name: 'update_questions',
  title: 'Change questions',
  description: `Changes the wording, help text, required setting or options of one or more questions, or the titles of sections. Options can be reworded, added and put in a new order, but not removed. ${DRAFT} The key and answer type of a question never change: to ask something different, retire the question and add a new one. Give only what should change.`,
  inputSchema: input({
    changes: list(object({
      question: key('Key of the question.'),
      title: text('New wording of the question.'),
      help: text('New help text. Empty removes it.'),
      required: { type: 'boolean', description: 'Whether an answer is required.' },
      relabel_options: list(object({ option: key('Key of the option.'), label: text('Its new label.') }, ['option', 'label']), 'Options to reword.', MAX_OPTIONS),
      add_options: list(object({ label: text('Label of the new option.'), before: key('Key of the option to put it before. Last when left out.') }, ['label']), 'Options to add.', MAX_OPTIONS),
      option_order: list(key('Key of an option.'), 'All option keys of the question in their new order. Added options come last.', MAX_OPTIONS)
    }, ['question']), 'The questions to change.'),
    section_titles: list(object({ section: key('Key of the section.'), title: text('Its new title.') }, ['section', 'title']), 'Sections to rename.')
  }, []),
  annotations,
  handler: guarded(({ client, user, args }) => {
    const items = [...(args.changes || []), ...(args.section_titles || [])]
    if (!items.length) throw new Refusal('Say what should change. Nothing was saved.')
    return edit({ client, user }, {
      kind: 'questions',
      assessment: args.assessment,
      code: args.draft,
      change: each(args.assessment, items, (content, item) => (item.question === undefined ? renameOne : updateOne)(content, item, args.assessment))
    })
  })
}

/* ---- order ---- */

const reorderQuestions = tool({
  name: 'reorder_questions',
  title: 'Move questions or sections',
  description: `Moves questions within their section, or moves whole sections. Moves are made in the order given. A question can't move to another section, because answers are saved by section: retire it and add a new one there. ${DRAFT}`,
  inputSchema: input({
    moves: list(object({
      question: key('Key of the question to move. Give this or `section`, not both.'),
      section: key('Key of the section to move.'),
      position: position('Its new place, from 1. Retired questions don\'t count. A number past the end means last.')
    }, ['position']), 'The moves, in order.')
  }, ['moves']),
  step (content, m, i, assessment) {
    if ((m.question === undefined) === (m.section === undefined)) return { problems: [`Move ${i + 1}: name either a question or a section.`] }
    if (m.question !== undefined && !titled(content, m.question)) return { problems: [noQuestion(m.question)] }
    const r = bank.reorder(content, { questionId: m.question, section: m.section, position: m.position }, { assessment })
    return { content: r.content, moved: { question: m.question, section: m.section }, problems: m.section !== undefined && r.errors.section ? [`There is no section with the key "${inline(m.section)}". The sections are: ${sectionList(content)}.`] : helperErrors(`Move ${i + 1}`, r.errors) }
  }
}, 'moves')

/* ---- retire ---- */

const setter = (helper) => (content, id, i, assessment) => {
  if (!titled(content, id)) return { problems: [noQuestion(id)] }
  const r = helper(content, id, { assessment })
  return { content: r.content, problems: helperErrors(quote(id), r.errors), warnings: r.warnings.filter((w) => w.code === 'no-change').map((w) => w.message) }
}

const retireQuestions = tool({
  name: 'retire_questions',
  title: 'Retire questions',
  description: `Stops asking one or more questions. This is how a question is removed: questions are never deleted, so answers people already gave stay readable, and unretire_questions brings a question back. ${DRAFT}`,
  inputSchema: input({ questions: questionKeys('Keys of the questions to retire.') }, ['questions']),
  step: setter(bank.retire)
}, 'questions')

const unretireQuestions = tool({
  name: 'unretire_questions',
  title: 'Bring retired questions back',
  description: `Asks one or more retired questions again, in their old place. ${DRAFT}`,
  inputSchema: input({ questions: questionKeys('Keys of the retired questions.') }, ['questions']),
  step: setter(bank.unretire)
}, 'questions')

/* ---- copy ---- */

const copyQuestions = {
  name: 'copy_questions',
  title: 'Copy questions from another assessment',
  description: `Copies questions from one assessment to another: the published wording, help text, required setting and options. The original isn't changed, and later changes to it aren't copied. Questions with a custom layout can't be copied. Copies aren't scored. Without \`section\` or \`new_section\`, a section that isn't here yet is added: say so with its name, and that a section that is already here can be chosen instead. ${DRAFT}`,
  inputSchema: input({
    from: { ...assessmentArgument, description: `Assessment to copy from: ${assessmentArgument.enum.map(nameOf).join(', ')}.` },
    questions: questionKeys('Keys of the questions to copy, from the other assessment. Leave out only when the person wants all of them.'),
    section: text('Key or title of a section here, to put them all in. Left out: each goes in the section with the same key as where it comes from. If there is none, a new section is added.'),
    new_section: text('Title of a new section to put them all in, instead of `section`.')
  }, ['from']),
  annotations,
  handler: guarded(({ client, user, args }) => {
    if (args.from === args.assessment) throw new Refusal('Choose another assessment to copy from. To repeat a question in the same assessment, use add_questions. Nothing was saved.')
    return edit({ client, user }, {
      kind: 'questions',
      assessment: args.assessment,
      code: args.draft,
      async change (live) {
        const before = live || { questions: [] }
        const theirs = (await loadQuestions(client, args.from)).map(bank.cleanQuestion)
        // a section that comes along gets the title visitors see where it comes from
        const titles = sectionTitlesOf(theirs)
        const source = { questions: theirs.map((q) => ({ ...q, sectionTitle: titles.get(q.section) })) }
        const unknown = (args.questions || []).filter((id) => !titled(source, id))
        if (unknown.length) return { content: before, problems: [`The ${bankName(args.from)} has no question with the key ${unknown.map((id) => `"${inline(id)}"`).join(', ')}. show_questions lists its keys.`] }
        let place = {}
        if (args.section !== undefined || args.new_section !== undefined) {
          const found = sectionFor(before, args)
          if (found.problem) return { content: before, problems: [found.problem] }
          place = found.place
        }
        const r = bank.copyFrom(before, source, { questionIds: args.questions, assessment: args.assessment, ...place })
        const problems = problemLines(r.errors)
        if (!problems.length && !r.copied.length) problems.push(...(r.skipped.length ? warningLines(r.warnings) : [`The ${bankName(args.from)} has no questions to copy.`]))
        // the sections this adds without anyone asking for them
        const had = new Set(before.questions.map((q) => q.section))
        const added = args.section !== undefined || args.new_section !== undefined
          ? []
          : [...new Map(r.content.questions.filter((q) => !had.has(q.section)).map((q) => [q.section, q.sectionTitle || q.section])).values()]
        const many = added.length > 1
        const newSections = added.length
          ? [`This adds ${many ? 'new sections' : 'a new section'} here: ${added.map(quote).join(', ')}.${had.size ? ` The questions can go in a section that is already here instead: ${sectionList(before)}.` : ''}`]
          : []
        const twins = r.copied.flatMap(({ from }) => twinOf(before, titled(source, from).title))
        return { content: r.content, problems, warnings: [...newSections, ...twins, ...sectionReused(before, args.new_section), ...warningLines(r.warnings)], notes: [`Copied from the ${bankName(args.from)}: ${r.copied.length}. Not copied: ${r.skipped.length}.`, ...(added.length && had.size ? [`Nobody chose a section, so this also adds ${many ? 'new ones' : 'a new one'}. Tell the person its name before anything is published, and ask if they want that or a section that is already here. For another section: discard this draft, then copy again with \`section\`.`] : [])] }
      }
    })
  })
}

module.exports = [addQuestions, updateQuestions, reorderQuestions, retireQuestions, unretireQuestions, copyQuestions].map(without)
