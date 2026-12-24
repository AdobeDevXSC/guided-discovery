// Changing content from a tool. Every edit goes through edit(), which saves it to a draft and never touches live
// content; only publish_draft, publish_assessment, restore_version and set_assessment_availability do that.
//
// A draft code is what the assistant carries from one call to the next: which draft, and which revision of it was seen.
// edit() and show_draft return it. Someone who didn't start a draft gets its code only from show_draft, so nobody
// continues or publishes a colleague's changes without having looked at them.
const crypto = require('crypto')
const { createStore, ContentError, hashOf } = require('../lib/versions')
const { normalizeEmail } = require('../lib/access')
const { SHARED_SETTING_ASSESSMENTS } = require('../lib/settings')
const catalog = require('../lib/assessment-catalog')
const { ADMIN_ASSESSMENT_IDS, assessmentOf, bankName, bothAudiences, changed, editorOf, enabled, isUnpublished, nameOf, ownerOf, questionSetOf } = require('./content')
const { errorResult } = require('./messages')
const { PAGE_CHARS, block, inline, paragraphs, splitText } = require('./text')
const { diffOf, withMoves, changesText, pageNotes, warningLines, problemLines } = require('./describe')
const { questionsMessage } = require('./rebuild')

/** Thrown for something the person can solve; its message is the reply. */
class Refusal extends Error {}

const WHATS = ['questions', 'skill', 'prompt', 'template']
const OWN = 'this_assessment_only'
const SHARED = 'shared'

/* ---- codes ---- */

/** Codes of the warnings about a change itself, which showing the change already gives. */
const SEEN_BEFORE = /^(scoring|linked|empty)-/

const sum = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 8)

// The checksum only catches a code that was cut off or made up. It protects nothing: access is checked elsewhere.
function makeCode (type, parts) {
  const body = `${type}.${Buffer.from(parts.join('|')).toString('base64url')}`
  return `${body}.${sum(body)}`
}

function readCode (type, code, problem) {
  const text = String(code).trim()
  const at = text.lastIndexOf('.')
  const body = text.slice(0, at)
  if (at < 0 || !body.startsWith(`${type}.`) || text.slice(at + 1) !== sum(body)) throw new Refusal(problem)
  return Buffer.from(body.slice(type.length + 1), 'base64url').toString('utf8').split('|')
}

// The key the content is stored under. Questions shared by several audiences have one draft, whichever audience was named.
const storedKey = (kind, assessment) => (kind === 'questions' ? questionSetOf(assessment) : assessment)

// A code from before the audiences got one list of questions, for something in the list that isn't used any more.
function codeKey (kind, assessment) {
  const key = storedKey(kind, assessment)
  if (key === assessment) return key
  throw new Refusal(`This code belongs to the older, separate list of questions of the ${nameOf(assessment)}. That list isn't used any more: both audiences now have the questions of the ${bankName(key)}. A draft of the older list is still saved unless someone discarded it, but it can't be shown, changed or published here. Nothing was changed. To make the change after all, start it again on the questions of the ${bankName(key)}.`)
}

const draftCode = (kind, assessment, draft) => makeCode('draft', [kind, assessment, draft.versionId, draft.revision])

function readDraftCode (code) {
  const [kind, assessment, versionId, revision] = readCode('draft', code, 'This draft code isn\'t complete or isn\'t a draft code. Nothing was changed. Copy the code exactly from the last reply about this draft, or call show_draft for a new one.')
  return { kind, assessment: codeKey(kind, assessment), versionId, revision: Number(revision) }
}

/** A code that says: the person has seen this live content (and, for a restore, this version). */
const seenCode = (type, kind, assessment, about, hash) => makeCode(type, [kind, assessment, about, hash])

function readSeenCode (type, code, problem) {
  const [kind, assessment, about, hash] = readCode(type, code, problem)
  return { kind, assessment: codeKey(kind, assessment), about, hash }
}

