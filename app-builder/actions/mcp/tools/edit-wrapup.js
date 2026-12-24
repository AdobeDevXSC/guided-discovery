// The tools that change what a wrap-up guide is made from: the skill, the prompt and the template. Each saves to a draft;
// see ../drafts.js.
const settings = require('../../lib/settings')
const { assessmentArgument, nameOf, thisOne } = require('../content')
const { OWN, SHARED, Refusal, appliesToArgument, draftArgument, edit, guarded, targetOf } = require('../drafts')
const { problemLines } = require('../describe')
const { applyEdits, editsArgument } = require('../replace')
const { checkTemplate } = require('../template-check')
const { inline } = require('../text')

const annotations = { readOnlyHint: false, destructiveHint: false }
const DRAFT = 'Saves to a draft: nothing goes live until publish_draft.'
const SMALL = 'For a small change use `edits`, not the whole text. Read the current text first.'
// above every limit on these texts, so that the shared checks answer with the real one
const LONG = 500000

const nameArgument = { type: 'string', maxLength: 1000, description: 'New name. Leave out to keep it.' }
const textArgument = (what) => ({ type: 'string', maxLength: LONG, description: `The whole new ${what}. It replaces all of the current text, so nothing may be left out by accident.` })

/** The new text: replaced in full, edited, or as it was. */
function nextText (current, { text, edits }, label = '') {
  const at = label ? `${label}: ` : ''
  if (text !== undefined && edits) return { problems: [`${at}Give either the whole new text or small changes, not both.`] }
  if (text !== undefined) return { text, problems: [] }
  if (!edits) return { text: current, problems: [] }
  if (!current) return { problems: [`${at}There is no text to change yet. Give the whole text.`] }
  const r = applyEdits(current, edits)
  return { text: r.text, problems: r.problems.map((p) => at + p) }
}

function needSomething (args, fields) {
  if (fields.every((f) => args[f] === undefined)) throw new Refusal('Say what should change. Nothing was saved.')
}

// Which skill or template is changed, with what the person has to know about that choice.
function choice (what, args) {
  if (args.applies_to === SHARED && !settings.SHARED_SETTING_ASSESSMENTS.includes(args.assessment)) {
    throw new Refusal(`The ${nameOf(args.assessment)} never uses the shared ${what}, so changing that would have no effect on it. Nothing was saved. To change its own ${what}, use applies_to: ${OWN}.`)
  }
  return ({ live }) => {
    if (args.applies_to === SHARED || !live.none) return []
    return [live.fallback
      ? `Until now the ${nameOf(args.assessment)} used the shared ${what}. This draft is a separate copy of it. Once it is published, later changes to the shared ${what} no longer reach ${thisOne(args.assessment)}.`
      : `The ${nameOf(args.assessment)} had no ${what} until now.`]
  }
}

/* ---- skill ---- */

const FILE_ACTIONS = ['add', 'replace', 'edit', 'remove']

function changeFiles (files, changes) {
  let next = files.map((f) => ({ ...f }))
  const problems = []
  for (const c of changes) {
    const path = c.path.trim()
    const file = next.find((f) => f.path === path)
    const label = `File "${inline(path)}"`
    const names = next.map((f) => f.path).join(', ') || 'none'
    if (c.action === 'add' && file) problems.push(`${label}: there is already a file with this name. To put new text in it, use replace.`)
    else if (c.action !== 'add' && !file) problems.push(`${label}: there is no such file. The files are: ${names}.`)
    else if (c.action === 'remove') next = next.filter((f) => f !== file)
    else if ((c.action === 'edit') !== Boolean(c.edits) || (c.action === 'edit') === (c.text !== undefined)) problems.push(`${label}: ${c.action === 'edit' ? 'give the small changes in `edits`, without `text`' : 'give the whole text of the file in `text`, without `edits`'}.`)
    else {
      const r = nextText(file ? file.text : '', c, label)
      problems.push(...r.problems)
      if (r.problems.length) continue
      if (file) file.text = r.text
      else next.push({ path, text: r.text })
    }
  }
  return { files: next, problems }
}

