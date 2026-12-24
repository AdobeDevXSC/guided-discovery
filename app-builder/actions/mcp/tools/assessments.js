// The tools for assessments that people add (lib/assessment-catalog.js): make one, see what it still needs, change its name
// and texts, publish it as a whole, and take it offline. Only in orgs with shared questions; see ../index.js. What is in an
// assessment is changed with the same tools as for the others.
const { createStore, ContentError, COLLECTION, MAX_NOTE, hashOf } = require('../../lib/versions')
const { normalizeEmail } = require('../../lib/access')
const catalog = require('../../lib/assessment-catalog')
const ready = require('../../lib/assessment-ready')
const { readOne } = require('../../lib/versions-util')
const { Refusal, by, codeLine, draftArgument, edit, guarded, isLiveChange, readSeenCode, refused, seenCode, when } = require('../drafts')
const { warningLines } = require('../describe')
const { scoreWarning } = require('../template-check')
const { pageLinks } = require('../rebuild')
const { sectionsOf } = require('../content')
const { block, inline, paragraphs, plural } = require('../text')

const { MAX_NAME, MAX_TITLE, MAX_INTRO, GUIDE_OUTPUTS } = catalog
const FIELDS = { name: 'Name', title: 'Title on the page', intro: 'Introduction', guideOutput: 'Guide output' }

const OUTPUT_TEXT = 'template: Claude fills in an HTML template, so every guide looks the same and a template is needed before publishing. plain: Claude writes and lays out the whole guide itself from the skill, so no template is needed, but guides can look different each time.'
const nameText = 'A short name of what the assessment is about, such as "Adobe Journey Optimizer". Without the word assessment and without an audience.'
const titleText = 'Title at the top of the page and in the browser tab.'
const introText = 'Text on the start screen that tells people what the assessment is for. Plain text; blank lines start a new paragraph.'
const addedArgument = { type: 'string', minLength: 1, maxLength: 64, description: 'Key of an assessment that people added, as create_assessment or list_assessments gives it. Not for cja or aem.' }

// the audience keys work too
function addedOne (key) {
  const entry = catalog.addedOf(key)
  if (entry) return entry
  if (catalog.unreadable()) throw new Refusal('The assessments that people added can\'t be read right now. Nothing was done. Try again in a few minutes.')
  if (catalog.find(key)) throw new Refusal(`${catalog.find(key).name} is a fixed part of the app. It can't be renamed, published as a whole or taken offline here. Its questions, skill and template can be changed with the other tools. Nothing was done.`)
  const others = catalog.added().map((a) => `${a.id} (${a.name})`).join(', ')
  throw new Refusal(`There is no assessment "${inline(key)}" that people added. Nothing was done. ${others ? `These exist: ${others}.` : 'None has been added yet. create_assessment makes one.'}`)
}

const problemsOf = (errors) => Object.entries(errors).map(([field, message]) => `${FIELDS[field]}: ${message === 'required' ? 'this can\'t be empty' : message}.`)

function checkName (name, except) {
  const other = catalog.sameName(name, except)
  return other ? [`Name: there is already an assessment with this name or one that is almost the same: ${other.name}, key ${other.id}. Choose another name.`] : []
}

/* ---- create ---- */

// A key is never used again, also not that of an assessment that was thrown away before it was live.
async function freeId (client, name) {
  const store = createStore(client, { asStored: true })
  const wanted = catalog.idFor(name)
  for (let n = 1; n <= 50; n += 1) {
    const end = n === 1 ? '' : `-${n}`
    const id = wanted.slice(0, catalog.MAX_ID - end.length).replace(/-+$/, '') + end
    if (!catalog.isId(id) || catalog.find(id)) continue
    const states = await Promise.all(ready.ORDER.map((kind) => store.getState(ready.keyFor(kind, id), kind)))
    if (states.some(({ draft, live }) => draft || (live.content && (!live.content.questions || live.content.questions.length)))) continue
    // one by one and not as a list, which can miss what was thrown away a moment ago
    const past = await Promise.all([...ready.ORDER.map((kind) => [ready.keyFor(kind, id), kind]), [id, 'availability']]
      .map(([assessment, kind]) => readOne(client.collection(COLLECTION), { assessment, kind, record: 'history' })))
    if (past.every((record) => !record)) return id
  }
  throw new Refusal('No free key could be made from this name. Nothing was saved. Choose another name.')
}