const codeLine = (kind, assessment, draft) => `Draft code, for the next tool call on this draft (don't show it to the person): ${draftCode(kind, assessment, draft)}`

/* ---- arguments ---- */

const draftArgument = {
  type: 'string',
  maxLength: 400,
  description: 'The draft code from the last reply about this draft, copied exactly. Leave it out for the first change: that starts a draft.'
}
const appliesToArgument = (what) => ({
  type: 'string',
  enum: [OWN, SHARED],
  description: `Which ${what} to change. ${OWN}: only for this assessment; if it uses the shared ${what} now, it gets its own copy. ${SHARED}: the ${what} used by every assessment without its own. When the person hasn't said which, ask them; never choose for them.`
})

/** Whose content a tool is about, as the engine names it: '' for what is shared. */
const targetOf = (kind, args) => (kind === 'prompt' || (kind !== 'questions' && args.applies_to === SHARED) ? '' : storedKey(kind, args.assessment))

/* ---- words ---- */

/** "questions of the CJA self-guided assessment (self-guided)", "shared skill". */
function contentName (kind, assessment) {
  if (kind === 'questions') return `questions of the ${bankName(assessment)}`
  if (kind === 'assessment') return `name and texts of the ${nameOf(assessment)}`
  return assessment ? `${kind} of the ${nameOf(assessment)}` : `shared ${kind}`
}

const by = (email, user) => {
  const who = editorOf(email)
  if (!who) return 'someone whose name wasn\'t recorded'
  return user && who === normalizeEmail(user.email) ? `you (${who})` : who
}
const when = (at) => changed({ updatedAt: at }) || 'at a time that wasn\'t recorded'
const isMany = (kind) => kind === 'questions' || kind === 'assessment' // "questions", "name and texts"
const verb = (kind) => (isMany(kind) ? 'have' : 'has')

/** Says that there is a draft of an assessment that people added, for when nothing of it is live. '' when there is none. */
async function draftNote (client, kind, assessment, user) {
  const { draft } = await createStore(client).getState(catalog.addedOf(assessment).questions, kind)
  return draft ? `There is a draft of ${isMany(kind) ? 'them' : 'it'}, last changed by ${by(draft.editor, user)}, ${when(draft.updatedAt)}. show_draft shows it.` : ''
}

/** Which assessments a change to this content reaches: { using, own }. */
async function reachOf (store, kind, assessment) {
  if (assessment) return { using: [assessment], own: [] }
  if (kind === 'prompt') return { using: ADMIN_ASSESSMENT_IDS, own: [] }
  const states = await Promise.all(SHARED_SETTING_ASSESSMENTS.map(async (id) => ({ id, own: !(await store.getState(id, kind)).live.none })))
  return { using: states.filter((s) => !s.own).map((s) => s.id), own: states.filter((s) => s.own).map((s) => s.id) }
}

/** Says who is affected by a change. '' for questions that one audience uses. */
async function sharedLine (store, kind, assessment) {
  if (kind === 'questions') {
    const both = bothAudiences(assessment)
    return both ? `This changes the ${assessmentOf(assessment).name} questions for both audiences: ${both}.` : ''
  }
  if (kind === 'prompt') return 'There is one prompt for all assessments: a change to it affects the wrap-up guide of every assessment.'
  if (kind === 'assessment') return 'The name and texts are the same for both audiences. The key never changes.'
  if (catalog.addedOf(assessment)) return `This ${kind} belongs to the ${nameOf(assessment)} only, and both audiences use it. Nothing else is affected.`
  if (assessment) return `This ${kind} belongs to the ${nameOf(assessment)} only. ${enabled() ? 'Nothing else is' : 'Other assessments aren\'t'} affected.`
  const { using, own } = await reachOf(store, kind, assessment)
  return [
    `This is the shared ${kind}.`,
    using.length ? `A change to it affects ${using.map((id) => `the ${nameOf(id)}`).join(' and ')}.` : 'No assessment uses it at the moment.',
    own.length ? `The ${own.map(nameOf).join(' and the ')} ${own.length > 1 ? 'have' : 'has'} a ${kind} of its own and isn't affected.` : ''
  ].filter(Boolean).join(' ')
}

