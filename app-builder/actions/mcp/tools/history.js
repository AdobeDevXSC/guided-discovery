// The tools for earlier versions: list them, look at one, and make one live again.
const { createStore, MAX_NOTE } = require('../../lib/versions')
const bank = require('../../lib/versions-questions')
const { normalizeEmail } = require('../../lib/access')
const { SHARED_SETTING_ASSESSMENTS } = require('../../lib/settings')
const catalog = require('../../lib/assessment-catalog')
const ready = require('../../lib/assessment-ready')
const { assessmentArgument, audiencesOf, bothAudiences, enabled, isUnpublished, nameOf, ownerOf, pageArgument, questionSetOf, titleOf } = require('../content')
const {
  Refusal, SEEN_BEFORE, WHATS, OWN, SHARED, by, contentName, guarded, isLiveChange, readSeenCode, seenCode, sharedLine, verb, when
} = require('../drafts')
const { changesText, pageNotes, quote, warningLines, withMoves } = require('../describe')
const { contentPages } = require('../content-pages')
const { questionsMessage } = require('../rebuild')
const { block, inline, paragraphs, pick, splitText } = require('../text')

const PER_PAGE = 20
const whatArgument = { type: 'string', enum: WHATS, description: 'Kind of content.' }
const appliesTo = { type: 'string', enum: [OWN, SHARED], description: 'For a skill or template: the assessment\'s own or the shared one. Left out: the one the assessment uses now.' }
const needsAssessment = { ...assessmentArgument, description: `${assessmentArgument.description} Not needed for the prompt or for what is shared.` }

// What the arguments mean: { assessment ('' for shared), note }, the note saying which one was chosen when that wasn't given.
async function resolve (store, { what, assessment, applies_to: scope }) {
  if (what === 'prompt' || (scope === SHARED && what !== 'questions')) return { assessment: '' }
  if (!assessment) throw new Refusal(`Say for which assessment. ${what === 'questions' ? '' : `For the shared ${what}, use applies_to: ${SHARED}.`}`.trim())
  if (what === 'assessment') return { assessment }
  if (what === 'questions') return { assessment: questionSetOf(assessment) }
  if (scope === OWN || !SHARED_SETTING_ASSESSMENTS.includes(assessment)) return { assessment }
  const { live } = await store.getState(assessment, what)
  return live.none
    ? { assessment: '', note: `The ${nameOf(assessment)} ${live.fallback ? `uses the shared ${what}, so this is about the shared one` : `has no ${what} of its own, so this is about the shared one, and none is saved there now`}. If it had its own before, applies_to: ${OWN} shows that.` }
    : { assessment, note: `The ${nameOf(assessment)} has a ${what} of its own, so this is about that one. applies_to: ${SHARED} shows the shared one.` }
}

// the notes the engine writes itself say no more than the line above them
const ownNote = (v) => v.note && !['first', 'outside', 'withdrawn'].includes(v.source) && v.note !== `Restored version ${v.restoredFrom}`

// Drafts that were discarded before the engine wrote down what was in them.
const withSummaries = (store, assessment, kind, items) => Promise.all(items.map(async (v) => {
  if (v.status !== 'discarded' || v.summary) return v
  try {
    const { changes, diff } = await store.explain(assessment, kind, v.versionId)
    return { ...v, summary: (changes || diff).summary }
  } catch (error) {
    console.error('mcp describing a discarded draft failed:', error.name, error.httpStatusCode || error.code || '')
    return v
  }
}))

/** Says that an audience had its own list of questions before the audiences shared one, if it has a history of its own. */
async function beforeSharing (client, set) {
  const stored = createStore(client, { asStored: true })
  const had = await Promise.all(audiencesOf(set).filter((key) => key !== set).map(async (key) => {
    const { items } = await stored.history(key, 'questions', { limit: 1 })
    return items.length ? key : null
  }))
  return had.filter(Boolean).map((key) => `The ${titleOf(key)} had a separate list of questions until both audiences got this one. That older list and its history are kept, but aren't used any more and can't be shown or restored here.`).join('\n')
}