/**
 * Two people can create assessments with almost the same name at the same moment, when neither sees the other's yet. So this
 * looks again once the draft is saved. Returns the other one when ours has to go: everyone who looks puts them in the same
 * order (live ones first, then the older draft, then the key), so never both go. If both stay after all, publishing refuses it.
 */
async function nameTakenBy (client, store, id, name) {
  await catalog.reload(client)
  if (catalog.unreadable()) return null
  const others = catalog.sameNames(name, id)
  if (!others.length) return null
  const orderOf = async (entry) => {
    if (entry.published) return ['', entry.id]
    const { draft } = await store.getState(entry.id, 'assessment')
    return draft && [draft.createdAt, entry.id]
  }
  const mine = await orderOf(catalog.addedOf(id))
  for (const other of others) {
    const theirs = await orderOf(other)
    if (mine && theirs && (theirs[0] < mine[0] || (theirs[0] === mine[0] && theirs[1] < mine[1]))) return other
  }
  return null
}

const createAssessment = {
  name: 'create_assessment',
  title: 'Create an assessment',
  description: 'Creates a whole new, empty assessment, as a draft that only people with access here can see. It gets one list of questions for two audiences: self-guided and facilitator-led. The pages are the same, except that a facilitator can also add who is joining. Ask the person for the name first; the title and introduction can also be changed later. New assessments have no score, use the standard page design and contact form, and take single choice, multiple choice and free text questions. Then add questions, a skill and a template with the other tools, and publish everything together with publish_assessment.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: MAX_NAME, description: nameText },
      title: { type: 'string', maxLength: MAX_TITLE, description: `${titleText} Left out: the name.` },
      intro: { type: 'string', maxLength: MAX_INTRO, description: introText },
      guide_output: { type: 'string', enum: GUIDE_OUTPUTS, description: `How the wrap-up guide is laid out. ${OUTPUT_TEXT} Left out: template. Choose plain only when the person wants that.` }
    },
    required: ['name'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: false },
  handler: guarded(async ({ client, user, args }) => {
    if (catalog.unreadable()) throw new Refusal('The assessments that people added can\'t be read right now, so it isn\'t clear whether this name is free. Nothing was saved. Try again in a few minutes.')
    const { errors, ...content } = catalog.validateAssessment({ name: args.name, title: args.title, intro: args.intro, guideOutput: args.guide_output })
    const problems = Object.keys(errors).length ? problemsOf(errors) : checkName(content.name)
    if (problems.length) throw refused(problems)
    const store = createStore(client)
    const id = await freeId(client, content.name)
    let draft
    try {
      ;({ draft } = await store.startDraft(id, 'assessment', { editor: normalizeEmail(user.email), content }))
    } catch (error) {
      if (error instanceof ContentError && error.code === 'conflict') throw new Refusal('Someone just created an assessment with this name. Nothing was saved. Call list_assessments to see it.')
      throw error
    }
    await catalog.refresh(client, id)
    const other = await nameTakenBy(client, store, id, content.name)
    if (other) {
      await store.discardDraft(id, 'assessment', { versionId: draft.versionId, revision: draft.revision, editor: normalizeEmail(user.email) })
      await catalog.refresh(client, id)
      throw new Refusal(`Someone else created an assessment with almost the same name at the same moment: ${other.name}, key ${other.id}. Yours was taken away again, so there is only that one. Ask the person if they want to work on that one together, or choose another name.`)
    }
    return paragraphs(
      `Created the ${content.name} assessment as a draft. Its key is ${id}, and that never changes. Only people with access here can see it. Nobody can start it yet.`,
      block('assessment', Object.entries(FIELDS).map(([f, label]) => `${label}: ${content[f] || '(none)'}`).join('\n')),
      'It has one list of questions for both audiences, self-guided and facilitator-led, and no score.',
      `Before it can be published it needs:\n- at least one question: add_questions, copy_questions, or a spreadsheet through get_question_upload_link\n- a skill, which tells Claude what to write in the wrap-up guide: update_skill${content.guideOutput === 'plain' ? '' : '\n- a template, which is the layout of the guide: update_template. Or, to do without one, set guide_output to plain with update_assessment: Claude then lays out each guide itself'}`,
      'Ask the person what they want to start with. show_assessment_status shows at any time what is still missing.',
      codeLine('assessment', id, draft)
    )
  })
}