const updateSkill = {
  name: 'update_skill',
  title: 'Change a skill',
  description: `Changes a skill, the instructions Claude follows when it writes a wrap-up guide: its text, its name and its resource files. ${SMALL} show_skill shows the live text; when a draft is open, show_draft with show: content shows the draft's. ${DRAFT} Some assessments share one skill: the person must say whether the change is for this assessment only or for the shared one.`,
  inputSchema: {
    type: 'object',
    properties: {
      assessment: assessmentArgument,
      applies_to: appliesToArgument('skill'),
      name: nameArgument,
      text: textArgument('skill text'),
      edits: editsArgument(LONG),
      files: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        description: 'Changes to resource files, the extra texts sent to Claude with the skill.',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', minLength: 1, maxLength: 300, description: 'Name of the file with its folder, such as resources/tone.md.' },
            action: { type: 'string', enum: FILE_ACTIONS, description: 'add a new file, replace all of its text, edit small parts of it, or remove it.' },
            text: { type: 'string', maxLength: LONG, description: 'For add and replace: the whole text of the file.' },
            edits: editsArgument(LONG)
          },
          required: ['path', 'action'],
          additionalProperties: false
        }
      },
      draft: draftArgument
    },
    required: ['assessment', 'applies_to'],
    additionalProperties: false
  },
  annotations,
  handler: guarded(async ({ client, user, args }) => {
    needSomething(args, ['name', 'text', 'edits', 'files'])
    const notesFor = choice('skill', args)
    return edit({ client, user }, {
      kind: 'skill',
      assessment: targetOf('skill', args),
      code: args.draft,
      change (current, state) {
        const before = current || { name: '', text: '', files: [] }
        const t = nextText(before.text, args)
        const f = changeFiles(before.files || [], args.files || [])
        const problems = [...t.problems, ...f.problems]
        if (problems.length) return { problems }
        const { errors, name, text, files } = settings.validateSkill({ name: args.name === undefined ? before.name : args.name, text: t.text, files: f.files })
        return { content: { ...before, name, text, files }, problems: problemLines(errors), notes: notesFor(state) }
      }
    })
  })
}

/* ---- prompt ---- */

const updatePrompt = {
  name: 'update_prompt',
  title: 'Change the prompt',
  description: `Changes the prompt sent to Claude with every finished assessment. There is one prompt for all assessments: tell the person so before you change it. For something that should apply to one assessment only, change its skill instead. ${SMALL} ${DRAFT}`,
  inputSchema: {
    type: 'object',
    properties: { name: nameArgument, text: textArgument('prompt text'), edits: editsArgument(LONG), draft: draftArgument },
    additionalProperties: false
  },
  annotations,
  handler: guarded(async ({ client, user, args }) => {
    needSomething(args, ['name', 'text', 'edits'])
    return edit({ client, user }, {
      kind: 'prompt',
      assessment: '',
      code: args.draft,
      change (current) {
        const before = current || { promptId: '', name: '', text: '' }
        const t = nextText(before.text, args)
        if (t.problems.length) return { problems: t.problems }
        const { errors, name, text } = settings.validatePrompt({ promptId: before.promptId, name: args.name === undefined ? before.name : args.name, text: t.text })
        return { content: { ...before, name, text }, problems: problemLines(errors) }
      }
    })
  })
}

/* ---- template ---- */

const updateTemplate = {
  name: 'update_template',
  title: 'Change a template',
  description: `Changes a template, the HTML layout of the wrap-up guide with {{fields}} for Claude's text. The result is checked and filled with example data first; a template with a mistake isn't saved. ${SMALL} show_template shows the live text; when a draft is open, show_draft with show: content shows the draft's. ${DRAFT} Some assessments share one template: the person must say whether the change is for this assessment only or for the shared one.`,
  inputSchema: {
    type: 'object',
    properties: {
      assessment: assessmentArgument,
      applies_to: appliesToArgument('template'),
      text: textArgument('template'),
      edits: editsArgument(LONG),
      draft: draftArgument
    },
    required: ['assessment', 'applies_to'],
    additionalProperties: false
  },
  annotations,
  handler: guarded(async ({ client, user, args }) => {
    needSomething(args, ['text', 'edits'])
    const notesFor = choice('template', args)
    return edit({ client, user }, {
      kind: 'template',
      assessment: targetOf('template', args),
      code: args.draft,
      change (current, state) {
        const before = (current && current.text) || ''
        const t = nextText(before, args)
        if (t.problems.length) return { problems: t.problems }
        const { text, problems, warnings } = checkTemplate(t.text, before, args.assessment)
        return { content: { ...current, text }, problems, warnings, notes: [...notesFor(state), 'It was filled with example data without errors.'] }
      }
    })
  })
}

module.exports = [updateSkill, updatePrompt, updateTemplate]