// A version of an added assessment without what it needs to be live, such as the empty start of its history. Going back to
// it would only take away what people use, so it is never offered or restored.
const isEmpty = (kind, assessment, v) => Boolean(catalog.addedOf(assessment)) && v.status === 'published' && !ready.isThere(kind, v.content)
const isEmptyLine = (kind, assessment, version) => `Version ${version} ${kind === 'questions' ? 'has no questions in use' : 'is empty'}, so it can't be restored: that would only take away ${kind === 'assessment' ? 'the name and texts' : `the ${kind}`} of the ${titleOf(assessment)}.`
// The history of an added assessment starts empty, so what was first saved is its version 2.
const firstLine = (assessment, version) => (catalog.addedOf(assessment) && version === 2 ? ', the first one with content' : '')

// `assessment` tells whether this is of an assessment that people added: those start empty, and nothing of them is live
// until the whole assessment is.
function entry (v, live, user, assessment, kind, owner) {
  const unpublished = isUnpublished(assessment)
  const empty = v.source === 'first' && (v.none || Boolean(catalog.addedOf(assessment)))
  const gone = !empty && v.none && nothingThen(kind, assessment, owner)
  const what = [gone, !gone && v.summary && `${v.status === 'discarded' ? 'What was in it: ' : ''}${inline(v.summary)}`, movedLine(v), ownNote(v) && `Reason given: ${inline(v.note)}`].filter(Boolean).map((l) => `\n  ${l}`).join('')
  const who = (at) => `by ${by(v.editor, user)}, ${when(at)}`
  if (v.status === 'discarded') {
    const [last, thrower] = [v.editor, v.discardedBy || v.editor].map((p) => by(p, user))
    return `- Discarded draft, never live. Discarded by ${thrower}, ${when(v.updatedAt)}.${last === thrower ? '' : ` Last changed by ${last}.`}${what}\n  (to show it: discarded_draft: ${v.versionId})`
  }
  if (empty && catalog.addedOf(assessment)) return `- Start of the history (version ${v.version}: empty, never live). ${nothingThen(kind, assessment, owner, true)}`
  const head = `- Version ${v.version}${firstLine(assessment, v.version)}${unpublished ? (v.version === live.version ? ' (saved, but not live: nobody can see it until the whole assessment is published)' : '') : v.version === live.version ? ' (LIVE NOW)' : ''}`
  if (v.status === 'failed') return `${head}: publishing failed and was undone, ${who(v.createdAt)}${what}`
  if (v.status === 'publishing') return `${head}: publishing hasn't finished, ${who(v.createdAt)}${what}`
  if (empty) return `${head}: this is where the history starts. ${nothingThen(kind, assessment, owner, true)}`
  const how = {
    first: 'this is where the history starts, with the content as it was before the first change made here',
    outside: 'changed in another way than through this assistant, for example in the admin viewer',
    withdrawn: 'removed again, before the assessment was ever live',
    restore: v.restoredFrom ? `version ${v.restoredFrom} was restored` : 'an earlier version was restored'
  }[v.source]
  return `${head}${how ? `: ${how}` : ''}, ${who(v.publishedAt || v.updatedAt)}${what}`
}

// What was used at a moment when nothing of its own was saved: at the start of the history, or because it was removed.
function nothingThen (kind, assessment, owner, start) {
  if (kind === 'prompt') return 'The built-in prompt was used.'
  if (owner === 'shared') return start ? `There was no shared ${kind} yet.` : `The shared ${kind} was removed.`
  if (owner === 'fallback') return start ? `The ${nameOf(assessment)} had no ${kind} of its own then: it used the shared one.` : `The ${nameOf(assessment)} went back to the shared ${kind}.`
  return start ? 'There was nothing here yet.' : ''
}