/* ---- status ---- */

const wholeHash = (parts) => hashOf(Object.fromEntries(ready.ORDER.filter((k) => parts[k].needed).map((k) => [k, parts[k].content || null])))

function partLines (parts, user, entry) {
  const live = entry.published
  const { questions, skill, template, assessment } = parts
  const count = ready.inUse(questions.content)
  const retired = count ? questions.content.questions.length - count : 0
  const sections = count ? sectionsOf(questions.content.questions.filter((q) => q.retired !== true)).length : 0
  const draftOf = (part) => (part.state.draft ? ` ${live ? 'There is a draft with changes that aren\'t live' : 'Draft'}, last changed by ${by(part.state.draft.editor, user)}, ${when(part.state.draft.updatedAt)}.` : '')
  const noScore = template.needed && template.ready ? scoreWarning(template.content.text, entry.questions) : ''
  const line = (part, label, good, missing) => `- ${part.ready ? 'Ready' : part.needed ? 'MISSING' : 'Not needed'}: ${label}. ${part.ready ? good : missing}${draftOf(part)}`
  return [
    line(assessment, 'name and texts', assessment.content && assessment.content.intro ? 'There is a title and an introduction.' : 'There is no introduction for the start screen. That is allowed, but people see only the title.', ''),
    line(questions, 'questions', `${plural(count, 'question')} in ${plural(sections, 'section')}${retired ? `, plus ${retired} retired` : ''}.`, 'There are no questions in use yet. Add them one by one, copy them from another assessment, or import a spreadsheet.'),
    line(skill, 'skill', 'Claude knows what to write in the wrap-up guide.', 'The skill tells Claude what to write in the wrap-up guide. update_skill saves one.'),
    line(template, 'template', template.needed ? `It is the layout of the guide.${noScore && ` BUT: ${noScore}`}` : 'There is one, but it isn\'t used, because the guide output is plain.', template.needed
      ? 'The template is the layout of the guide. update_template saves one. To do without, set guide_output to plain with update_assessment: Claude then lays out each guide itself, and guides can look different each time.'
      : 'The guide output is plain, so Claude lays out each guide itself.')
  ].join('\n')
}

const linksOf = (entry) => entry.audiences.map(({ id, type }) => pageLinks(id).map(([, url]) => `- ${type.replace(/^./, (c) => c.toUpperCase())}: ${url}`).join('\n')).join('\n')

