// What copying one part from Stage to Production would do. planPart compares the two and gives the whole new content for the
// draft, which edit() in drafts.js then saves like any other change. The rules for questions are those of the spreadsheet
// import: nothing is deleted or silently retired, and no key is changed or used for something else.
const bank = require('../../lib/versions-questions')
const settings = require('../../lib/settings')
const catalog = require('../../lib/assessment-catalog')
const { NEW_TYPES } = require('../../lib/questions')
const { inPageOrder } = require('../../lib/versions-diff')
const { pageHeading, sectionTitlesOf } = require('../../lib/question-csv')
const { inFileOrder } = require('../import/plan')
const { ownerOf } = require('../content')
const { diffOf, changesText, pageNotes, warningLines, problemLines, quote } = require('../describe')
const { FIELDS, outputNote, problemsOf } = require('../new-assessment')
const { inSectionCalled, repeatedLabels, twinOf } = require('../question-checks')
const { checkTemplate } = require('../template-check')
const { inline, plural } = require('../text')
const { hashFor } = require('./format')

const TYPE_OF = Object.fromEntries(Object.entries(NEW_TYPES).map(([type, display]) => [display, type]))
const KNOWN = ['questionId', 'section', 'sectionTitle', 'sectionOrder', 'order', 'title', 'help', 'display', 'required', 'options', 'retired']
const str = (v) => (typeof v === 'string' ? v.trim() : '')
const listOf = (content) => (content && content.questions) || []
const named = (q) => `${quote(inline(q.title) || q.questionId)} (key: ${q.questionId})`
const without = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)))
const hidden = (q) => [without(q, KNOWN), (q.options || []).map((o) => [o.id, without(o, ['id', 'label'])]).filter(([, rest]) => Object.keys(rest).length).sort(([a], [b]) => (a < b ? -1 : 1))]
const sameHash = (a, b) => hashFor('', { a }) === hashFor('', { a: b })

/** What an edit starts from: the live content, or what is used while there is none of its own. */
const startOf = (live) => (live.none && live.fallback ? live.fallback.content : live.content)

/** Stands for exactly what is live on Production, and for what is used instead while nothing is. */
function liveMark (kind, live) {
  if (!live.none) return hashFor(kind, live.content).slice(0, 24)
  return `none-${live.fallback ? hashFor(kind, live.fallback.content).slice(0, 24) : ''}`
}
const stageMark = (item) => (item.none ? 'none' : item.hash.slice(0, 24))

/* ---- questions ---- */

/** Stage's answers in Stage's order. Answers that only Production has stay, in their place where that is possible. */
function mergedOptions (stage, own) {
  const label = new Map(stage.map((o) => [o.id, str(o.label)]))
  const mine = own.map((o) => o.id)
  const common = stage.map((o) => o.id).filter((id) => mine.includes(id))
  const inPlace = mine.filter((id) => label.has(id)).join() === common.join()
  const ids = inPlace ? [...mine] : [...common, ...mine.filter((id) => !label.has(id))]
  stage.forEach((o, i) => {
    if (ids.includes(o.id)) return
    ids.splice(i ? ids.indexOf(stage[i - 1].id) + 1 : 0, 0, o.id)
  })
  const old = new Map(own.map((o) => [o.id, str(o.label)]))
  return ids.map((id) => ({ key: id, label: label.has(id) ? label.get(id) : old.get(id) }))
}

function changesFor (q, own) {
  const changes = {}
  if (str(q.title) !== str(own.title)) changes.title = q.title
  if (str(q.help) !== str(own.help)) changes.help = str(q.help)
  if (Boolean(q.required) !== Boolean(own.required)) changes.required = Boolean(q.required)
  const options = mergedOptions(q.options || [], own.options || [])
  if (!sameHash(options, (own.options || []).map((o) => ({ key: o.id, label: str(o.label) })))) changes.options = options
  return changes
}