const NAMED = 5
function movedLine ({ moved = [] }) {
  if (!moved.length) return ''
  const left = moved.length - NAMED
  return `Moved: ${moved.slice(0, NAMED).map((m) => `${m.section ? 'the section ' : ''}${quote(m.title || m.question || m.section)}`).join(', ')}${left > 0 ? ` and ${left} more` : ''}`
}

function goneLine (kind, assessment, owner) {
  if (!assessment) return `There is no shared ${kind} any more.`
  return `The ${nameOf(assessment)} no longer has a ${kind} of its own.${owner === 'fallback' ? ` It uses the shared ${kind} again.` : ''}`
}

/** What wrap-up guides are made with after a version was restored in which nothing was saved. */
function usedInstead (kind, assessment, owner) {
  if (kind === 'prompt') return 'Wrap-up guides made from now on use the built-in prompt.'
  if (owner === 'fallback') return `Wrap-up guides made from now on use the shared ${kind}.`
  const whose = assessment ? `the ${nameOf(assessment)}` : `${enabled() ? 'audiences' : 'assessments'} that don't have a ${kind} of their own`
  return kind === 'skill'
    ? `No wrap-up guides can be made for ${whose} until one is saved and published.`
    : `Without a template, Claude lays out the guides for ${whose} itself from now on.`
}