/* ---- refusals ---- */

/** What a draft changes, in one line. The engine only writes it down when a draft is published. */
function draftSummary (kind, { live, draft }) {
  const start = live.none && live.fallback ? live.fallback.content : live.content
  return inline(diffOf(kind, start, draft.content).summary)
}

function openDraft (kind, assessment, state, user) {
  const { draft } = state
  const own = draft.editor === normalizeEmail(user.email)
  const unpublished = isUnpublished(assessment)
  return new Refusal(paragraphs(
    `There is already an open draft of the ${contentName(kind, assessment)}. It was last changed by ${by(draft.editor, user)}, ${when(draft.updatedAt)}. Your change was not saved.`,
    `${unpublished ? 'What is in it' : 'Compared with what is live'}:\n${block('summary', draftSummary(kind, state))}`,
    `Ask the person what they want:\n- Continue this draft. Their change is added to it, and everything in it goes live together.${unpublished ? '' : '\n- Publish this draft first, then make the change.'}\n- Discard this draft, then make the change.${own ? '' : '\nIt is a colleague\'s work, so suggest checking with them before publishing or discarding it.'}`,
    'Don\'t choose for them. For each of these, call show_draft first: it shows what is in the draft and gives the draft code.'
  ))
}

const GONE = 'This draft no longer exists. It was published or discarded in the meantime. Nothing was changed. Call show_history to see what happened. To make the change anyway, call the tool again without a draft code: that starts a new draft.'

function staleDraft (kind, assessment, draft, user) {
  if (!draft) return new Refusal(GONE)
  return new Refusal(`The draft of the ${contentName(kind, assessment)} was changed in the meantime by ${by(draft.editor, user)}, ${when(draft.updatedAt)}. Nothing was changed now, so nobody's work is lost. Call show_draft to show the person what is in it, and ask if they want to go on with it.`)
}

const MAX_PROBLEMS = 20
const MAX_LINE = 10000
const MAX_LINES = 30000

/** Lines of problems as one refusal. They can quote stored text, so they go between markers. */
function refused (problems, outcome = 'Nothing was saved') {
  const lines = []
  let size = 0
  for (const p of problems.slice(0, MAX_PROBLEMS)) {
    lines.push(`- ${p.length > MAX_LINE ? `${p.slice(0, MAX_LINE)}… (cut off here)` : p}`)
    size += lines[lines.length - 1].length
    if (size > MAX_LINES - MAX_LINE) break
  }
  const left = problems.length - lines.length
  return new Refusal(paragraphs(
    `${outcome}, because of ${problems.length > 1 ? 'these problems' : 'this problem'}:`,
    block('problems', lines.join('\n')),
    left > 0 && `And ${left} more ${left > 1 ? 'problems' : 'problem'}. Solve these first.`
  ))
}

// What the engine refuses, in words for people. Returns null for what isn't theirs to solve.
function refusalFor (error) {
  if (!(error instanceof ContentError)) return null
  const d = error.details || {}
  if (error.code === 'not_found') return new Refusal(GONE)
  if (error.code === 'invalid' && d.errors && d.reason !== 'no_changes' && !d.errors.content && !d.errors.version) return refused(problemLines(d.errors))
  return new Refusal(error.code === 'invalid' && d.errors ? `Nothing was changed.\n\n${block('problem', error.message)}` : error.message)
}

/** Whether the engine refused because the live content, or the shared content used instead, isn't what the person has seen. */
const isLiveChange = (error) => error instanceof ContentError && error.code === 'conflict' && ['live_changed', 'shared_changed'].includes(error.details.reason)

/** Wraps a handler, so that what the person can solve becomes a reply in plain words instead of a general error. */
const guarded = (handler) => async (context) => {
  try {
    return await handler(context)
  } catch (error) {
    const refusal = error instanceof Refusal ? error : refusalFor(error)
    if (!refusal) throw error
    return errorResult(refusal.message)
  }
}