function planQuestions (assessment, stageContent, before, applyRetired) {
  const stage = inPageOrder(listOf(stageContent))
  const own = listOf(before)
  const mine = new Map(own.map((q) => [q.questionId, q]))
  const lists = { left: [], stopped: [], onlyHere: [], retired: [], options: [], settings: [] }
  const sequence = []
  const reworded = []
  let content = before || { questions: [] }
  const apply = (q, result, labels = []) => {
    const problems = [...problemLines(result.errors), ...repeatedLabels(labels)]
    if (problems.length) lists.stopped.push(`- ${named(q)}: ${problems.join(' ')}`)
    else content = result.content
    return !problems.length
  }

  for (const q of stage) {
    const here = mine.get(q.questionId)
    if (!here) {
      if (q.retired) { lists.left.push(`- ${named(q)}`); continue }
      const type = Object.hasOwn(TYPE_OF, String(q.display)) && TYPE_OF[q.display]
      if (!type || q.condition || q.itemsFrom) {
        lists.stopped.push(`- ${named(q)}: it has a special layout or rule that is built into the page, so it can't be added as a new question. Someone who looks after the app has to add it.`)
        continue
      }
      const newSection = !content.questions.some((x) => x.section === q.section)
      const added = apply(q, bank.addQuestion(content, {
        questionId: q.questionId, section: q.section, ...(newSection && { sectionTitle: q.sectionTitle || q.section }), title: q.title, help: q.help, type, required: Boolean(q.required), options: (q.options || []).map((o) => ({ key: o.id, label: o.label }))
      }, { assessment }), (q.options || []).map((o) => o.label))
      if (!added) continue
      reworded.push(q.questionId)
      sequence.push({ id: q.questionId, section: q.section })
      if (!sameHash(hidden(q), hidden({}))) lists.settings.push(`- ${named(q)}`)
      continue
    }
    if (here.section !== q.section || here.display !== q.display) {
      lists.stopped.push(`- ${named(q)}: on Production this key belongs to a question in another section or with another type of answer: ${quote(inline(here.title))}. Production's stays as it is.`)
      continue
    }
    sequence.push({ id: q.questionId, section: q.section })
    const changes = changesFor(q, here)
    if (Object.keys(changes).length) {
      const made = apply(q, bank.updateQuestion(content, q.questionId, changes, { assessment }), (changes.options || []).map((o) => o.label))
      if (made && changes.title !== undefined) reworded.push(q.questionId)
    }
    const kept = (here.options || []).filter((o) => !(q.options || []).some((x) => x.id === o.id))
    if (kept.length) lists.options.push(`- ${named(q)}: ${kept.map((o) => quote(inline(o.label))).join(', ')}`)
    if (!sameHash(hidden(q), hidden(here))) lists.settings.push(`- ${named(q)}`)
    if (Boolean(q.retired) !== Boolean(here.retired)) {
      const chosen = applyRetired.has(q.questionId)
      lists.retired.push({ key: q.questionId, line: `- ${named(q)}: ${q.retired ? 'retired on Stage, still asked on Production' : 'asked on Stage, retired on Production'}`, chosen })
      if (chosen) apply(q, (q.retired ? bank.retire : bank.unretire)(content, q.questionId, { assessment }))
    }
  }

  const titles = sectionTitlesOf(own)
  const renames = new Map()
  for (const [section, title] of sectionTitlesOf(stage)) {
    if (!titles.has(section) || titles.get(section) === title) continue
    const q = stage.find((x) => x.section === section && !x.retired) || stage.find((x) => x.section === section)
    renames.set(section, q.sectionTitle || section)
  }
  // two sections can swap their titles, so each is compared with what the others will be called
  const calledToo = (section, title) => content.questions.find((x) => x.section !== section && inSectionCalled({ sectionTitle: renames.get(x.section) || x.sectionTitle || x.section }, title))
  for (let again = true; again;) {
    again = false
    for (const [section, title] of renames) {
      const other = calledToo(section, title)
      if (!other) continue
      renames.delete(section)
      again = true
      lists.stopped.push(`- The section ${quote(titles.get(section))} (key: ${section}) can't get the title ${quote(pageHeading(title))}, because another section here has it (key: ${other.section}). It keeps its title.`)
    }
  }
  for (const [section, title] of renames) {
    const { errors, content: next } = bank.updateQuestion(content, own.find((x) => x.section === section).questionId, { sectionTitle: title }, { assessment })
    const problems = problemLines(errors)
    if (problems.length) lists.stopped.push(`- The section ${quote(titles.get(section))}: ${problems.join(' ')}`)
    else content = next
  }
  const added = [...sectionTitlesOf(content.questions)].filter(([section]) => !titles.has(section))
  const warnings = [
    ...added.filter(([section, title]) => calledToo(section, title)).map(([section, title]) => `The new section ${quote(title)} (key: ${section}) has the same title as a section there is already (key: ${calledToo(section, title).section}). People would see two sections with this title.`),
    ...reworded.map((id) => content.questions.find((q) => q.questionId === id)).filter((q) => !q.retired).flatMap((q) => twinOf(content, q.title, q.questionId))
  ]
  if (sequence.length) {
    // The first time gives new questions their place, but they can't move a section that is there already. The second time
    // they count as saved too, so that everything has its final place now and not only when it is copied once more.
    const { list } = inFileOrder(content.questions, sequence, own)
    content = bank.toContent(inFileOrder(list, sequence, list).list)
  }

  const there = new Set(stage.map((q) => q.questionId))
  lists.onlyHere = inPageOrder(own).filter((q) => !there.has(q.questionId)).map((q) => `- ${named(q)}${q.retired ? ', retired' : ''}`)
  const asked = lists.retired.filter((r) => r.chosen)
  const open = lists.retired.filter((r) => !r.chosen)
  const remarks = [
    ['RETIRED DIFFERENTLY (would be changed as asked)', asked.map((r) => r.line)],
    ['RETIRED DIFFERENTLY (not changed unless the person asks for it)', open.map((r) => r.line)],
    ['ONLY ON PRODUCTION (kept as they are)', lists.onlyHere],
    ['ANSWERS TO CHOOSE FROM THAT ONLY PRODUCTION HAS (kept)', lists.options],
    ['RETIRED ON STAGE AND NEVER ON PRODUCTION (left out)', lists.left],
    ['CAN\'T BE COPIED (left out, or left as it is on Production)', lists.stopped],
    ['DIFFERENT SPECIAL SETTINGS, SUCH AS SCORING LINKS OR LAYOUT (never copied, Production\'s stay)', lists.settings]
  ].filter(([, lines]) => lines.length).map(([title, lines]) => [title, ...lines].join('\n'))
  return { content, remarks, warnings, problems: lists.stopped, retired: lists.retired.map((r) => r.key) }
}