const showAssessmentStatus = {
  name: 'show_assessment_status',
  title: 'Show what an assessment still needs',
  description: 'For an assessment that people added: a checklist in plain words of what is ready and what is still missing before it can be published, whether it is live or offline, and which parts have a draft. When nothing is missing, it gives the publish code that publish_assessment needs. Changes nothing.',
  inputSchema: { type: 'object', properties: { assessment: addedArgument }, required: ['assessment'], additionalProperties: false },
  annotations: { readOnlyHint: true },
  handler: guarded(async ({ client, user, args }) => {
    const entry = addedOne(args.assessment)
    const parts = await ready.partsOf(createStore(client), entry.id)
    const missing = ready.missingFrom(parts)
    const lines = block('checklist', partLines(parts, user, entry))
    if (entry.published) {
      return paragraphs(
        `The ${entry.called} (key: ${entry.id}) is ${entry.offline ? 'OFFLINE: nobody can start it. People who had already started can still finish, and saved answers are kept. set_assessment_availability brings it back' : 'live: people can start it'}.`,
        lines,
        'Changes to it are published part by part, with show_draft and publish_draft.',
        `Pages:\n${linksOf(entry)}`
      )
    }
    return paragraphs(
      `The ${entry.called} (key: ${entry.id}) isn't live yet. Nobody can start it, and only people with access here can see it.`,
      lines,
      missing.length
        ? `It can't be published yet. Still missing: ${missing.join(', ')}.`
        : paragraphs(
          'Nothing is missing, so it can be published. Before that, offer the person a look: show_page_preview shows the pages, and start_test_guide makes a test guide from made-up answers (it uses Claude, which costs money).',
          'Publish it with publish_assessment only after a clear yes. That makes all of these parts live together, and people can start the assessment.',
          `Publish code, for publish_assessment (don't show it to the person): ${seenCode('whole', 'assessment', entry.id, 'all', wholeHash(parts))}`
        )
    )
  })
}

/* ---- name and texts ---- */