const WHOLE = 'Show the person these changes. This assessment isn\'t live yet, so this goes live together with the rest of it. show_assessment_status shows what is still missing.'
const PREVIEW_OFFER = 'Before publishing, offer to show the person the page with the draft questions in it. Nothing they enter there is saved. show_page_preview gives the link.'

/* ---- editing ---- */

/** The first part of a long list of changes, with where to find the rest. */
function firstPage (text) {
  const [first, ...rest] = splitText(text, PAGE_CHARS)
  return { text: first, more: rest.length ? 'There are more changes than fit here. show_draft shows all of them.' : '' }
}

const sameDraft = (draft, code) => Boolean(draft) && draft.versionId === code.versionId && draft.revision === code.revision

/**
 * What people asked to move in this draft, for later replies: `earlier` and what this change moved, without what is back in
 * its place. Nothing when a file gave a new order, because then nobody named what was moved.
 */
function movesToKeep (start, content, diff, earlier, moved = []) {
  if (!moved.length && (diff.moved.length || diff.sections.moved.length)) return []
  const all = withMoves(diffOf('questions', start, content), start, content, [...earlier, ...moved])
  return [
    ...all.moved.filter((m) => m.asked).map(({ question, title }) => ({ question, title: inline(title).slice(0, 200) })),
    ...all.sections.moved.filter((m) => m.asked).map(({ section, title }) => ({ section, title: inline(title).slice(0, 200) }))
  ].slice(0, 200)
}

/**
 * Makes one change in a draft and resolves to the reply. Throws a Refusal (see guarded) when it can't be saved.
 *   context     { client, user } of the handler; the editor recorded is always the signed-in person
 *   kind        'questions', 'skill', 'prompt', 'template' or 'assessment' (the name and texts of an added one)
 *   assessment  its key, or '' for what is shared (see targetOf)
 *   code        the draft code the caller passed, if any
 *   change      (content, { live }) => { content, problems?, warnings?, notes?, moved? }, or a promise of it. Gets the draft's
 *               content, or the live content when there is no draft yet (null when there is none), and returns the whole new
 *               content. problems: sentences; any problem means that nothing is saved. warnings: what to tell the
 *               person about the content. notes: sentences for the reply itself. moved: what the person asked to move, as
 *               [{ question } | { section }]; the content alone only shows which ones ended up in another place.
 *   keepKeys    for a new draft: refuse a question or option key that was used before, instead of giving it another one
 */