/* ---- everything else ---- */

// The checks and warnings are those of the tools that change these by hand (tools/edit-wrapup.js and assessments.js).
function planSetting (kind, key, stageContent, before) {
  if (kind === 'assessment') {
    const { errors, ...content } = catalog.validateAssessment(stageContent)
    const other = before && before.guideOutput !== content.guideOutput
    return { content, problems: problemsOf(errors), warnings: other ? [outputNote(content.guideOutput)] : [] }
  }
  if (kind === 'prompt') {
    // each environment gave its prompt a key of its own, so Production's stays
    const promptId = (before && before.promptId) || ''
    const { errors, name, text } = settings.validatePrompt({ ...stageContent, promptId })
    return { content: { promptId, name, text }, problems: problemLines(errors) }
  }
  if (kind === 'template') {
    const { text, problems, warnings } = checkTemplate(stageContent.text, (before && before.text) || '', key)
    return { content: { text }, problems, warnings }
  }
  const { errors, ...content } = settings.validateSkill(stageContent)
  return { content, problems: problemLines(errors) }
}

const settingText = (kind, content) => {
  if (kind === 'assessment') return Object.entries(FIELDS).map(([f, label]) => `${label}: ${content[f] || '(none)'}`).join('\n')
  if (kind === 'template') return `An HTML template of ${plural(content.text.length, 'character')}. Its code isn't shown here.`
  return [`NAME\n${content.name || '(none)'}`, `TEXT\n${content.text}`, ...(content.files || []).map((f) => `FILE ${f.path}\n${f.text}`)].join('\n\n')
}

const cut = (d) => d.added + d.removed > d.lines.filter((l) => l.op !== 'same').length

/** The whole texts that the list of changes leaves out: of new files, and of texts with too many changes to list. */
function wholeTexts (kind, diff, content) {
  if (kind === 'template') return cut(diff.text) ? ['The whole template would be replaced by Stage\'s. To see how it looks, copy it first and then use show_template_preview on the draft.'] : []
  if (kind === 'assessment') return []
  const files = diff.files || { added: [], changed: [] }
  const paths = [...files.added, ...files.changed.filter((f) => cut(f.text)).map((f) => f.path)]
  return [
    ...(!diff.text.same && cut(diff.text) ? [`STAGE'S WHOLE TEXT\n${content.text}`] : []),
    ...(content.files || []).filter((f) => paths.includes(f.path)).map((f) => `STAGE'S WHOLE FILE ${f.path}\n${f.text}`)
  ]
}

const goodToKnow = (notes) => notes.length > 0 && ['GOOD TO KNOW', ...notes.map((w) => `- ${w}`)].join('\n')

/* ---- one part ---- */