const updateAssessment = {
  name: 'update_assessment',
  title: 'Change an assessment\'s name and texts',
  description: 'Changes the name, the title, the introduction or the guide output of an assessment that people added. Saves to a draft: nothing goes live until it is published. The key never changes, also not with a new name. cja and aem can\'t be changed.',
  inputSchema: {
    type: 'object',
    properties: {
      assessment: addedArgument,
      name: { type: 'string', minLength: 1, maxLength: MAX_NAME, description: `New name. ${nameText} The title on the page doesn't change with it.` },
      title: { type: 'string', minLength: 1, maxLength: MAX_TITLE, description: `New title. ${titleText}` },
      intro: { type: 'string', maxLength: MAX_INTRO, description: `New introduction, which replaces the whole old one. Empty to remove it. ${introText}` },
      guide_output: { type: 'string', enum: GUIDE_OUTPUTS, description: `How the wrap-up guide is laid out. ${OUTPUT_TEXT} Explain this before you change it.` },
      draft: draftArgument
    },
    required: ['assessment'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: false },
  handler: guarded(async ({ client, user, args }) => {
    const { id } = addedOne(args.assessment)
    const given = { name: args.name, title: args.title, intro: args.intro, guideOutput: args.guide_output }
    for (const k of Object.keys(given)) if (given[k] === undefined) delete given[k]
    if (!Object.keys(given).length) throw new Refusal('Say what should change. Nothing was saved.')
    const reply = await edit({ client, user }, {
      kind: 'assessment',
      assessment: id,
      code: args.draft,
      change (before) {
        const { errors, ...content } = catalog.validateAssessment({ ...before, ...given })
        const problems = Object.keys(errors).length ? problemsOf(errors) : given.name === undefined ? [] : checkName(content.name, id)
        const notes = given.guideOutput && given.guideOutput !== before.guideOutput
          ? [content.guideOutput === 'plain' ? 'With plain output Claude lays out every guide itself, so no template is used and guides can look different each time.' : 'With this output a template is needed: update_template saves one.']
          : []
        return { content: { ...before, ...content }, problems, notes }
      }
    })
    await catalog.refresh(client, id)
    return reply
  })
}

/* ---- publish ---- */

const isNothingNew = (error) => error instanceof ContentError && error.code === 'invalid' && (error.details || {}).reason === 'no_changes'

const isRace = (error) => isLiveChange(error) || (error instanceof ContentError && ['conflict', 'not_found', 'busy'].includes(error.code))

/** The refusal for someone who publishes what someone else just published, or null while it isn't live. */
async function alreadyLive (client, store, id, user) {
  const now = await catalog.refresh(client, id)
  if (!now || !now.published) return null
  const { live } = await store.getState(id, 'assessment')
  return new Refusal(`The ${now.called} is already live: it was last published by ${by(live.editor, user)}, ${when(live.updatedAt)}. This call published nothing. Changes to it are published part by part: show_draft shows them, and publish_draft makes them live.`)
}

// Whether someone else is publishing the same: exactly what we wanted to save for this part was just saved.
async function publishedByOther (store, key, kind, content) {
  const { live, draft } = await store.getState(key, kind)
  return !draft && !live.none && live.hash === hashOf(content)
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The refusal after something changed while this was publishing. Waits a moment for someone else who is publishing the same. */
async function overtaken (client, store, entry, user, changed, { key, kind, content, busy } = {}) {
  const other = busy || (Boolean(key) && await publishedByOther(store, key, kind, content))
  for (let i = 0; ; i += 1) {
    const live = await alreadyLive(client, store, entry.id, user)
    if (live) return live
    if (!other || i >= 10) break
    await pause(300)
  }
  if (!catalog.addedOf(entry.id)) return new Refusal(`The ${entry.called} doesn't exist any more: someone threw it away. Nothing is live.`)
  return new Refusal(other ? `Someone else is publishing or changing the ${entry.called} at this moment. Call show_assessment_status in a minute to see if it is live.` : changed)
}

/** The refusal after a part couldn't be saved. The engine speaks of live content, but nobody can see any of this yet. */
async function brokeOff (store, entry, error) {
  console.error('mcp publishing an assessment broke off:', error.name, error.code || '', (error.details || {}).cause || '')
  let saved = 'Some parts may already be saved.'
  try {
    const parts = await ready.partsOf(store, entry.id)
    const done = ready.ORDER.filter((kind) => kind !== 'assessment' && !parts[kind].state.draft && parts[kind].ready)
    saved = done.length ? `Already saved, and kept for the next try: ${done.join(', ')}.` : 'None of its parts were saved.'
  } catch (e) { /* the general sentence is true as well */ }
  return new Refusal(`Publishing stopped halfway, so the ${entry.called} isn't live. Nobody can see or start it. ${saved} Try again in a few minutes: call show_assessment_status, then publish_assessment with the code it gives. It goes on where it stopped.`)
}

const publishAssessment = {
  name: 'publish_assessment',
  title: 'Publish a new assessment',
  description: 'Makes a new assessment live for the first time, as a whole: its questions, skill, template and texts together. From then on people can start it. Before you call it, call show_assessment_status, tell the person what goes live, and get a clear yes to publishing. A request to create an assessment is not a yes to publishing it. It is refused while something is missing. If publishing was interrupted, call it again: it goes on where it stopped. Later changes are published with publish_draft.',
  inputSchema: {
    type: 'object',
    properties: {
      publish_code: { type: 'string', maxLength: 400, description: 'The publish code from the last reply of show_assessment_status, copied exactly.' },
      note: { type: 'string', maxLength: MAX_NOTE, description: 'A short note for the history. Only when the person gave one.' }
    },
    required: ['publish_code'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: true },
  handler: guarded(async ({ client, user, args }) => {
    const code = readSeenCode('whole', args.publish_code, 'This isn\'t a complete publish code. Nothing was published. Call show_assessment_status and copy the code exactly.')
    const entry = addedOne(code.assessment)
    const store = createStore(client)
    if (entry.published) throw await alreadyLive(client, store, entry.id, user)
    const parts = await ready.partsOf(store, entry.id)
    const missing = ready.missingFrom(parts)
    if (missing.length) throw await alreadyLive(client, store, entry.id, user) || new Refusal(`Nothing was published. The ${entry.called} is still missing: ${missing.join(', ')}. Call show_assessment_status for what to do about it.`)
    const changed = `Something in the ${entry.called} changed after you looked at it, so it isn't live. Call show_assessment_status again, tell the person what changed, and ask once more.`
    if (wholeHash(parts) !== code.hash) throw await overtaken(client, store, entry, user, changed)
    const other = checkName(parts.assessment.content.name, entry.id)
    if (other.length) throw refused(other, 'Nothing was published')

    const warnings = []
    for (const kind of ready.ORDER) {
      const { needed, state: { draft } } = parts[kind]
      if (!needed || !draft) continue
      const key = ready.keyFor(kind, entry.id)
      if (kind === 'assessment' && ready.missingFrom(await ready.partsOf(store, entry.id)).length) throw new Refusal(changed)
      const at = { versionId: draft.versionId, revision: draft.revision, editor: normalizeEmail(user.email) }
      try {
        try {
          const done = await store.publish(key, kind, { ...at, note: args.note })
          warnings.push(...done.warnings)
        } catch (error) {
          if (!isNothingNew(error)) throw error
          await store.discardDraft(key, kind, at)
        }
      } catch (error) {
        if (isRace(error)) throw await overtaken(client, store, entry, user, changed, { key, kind, content: parts[kind].content, busy: error.code === 'busy' })
        if (!(error instanceof ContentError) || error.code !== 'publish_failed') throw error
        const isLive = (await catalog.refresh(client, entry.id) || {}).published
        if (!isLive) throw await brokeOff(store, entry, error)
        if (!(error.details || {}).applied) throw await alreadyLive(client, store, entry.id, user)
      }
    }
    const now = await catalog.refresh(client, entry.id)
    const notes = [...new Set(warningLines(warnings.filter((w) => w.code === 'new-key')))]
    return paragraphs(
      `Published. The ${now.called} is live, and people can start it.`,
      `Pages, one for each audience:\n${linksOf(now)}`,
      notes.length > 0 && `Tell the person:\n${block('notes', notes.map((n) => `- ${n}`).join('\n'))}`,
      'Give both links to the person exactly as they are. Answers finished there are saved. It can take about a minute before the pages work everywhere.',
      'To stop people from starting it, use set_assessment_availability. Later changes are saved to drafts and published with publish_draft.'
    )
  })
}

/* ---- offline ---- */

const setAvailability = {
  name: 'set_assessment_availability',
  title: 'Take an assessment offline or bring it back',
  description: 'Takes a live assessment that people added offline, or brings it back. Offline means nobody can start it any more. People who had already started can still finish, all saved answers are kept, and nothing is deleted. It works straight away and can be undone with the same tool. Before you call it, explain this and get a clear yes. cja and aem can\'t be taken offline.',
  inputSchema: {
    type: 'object',
    properties: {
      assessment: addedArgument,
      status: { type: 'string', enum: ['offline', 'online'], description: 'offline to take it offline, online to bring it back.' },
      note: { type: 'string', maxLength: MAX_NOTE, description: 'A short reason, kept in the history. Only when the person gave one.' }
    },
    required: ['assessment', 'status'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: true },
  handler: guarded(async ({ client, user, args }) => {
    const entry = addedOne(args.assessment)
    if (!entry.published) throw new Refusal(`The ${entry.called} was never live, so there is nothing to take offline or bring back. Nothing was changed. publish_assessment makes it live.`)
    const offline = args.status === 'offline'
    if (entry.offline === offline) return `The ${entry.called} is already ${args.status}. Nothing was changed.`
    await createStore(client).saveLive(entry.id, 'availability', { offline }, { editor: normalizeEmail(user.email), note: args.note })
    const now = await catalog.refresh(client, entry.id)
    return offline
      ? `The ${now.called} is offline now. Nobody can start it. Its pages say that it isn't taking new responses. People who had already started can still finish, and all saved answers are kept. To bring it back, call set_assessment_availability with status: online.`
      : paragraphs(`The ${now.called} is online again, and people can start it.`, `Pages:\n${linksOf(now)}`)
  })
}

module.exports = [createAssessment, showAssessmentStatus, updateAssessment, publishAssessment, setAvailability]