const showHistory = {
  name: 'show_history',
  title: 'Show the history',
  description: 'Lists the earlier versions of the questions, skill, prompt or template: what changed, when and by whom, newest first, with version numbers for show_version. Also lists discarded drafts. Changes nothing.',
  inputSchema: {
    type: 'object',
    properties: { what: whatArgument, assessment: needsAssessment, applies_to: appliesTo, page: pageArgument },
    required: ['what'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  handler: guarded(async ({ client, user, args }) => {
    const store = createStore(client)
    const { assessment, note } = await resolve(store, args)
    const name = contentName(args.what, assessment)
    const page = args.page || 1
    const before = page === 1 && args.what === 'questions' && !catalog.addedOf(assessment) && bothAudiences(assessment) && await beforeSharing(client, assessment).catch(() => '')
    const { live, draft } = await store.getState(assessment, args.what)
    const { items, nextOffset } = await store.history(assessment, args.what, { limit: PER_PAGE, offset: (page - 1) * PER_PAGE })
    if (!items.length) {
      if (page > 1) throw new Refusal('There is no such page. Ask for a lower page number.')
      return paragraphs(note, `There is no history of the ${name} yet. It starts with the first change that is made through this assistant.`, before)
    }
    const owner = await ownerOf(store, args.what, assessment)
    return paragraphs(
      note,
      `History of the ${name}, newest first.${page > 1 ? ` Page ${page}.` : ''}`,
      page === 1 && draft && `There is also an open draft, last changed by ${by(draft.editor, user)}, ${when(draft.updatedAt)}. show_draft shows it.`,
      page === 1 && live.changedOutside && !isUnpublished(assessment) && 'What is live now was changed in another way than through this assistant, for example in the admin viewer. It gets its own version with the next change.',
      block('history', (await withSummaries(store, assessment, args.what, items)).map((v) => entry(v, live, user, assessment, args.what, owner)).join('\n')),
      nextOffset ? `There are more. Ask for page ${page + 1} to continue.` : '',
      before,
      `To look at a version or go back to it, call show_version with its number${args.applies_to ? ' and the same applies_to' : ''}.`
    )
  })
}

const showVersion = {
  name: 'show_version',
  title: 'Show an earlier version',
  description: 'Shows one version from the history: what it changed at the time, and what would change if it were restored now. With show: content it gives its full text. For a version that was live, it returns the restore code that restore_version needs. Changes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      what: whatArgument,
      assessment: needsAssessment,
      applies_to: appliesTo,
      version: { type: 'integer', minimum: 1, maximum: 1000000, description: 'Version number, as show_history lists it.' },
      discarded_draft: { type: 'string', maxLength: 100, description: 'Instead of a version number: a discarded draft, as show_history lists it.' },
      show: { type: 'string', enum: ['changes', 'content'], description: 'changes (used when left out) or content (the full version).' },
      file: { type: 'string', maxLength: 300, description: 'With show: content, for a skill: a resource file to show instead of the skill text.' },
      page: pageArgument
    },
    required: ['what'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  handler: guarded(async ({ client, user, args }) => {
    if ((args.version === undefined) === (args.discarded_draft === undefined)) throw new Refusal('Give the version number, or the id of a discarded draft. show_history lists them.')
    const store = createStore(client)
    const { assessment, note } = await resolve(store, args)
    const kind = args.what
    const name = contentName(kind, assessment)
    let seen
    try {
      seen = await store.explain(assessment, kind, args.version === undefined ? args.discarded_draft : args.version, { withBefore: true })
    } catch (error) {
      if (error.code === 'not_found') throw new Refusal(`The ${name} ${verb(kind)} no such version. show_history lists the versions.`)
      throw error
    }
    const { version: v, changes, diff, warnings, live } = seen
    if (v.status === 'draft') throw new Refusal('This is a draft that is still open. show_draft shows it.')
    const { live: now } = await store.getState(assessment, kind)
    const head = paragraphs(note, `${v.version ? `Version ${v.version}` : 'A discarded draft'} of the ${name}.`)
    const empty = isEmpty(kind, assessment, v)
    const owner = await ownerOf(store, kind, assessment)

    if (args.show === 'content') {
      const { label, about, pages } = contentPages(kind, v.content, args.file, owner)
      const page = pick(pages, args.page)
      if (page.problem) throw new Refusal(page.problem)
      return paragraphs(head, `${label} ${page.label}`.trim(), about, block('version', page.text), page.more)
    }

    const published = v.status === 'published'
    // what restoring gives: for questions, the ones added later stay as retired ones
    const next = published && kind === 'questions' && v.content && now.content ? bank.forRestore(v.content, now.content).content : v.content
    const notes = [...new Set([
      ...warningLines(warnings.map((w) => (w.code === 'retired-by-restore' ? { ...w, message: w.message.replace('so it is retired. Its answers are kept', 'so it would be retired. Its answers would be kept') } : w))),
      ...(published && kind === 'questions' ? [...warningLines(bank.changeWarnings(assessment, now.content, next)), ...pageNotes(assessment, diff, now.content, next)] : [])
    ])]
    const text = empty ? entry(v, now, user, assessment, kind, owner) : [
      entry(v, now, user, assessment, kind, owner),
      changes && `WHAT IT CHANGED AT THE TIME\n${changesText(kind, kind === 'questions' && v.moved ? withMoves(changes, seen.before, v.content, v.moved) : changes, seen.before, v.content, { owner })}`,
      `${isUnpublished(assessment) ? 'COMPARED WITH WHAT IS SAVED NOW, WHICH ISN\'T LIVE' : `WHAT WOULD CHANGE NOW, ${published ? 'IF THIS VERSION WERE RESTORED' : 'COMPARED WITH WHAT IS LIVE'}`}\n${changesText(kind, diff, now.content, next, { future: true, owner })}`,
      notes.length && `GOOD TO KNOW\n${notes.map((n) => `- ${n}`).join('\n')}`
    ].filter(Boolean).join('\n\n')
    const page = pick(splitText(text), args.page)
    if (page.problem) throw new Refusal(page.problem)
    let step
    if (isUnpublished(assessment)) step = 'This assessment isn\'t live yet, so there is nothing to restore. To use something from this version, change the draft with the editing tools.'
    else if (empty) step = isEmptyLine(kind, assessment, v.version)
    else if (!published) step = 'Only a version that was live can be restored. To use this one, make its changes again with the editing tools.'
    else if (diff.same) step = 'This is the same as what is live now, so there is nothing to restore.'
    else {
      step = paragraphs(
        `To restore it, first show the person what would change now, and get a clear yes. ${await sharedLine(store, kind, assessment)}`.trim(),
        `Restore code, for restore_version (don't show it to the person): ${seenCode('restore', kind, assessment, v.version, live.hash)}`
      )
    }
    return paragraphs(head, page.label, block('version', page.text), page.more, step)
  })
}

const restoreVersion = {
  name: 'restore_version',
  title: 'Restore an earlier version',
  description: 'Makes an earlier version live again, straight away and without a draft. This changes what real people see and what wrap-up guides are made from. Before you call it, use show_version, show the person what would change now, and get a clear yes. It is added to the history as a new version, so it can be undone in the same way. Questions added after that version are retired, not deleted.',
  inputSchema: {
    type: 'object',
    properties: {
      restore_code: { type: 'string', maxLength: 400, description: 'The restore code show_version gave for this version, copied exactly.' },
      note: { type: 'string', maxLength: MAX_NOTE, description: 'A short reason, kept in the history. Only when the person gave one.' }
    },
    required: ['restore_code'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: true },
  handler: guarded(async ({ client, user, args }) => {
    const { kind, assessment, about, hash } = readSeenCode('restore', args.restore_code, 'This isn\'t a complete restore code. Nothing was changed. Call show_version for the version and copy the code exactly.')
    const store = createStore(client)
    const version = Number(about)
    const name = contentName(kind, assessment)
    const options = { editor: normalizeEmail(user.email), note: args.note }
    if (catalog.addedOf(assessment)) {
      const { version: v } = await store.explain(assessment, kind, version)
      if (isEmpty(kind, assessment, v)) throw new Refusal(`Nothing was restored. ${isEmptyLine(kind, assessment, version)}`)
      const incomplete = await ready.refusal(store, kind, assessment, v.content)
      if (incomplete) throw new Refusal(`Nothing was restored. ${incomplete}`)
    }
    let done
    try {
      // The number of what is live is only settled while restoring, so ask for it first with one that can't match.
      done = await store.restore(assessment, kind, version, { ...options, seen: { version: null, hash: '' } })
    } catch (error) {
      if (!isLiveChange(error)) throw error
      const { liveVersion, liveHash, liveEditor, liveUpdatedAt } = error.details
      if (liveHash !== hash) {
        throw new Refusal(`Nothing was restored. The live ${name} ${verb(kind)} changed since you looked (last by ${by(liveEditor, user)}, ${when(liveUpdatedAt)}). Call show_version again to see what restoring would change now, and ask the person once more.`)
      }
      done = await store.restore(assessment, kind, version, { ...options, seen: { version: liveVersion, hash: liveHash } })
    }
    const { draft } = await store.getState(assessment, kind)
    const notes = warningLines(done.warnings.filter((w) => !SEEN_BEFORE.test(w.code)))
    const gone = done.version.none
    const owner = gone && await ownerOf(store, kind, assessment)
    if (kind === 'assessment') await catalog.refresh(client, assessment)
    return paragraphs(
      `Restored. Version ${version} of the ${name} is live again, as version ${done.version.version}.`,
      gone
        ? goneLine(kind, assessment, owner)
        : block('changes', inline(done.version.summary)),
      !gone && await sharedLine(store, kind, assessment),
      notes.length > 0 && `Tell the person:\n${block('notes', notes.map((n) => `- ${n}`).join('\n'))}`,
      draft && `There is still an open draft of the ${name}, by ${by(draft.editor, user)}. It was started from what was live before, so call show_draft before anyone publishes it.`,
      kind === 'questions' ? questionsMessage(assessment, 'published') : kind === 'assessment' ? 'The page shows these texts within about a minute.' : `${gone ? usedInstead(kind, assessment, owner) : 'Wrap-up guides made from now on use it.'} Guides that were already made don't change.`
    )
  })
}

module.exports = [showHistory, showVersion, restoreVersion]