/**
 * Compares one part. `part` { part, kind, key }, `item` what Stage sent, `state` Production's (getState), `applyRetired` the
 * keys of the questions whose retired state is copied too. Returns { ...part, state, item, mark, status, content, say, text,
 * retired, problems, warnings }: status is 'same', 'copy' or 'keep' (they differ, but there is nothing to copy), content is the whole new content
 * for 'copy', say are sentences of ours, and text has what people wrote. problems are lines about what can't be copied.
 */
function planPart (part, item, state, { applyRetired = [] } = {}) {
  const { kind, key } = part
  const { live } = state
  const own = !live.none && !(kind === 'questions' && !listOf(live.content).length)
  const falls = ownerOf(kind, key) === 'fallback'
  const plan = { ...part, item, state, mark: `${kind}~${key}~${stageMark(item)}~${liveMark(kind, live)}`, content: null, say: [], text: '', retired: [], problems: [], warnings: [] }
  const done = (status, ...say) => Object.assign(plan, { status, say: [...say, ...plan.say].filter(Boolean) })

  if (item.none) {
    const instead = falls ? `Stage has no ${kind} of its own for this one: it uses the shared ${kind}.` : kind === 'prompt' ? 'Stage uses the built-in prompt.' : 'Nothing is published for this on Stage.'
    if (!own) return done('same', instead, kind === 'prompt' ? 'So does Production.' : falls ? `Production does the same. The shared ${kind} is compared under shared_content.` : 'Production has nothing either.')
    if (kind === 'questions') plan.text = ['ONLY ON PRODUCTION (kept as they are)', ...inPageOrder(live.content.questions).map((q) => `- ${named(q)}${q.retired ? ', retired' : ''}`)].join('\n')
    else plan.text = settingText(kind, live.content)
    return done('keep', instead, `Only Production has ${kind === 'questions' ? 'questions' : 'one'}, and that stays. Nothing is copied.${falls ? ` To copy the shared ${kind}, use shared_content.` : ''}`)
  }

  if (own && item.hash === hashFor(kind, live.content)) return done('same')

  const before = startOf(live)
  if (kind === 'questions') {
    const { content, remarks, warnings, problems, retired } = planQuestions(key, item.content, before, new Set(applyRetired))
    const diff = diffOf(kind, before, content)
    const notes = diff.same ? [] : [...new Set([...warnings, ...warningLines(bank.changeWarnings(key, before, content)), ...pageNotes(key, diff, before, content)])]
    Object.assign(plan, {
      retired,
      problems,
      warnings: notes,
      content: diff.same ? null : content,
      text: [!diff.same && changesText(kind, diff, before, content, { future: true }), ...remarks, goodToKnow(notes)].filter(Boolean).join('\n\n')
    })
    if (!diff.same) return done('copy')
    return remarks.length ? done('keep', 'There is nothing to copy, but the two aren\'t identical.') : done('same', 'Only the internal numbering is different.')
  }

  const { content, problems, warnings = [] } = planSetting(kind, key, item.content, before)
  if (problems.length) {
    plan.problems = problems.map((p) => `- ${p}`)
    plan.text = plan.problems.join('\n')
    return done('keep', 'What Stage has can\'t be used on Production, so it can\'t be copied:')
  }
  const diff = diffOf(kind, before, content)
  if (diff.same) {
    if (own) return done('same')
    return done('keep', falls
      ? `Stage has a ${kind} of its own here with exactly the words of Production's shared ${kind}. Production uses the shared one, so people already get the same. Nothing is copied, because an own copy would no longer follow the shared ${kind}.`
      : 'Stage saved exactly what is built in, and Production uses the built-in one. Nothing is copied.')
  }
  plan.content = content
  plan.warnings = warnings
  plan.text = before ? changesText(kind, diff, before, content, { future: true, owner: ownerOf(kind, key) }) : settingText(kind, content)
  if (before) plan.text = [plan.text, ...wholeTexts(kind, diff, content)].join('\n\n')
  if (warnings.length) plan.text = [plan.text, goodToKnow(warnings)].join('\n\n')
  if (kind === 'template' && !before) plan.say.push('To see how it looks, copy it first and then use show_template_preview on the draft.')
  if (!own && falls) plan.say.push(`IMPORTANT: Production has no ${kind} of its own here and uses the shared ${kind}. Copying gives it its own, and from then on a change to the shared ${kind} no longer reaches it.`)
  return done('copy')
}

/** Whether Production's open draft already has exactly what would be copied. */
const alreadyIn = ({ kind, content, state: { draft } }) => Boolean(draft) && diffOf(kind, draft.content, kind === 'prompt' ? { ...content, promptId: draft.content.promptId } : content).same

module.exports = { planPart, alreadyIn, liveMark, stageMark }