async function edit ({ client, user }, { kind, assessment, code, change, keepKeys }) {
  const store = createStore(client)
  const editor = normalizeEmail(user.email)
  const seen = code === undefined ? null : readDraftCode(code)
  if (seen && (seen.kind !== kind || seen.assessment !== assessment)) {
    throw new Refusal(`This draft code belongs to the ${contentName(seen.kind, seen.assessment)}, not to the ${contentName(kind, assessment)}. Nothing was changed. Each has its own draft: leave the code out to start one here.`)
  }
  const state = await store.getState(assessment, kind)
  const { live, draft } = state
  if (seen && !sameDraft(draft, seen)) throw staleDraft(kind, assessment, draft, user)
  if (!seen && draft) throw openDraft(kind, assessment, state, user)

  const start = live.none && live.fallback ? live.fallback.content : live.content
  const before = draft ? draft.content : start
  const { content, problems = [], warnings = [], notes = [], moved } = await change(before, { live })
  if (problems.length) throw refused(problems)
  const diff = kind === 'questions' ? withMoves(diffOf(kind, before, content), before, content, moved) : diffOf(kind, before, content)
  if (diff.same) {
    return paragraphs(
      `This changes nothing: the ${contentName(kind, assessment)} already ${isMany(kind) ? 'are' : 'is'} like that${draft ? ' in the draft' : ''}. Nothing was saved.`,
      warnings.length > 0 && block('notes', warnings.map((w) => `- ${w}`).join('\n')),
      draft && codeLine(kind, assessment, draft)
    )
  }

  const asked = kind === 'questions' ? movesToKeep(start, content, diff, (draft && draft.moved) || [], moved) : undefined
  let saved
  try {
    saved = draft
      ? await store.saveDraft(assessment, kind, content, { versionId: draft.versionId, revision: draft.revision, editor, moved: asked })
      : await store.startDraft(assessment, kind, { editor, content, moved: asked, keepKeys })
  } catch (error) {
    if (!(error instanceof ContentError) || !['conflict', 'not_found'].includes(error.code)) throw error
    // someone was quicker, between reading and saving
    const now = await store.getState(assessment, kind)
    throw now.draft && !draft ? openDraft(kind, assessment, now, user) : staleDraft(kind, assessment, now.draft, user)
  }
  const usesShared = live.none && live.fallback && live.fallback.from === 'shared'
  if (!draft && (saved.draft.baseHash !== live.hash || (usesShared && saved.draft.baseSharedHash !== hashOf(live.fallback.content)))) {
    // the change was made on content that is no longer the live one, so publishing it would undo the newer change
    await store.discardDraft(assessment, kind, { versionId: saved.draft.versionId, revision: saved.draft.revision, editor })
    throw new Refusal(`The live ${contentName(kind, assessment)} changed at the same moment. Nothing was saved. Make the change again: it will start from the newest content.`)
  }

  const engine = saved.warnings.filter((w) => w.code === 'new-key' || w.code === 'kept-from-live')
  const goodToKnow = [...new Set([...warnings, ...warningLines(engine), ...(kind === 'questions' ? pageNotes(assessment, diff, before, content) : [])])]
  const changes = firstPage(changesText(kind, diff, before, content, { owner: await ownerOf(store, kind, assessment) }))
  const conflict = Boolean(draft && draft.conflict)
  return paragraphs(
    `Saved in ${draft ? 'the' : 'a new'} draft of the ${contentName(kind, assessment)}. Nothing is live yet.`,
    [await sharedLine(store, kind, assessment), ...notes].filter(Boolean).join('\n'),
    'What this changed:',
    block('changes', paragraphs(changes.text, goodToKnow.length > 0 && `GOOD TO KNOW\n${goodToKnow.map((w) => `- ${w}`).join('\n')}`)),
    changes.more,
    goodToKnow.length > 0 && 'Tell the person what is under GOOD TO KNOW.',
    draft && 'This draft also has earlier changes. show_draft shows all of them together.',
    conflict && kind !== 'questions' && `WARNING, TELL THE PERSON THIS FIRST: the live ${contentName(kind, assessment)} ${verb(kind)} changed after this draft was started. Publishing the draft as it is could undo those newer changes. Call show_draft to see how, before publishing.`,
    draft && !draft.conflict && draft.sharedChanged && `The shared ${kind} changed since this draft was made from it. Call show_draft to see how, before publishing.`,
    kind === 'questions' && PREVIEW_OFFER,
    kind === 'questions'
      ? questionsMessage(assessment, 'saved', { conflict })
      : isUnpublished(assessment) ? WHOLE : conflict ? 'Show the person these changes, and don\'t ask yet if they should go live. First show them with show_draft what changed live, and let them choose.' : 'Tell the person that this is saved as a draft and isn\'t live yet. Show them these changes and ask if they should go live. Publish with publish_draft only after a clear yes.',
    codeLine(kind, assessment, saved.draft)
  )
}

module.exports = {
  Refusal, SEEN_BEFORE, WHATS, OWN, SHARED,
  draftArgument, appliesToArgument, targetOf,
  PREVIEW_OFFER, WHOLE, edit, guarded, isLiveChange, refused, staleDraft,
  makeCode, readCode, readDraftCode, seenCode, readSeenCode, codeLine,
  contentName, by, when, draftNote, isMany, verb, sharedLine, draftSummary
}
