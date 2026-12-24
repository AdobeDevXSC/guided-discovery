// The tools for looking at a draft, making it live and throwing it away; see ../drafts.js.
const { createStore, ContentError, MAX_NOTE, hashOf } = require('../../lib/versions')
const { normalizeEmail } = require('../../lib/access')
const { SHARED_SETTING_ASSESSMENTS } = require('../../lib/settings')
const catalog = require('../../lib/assessment-catalog')
const ready = require('../../lib/assessment-ready')
const { ADMIN_ASSESSMENT_IDS, argumentsFor, assessmentArgument, isUnpublished, keysOf, ownerOf, pageArgument, questionSetOf } = require('../content')
const {
  PREVIEW_OFFER, WHOLE, Refusal, SEEN_BEFORE, WHATS, OWN, SHARED, by, codeLine, contentName, draftSummary, guarded, isLiveChange, isMany, readDraftCode, readSeenCode, seenCode, sharedLine, staleDraft, verb, when
} = require('../drafts')
const { DIFFERS } = require('../carried')
const { changesText, pageNotes, warningLines, withMoves } = require('../describe')
const { errorResult } = require('../messages')
const { contentPages } = require('../content-pages')
const { questionsMessage } = require('../rebuild')
const { block, inline, paragraphs, pick, plural, splitText } = require('../text')

const theDraft = { type: 'string', maxLength: 400, description: 'The draft code from the last reply about this draft, copied exactly.' }
const noteArgument = { type: 'string', maxLength: MAX_NOTE, description: 'A short reason for the change, kept in the history. Only when the person gave one.' }
const same = (a, b) => Boolean(a) && a.versionId === b.versionId && a.revision === b.revision

/* ---- conflicts ---- */

/**
 * What changed since a draft was started: 'live' (the live content), 'shared' (this assessment has none of its own, and
 * the shared one that the draft was made from changed), or null.
 */
const conflictOf = ({ draft }) => (draft.conflict ? 'live' : draft.sharedChanged ? 'shared' : null)

const sharedHash = ({ live }) => (live.none && live.fallback && live.fallback.from === 'shared' ? hashOf(live.fallback.content) : null)
// Identifies what is in use now, so a code is only good for what the person was shown.
const seenHash = (state) => sharedHash(state) || state.live.hash

/** Whether a replace code is for this draft and for exactly what is in use now. */
const covers = (code, { kind, assessment, versionId }, state) => Boolean(code) && code.kind === kind && code.assessment === assessment && code.about === versionId && code.hash === seenHash(state)

// `complete`: publishing the draft would undo none of the newer changes.
async function conflictText (store, kind, assessment, conflict, { live }, user, complete) {
  const from = conflict === 'shared' ? (await store.getState('', kind)).live : live
  const last = `last by ${by(from.editor, user)}${from.updatedAt ? `, ${when(from.updatedAt)}` : ''}`
  const [what, anyway, again] = conflict === 'shared'
    ? [
        `Careful: the shared ${kind} changed since this draft was made from it (${last}). The draft still has the older text.`,
        `This assessment then gets its own ${kind} with the older text, without the newer changes to the shared one.`,
        `make its changes again on top of the shared ${kind} as it is now`
      ]
    : [
        `Careful: the live ${contentName(kind, assessment)} ${verb(kind)} changed since this draft was started (${last}).`,
        kind === 'questions' ? 'Questions and options that were added live in the meantime are kept. For everything else, the draft replaces what is live, including the newer changes.' : 'It replaces what is live, so the newer live changes are lost.',
        'make its changes again on top of what is live now'
      ]
  if (complete) {
    return [
      what,
      'None of those newer changes gets lost: the draft has them already, or publishing keeps them. Each one is listed below under CHANGED LIVE SINCE THIS DRAFT WAS STARTED.',
      'Show the person both lists. When they agree that nothing is missing, call confirm_merged_draft. Then the draft can be published as usual.'
    ].join('\n')
  }
  return [
    what,
    'Explain this to the person and ask what they want:',
    `- Publish this draft anyway. ${anyway}`,
    '- Add the newer changes to this draft first. Make them in the draft with the editing tools, call show_draft again, and when the person agrees that nothing is missing, call confirm_merged_draft. Then it can be published as usual.',
    `- Discard this draft and ${again}.`
  ].join('\n')
}

/* ---- show ---- */

// What the draft of an assessment that isn't live yet is compared with, or '' for anything else.
function newPart (kind, assessment, { live }) {
  if (!isUnpublished(assessment)) return ''
  const empty = live.none || (kind === 'questions' && !live.content.questions.length)
  return empty ? 'Nothing was saved here before, and nothing is live. This is what is in the draft:' : `Compared with the ${kind} that a publish which stopped halfway already saved. That isn't live either:`
}

// Everything the arguments can mean, as [{ kind, assessment }] with '' for what is shared.
function targetsOf ({ assessment, what, applies_to: appliesTo }) {
  const kinds = what ? [what] : [...WHATS, 'assessment']
  // an added assessment has one skill and one template, under the key of its questions
  const one = assessment && catalog.addedOf(assessment)
  const added = one ? [one] : assessment ? [] : catalog.added()
  const ids = [...(one ? [] : assessment ? keysOf(assessment) : ADMIN_ASSESSMENT_IDS), ...added.map((a) => a.questions)]
  return kinds.flatMap((kind) => {
    if (kind === 'prompt') return [{ kind, assessment: '' }]
    if (kind === 'assessment') return added.map((a) => ({ kind, assessment: a.id }))
    if (kind === 'questions') return [...new Set(ids.map((id) => questionSetOf(id)))].map((id) => ({ kind, assessment: id }))
    const shared = appliesTo === SHARED || (appliesTo !== OWN && ids.some((id) => SHARED_SETTING_ASSESSMENTS.includes(id)))
    return [...(appliesTo === SHARED ? [] : ids.map((id) => ({ kind, assessment: id }))), ...(shared ? [{ kind, assessment: '' }] : [])]
  })
}

// How to ask show_draft for one of them.
function pointer ({ kind, assessment }) {
  if (kind === 'prompt') return 'what: prompt'
  if (kind === 'questions') return `what: questions, ${argumentsFor(kind, assessment)}`
  if (catalog.addedOf(assessment)) return `what: ${kind}, ${argumentsFor(kind, assessment)}`
  return assessment ? `what: ${kind}, ${argumentsFor(kind, assessment)}, applies_to: ${OWN}` : `what: ${kind}, applies_to: ${SHARED}`
}

async function findDrafts (store, args) {
  const targets = targetsOf(args)
  const states = await Promise.all(targets.map((t) => store.getState(t.assessment, t.kind)))
  return targets.map((t, i) => ({ ...t, draft: states[i].draft, state: states[i] })).filter((t) => t.draft)
}

// The changes and the content of the same revision: they are read separately, and someone may be saving.
async function readDraft (store, { kind, assessment }) {
  for (let i = 0; i < 3; i += 1) {
    const state = await store.getState(assessment, kind)
    if (!state.draft) return null
    const d = await store.diffDraft(assessment, kind)
    if (same(state.draft, d.draft) && state.live.hash === d.live.hash) return { ...d, state }
  }
  throw new Refusal('This draft is being changed right now. Try again in a minute.')
}

const showDraft = {
  name: 'show_draft',
  title: 'Show a draft',
  description: 'Shows a draft that isn\'t live yet: what it changes compared with the live content, who last changed it and when, and whether the live content changed in the meantime. Returns the draft code that the editing tools, publish_draft and discard_draft need. Without arguments it finds every open draft. With show: content it gives the full text of the draft, to read or to copy from for a small change. Changes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      draft: { ...theDraft, description: 'A draft code, to show that draft. Otherwise use the arguments below, or none to find every open draft.' },
      assessment: assessmentArgument,
      what: { type: 'string', enum: WHATS, description: 'Kind of content.' },
      applies_to: { type: 'string', enum: [OWN, SHARED], description: 'For a skill or template: the assessment\'s own or the shared one. Left out: both.' },
      show: { type: 'string', enum: ['changes', 'content'], description: 'changes (what differs from the live content; used when left out) or content (the full draft).' },
      file: { type: 'string', maxLength: 300, description: 'With show: content, for a skill: a resource file to show instead of the skill text.' },
      page: pageArgument
    },
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  handler: guarded(async ({ client, user, args }) => {
    const store = createStore(client)
    let target
    if (args.draft !== undefined) target = readDraftCode(args.draft)
    else {
      const found = await findDrafts(store, args)
      if (!found.length) return `There is no open draft${args.assessment || args.what ? ' of this' : ''}. ${args.assessment || args.what ? 'What is live is the newest version.' : 'Everything that was changed is live or was discarded.'}`
      if (found.length > 1) {
        return paragraphs(
          `There are ${plural(found.length, 'open draft')}:`,
          block('drafts', found.map((t) => `- ${contentName(t.kind, t.assessment)}: last changed by ${by(t.draft.editor, user)}, ${when(t.draft.updatedAt)}. ${draftSummary(t.kind, t.state)}.\n  (to show it: ${pointer(t)})`).join('\n')),
          'Call show_draft again for one of them to see its changes.'
        )
      }
      [target] = found
    }
    const { kind, assessment } = target
    const read = await readDraft(store, target)
    if (!read) throw staleDraft(kind, assessment, null, user)
    const { draft, live, warnings, base, liveChanges, state } = read
    const conflict = conflictOf(state)
    const name = contentName(kind, assessment)
    const newer = args.draft !== undefined && !same(draft, target)
    const head = paragraphs(
      newer && 'This draft changed since the draft code was given out. This is how it is now.',
      `Draft of the ${name}. Last changed by ${by(draft.editor, user)}, ${when(draft.updatedAt)}. It is not live.`,
      await sharedLine(store, kind, assessment)
    )

    const owner = await ownerOf(store, kind, assessment)
    if (args.show === 'content') {
      const { label, about, pages } = contentPages(kind, state.draft.content, args.file, owner)
      const page = pick(pages, args.page)
      if (page.problem) throw new Refusal(page.problem)
      return paragraphs(head, `${label} ${page.label}`.trim(), about, block('draft', page.text), page.more, codeLine(kind, assessment, draft))
    }

    const before = state.live.none && state.live.fallback ? state.live.fallback.content : state.live.content
    const diff = kind === 'questions' ? withMoves(read.diff, before, state.draft.content, draft.moved) : read.diff
    const notes = [...new Set([...warningLines(warnings), ...(kind === 'questions' ? pageNotes(assessment, diff, before, state.draft.content) : [])])]
    const since = conflict === 'live' && liveChanges ? changesText(kind, liveChanges, undefined, state.live.content, { inDraft: state.draft.content || {}, base, owner }) : ''
    // the order of files has no state of its own, so it never counts as already in the draft
    const complete = /^(The draft already has|Publishing the draft keeps) /.test(since) && !since.includes(DIFFERS) && !(liveChanges.files && liveChanges.files.reordered)
    const text = [
      changesText(kind, diff, before, state.draft.content, { keepsLater: conflict === 'live', owner }),
      notes.length && `GOOD TO KNOW\n${notes.map((n) => `- ${n}`).join('\n')}`,
      since && `CHANGED LIVE SINCE THIS DRAFT WAS STARTED\n${since}`
    ].filter(Boolean).join('\n\n')
    const page = pick(splitText(text), args.page)
    if (page.problem) throw new Refusal(page.problem)
    const against = { shared: `Compared with the shared ${kind}, which this assessment uses now:`, 'built-in': 'Compared with the built-in prompt, which is used now:' }[read.comparedWith] || newPart(kind, assessment, state) || `Compared with the live ${kind === 'assessment' ? 'name and texts' : kind}${live.version ? ` (version ${live.version})` : ''}:`
    return paragraphs(
      head,
      conflict && await conflictText(store, kind, assessment, conflict, state, user, complete),
      conflict === 'shared' && `Newer text of the shared ${kind} that this draft doesn't have is shown below as taken out.`,
      `${against} ${page.label}`.trim(),
      block('changes', page.text),
      page.more,
      kind === 'questions' && PREVIEW_OFFER,
      conflict
        ? `Code for replace_live_code of publish_draft (to publish anyway) or of confirm_merged_draft (when the newer changes are in the draft). Use it only when the person chooses that, and don't show it to them: ${seenCode('replace', kind, assessment, draft.versionId, seenHash(state))}`
        : isUnpublished(assessment) ? WHOLE : 'Show the person these changes in plain words and ask if they should go live. Publish with publish_draft only after a clear yes.',
      codeLine(kind, assessment, draft)
    )
  })
}

/* ---- publish and discard ---- */

// The draft a code names, if it is still at that revision.
async function openDraft (store, code, user) {
  const seen = readDraftCode(code)
  const state = await store.getState(seen.assessment, seen.kind)
  const { live, draft } = state
  if (!same(draft, seen)) throw staleDraft(seen.kind, seen.assessment, draft, user)
  // an own copy is described by what differs from the shared one it was made from, as the person saw it
  return { ...seen, state, summary: live.none && live.fallback ? draftSummary(seen.kind, state) : '' }
}

const ABOUT_LIVE = 'The page shows the new texts within about a minute. A copy of the page that is hosted somewhere else keeps the old ones until it is downloaded and uploaded again.'

const publishDraft = {
  name: 'publish_draft',
  title: 'Publish a draft',
  description: 'Makes a draft live. This changes what real people see and what wrap-up guides are made from. Before you call it, show the person all the changes in the draft (from the reply of the edit when it was the only one, otherwise from show_draft) and get a clear yes to publishing them. A request to make a change is not a yes to publishing it. A yes to the question about rebuilding the HTML assessment is, once the person has seen all the changes. The version before it stays in the history and can be restored.',
  inputSchema: {
    type: 'object',
    properties: {
      draft: theDraft,
      replace_live_code: { type: 'string', maxLength: 400, description: 'Only when the live or shared content changed since the draft was started, and the person decided to publish anyway: the code show_draft gave.' },
      note: noteArgument
    },
    required: ['draft'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: true },
  handler: guarded(async ({ client, user, args }) => {
    const store = createStore(client)
    const opened = await openDraft(store, args.draft, user)
    const { kind, assessment, versionId, revision, summary, state } = opened
    if (isUnpublished(assessment)) throw new Refusal(`Nothing was published. ${await ready.refusal(store, kind, assessment)} Call show_assessment_status to see what is still missing, then use publish_assessment.`)
    const incomplete = await ready.refusal(store, kind, assessment, state.draft.content)
    if (incomplete) throw new Refusal(`Nothing was published. ${incomplete}`)
    const over = args.replace_live_code === undefined
      ? null
      : readSeenCode('replace', args.replace_live_code, 'This isn\'t a complete replace_live_code. Nothing was published. Copy it exactly from the last reply of show_draft.')
    const refusal = async (now) => new Refusal(paragraphs(
      `Nothing was published.${over ? ' The live content changed again after you looked at it.' : ''}`,
      await conflictText(store, kind, assessment, conflictOf(now) || 'live', now, user),
      'Call show_draft first. It shows what changed, and gives the code that is needed to publish anyway.'
    ))
    const conflict = conflictOf(state)
    if (conflict && !covers(over, opened, state)) throw await refusal(state)
    let done
    try {
      done = await store.publish(assessment, kind, {
        versionId,
        revision,
        editor: normalizeEmail(user.email),
        note: args.note,
        seenShared: conflict ? sharedHash(state) : state.draft.baseSharedHash,
        ...(conflict ? { overwrite: { version: null, hash: state.live.hash } } : {})
      })
    } catch (error) {
      if (!isLiveChange(error)) throw error
      // it changed between the check above and now
      const now = await store.getState(assessment, kind)
      if (!same(now.draft, opened)) throw staleDraft(kind, assessment, now.draft, user)
      throw await refusal(now)
    }
    const notes = warningLines(done.warnings.filter((w) => !SEEN_BEFORE.test(w.code)))
    if (kind === 'assessment') await catalog.refresh(client, assessment)
    return paragraphs(
      `Published. The ${contentName(kind, assessment)} ${isMany(kind) ? 'are' : 'is'} live now, as version ${done.version.version}.`,
      block('changes', summary || inline(done.version.summary)),
      await sharedLine(store, kind, assessment),
      notes.length > 0 && `Tell the person:\n${block('notes', notes.map((n) => `- ${n}`).join('\n'))}`,
      kind === 'questions' ? questionsMessage(assessment, 'published') : kind === 'assessment' ? ABOUT_LIVE : 'Wrap-up guides made from now on use it. Guides that were already made don\'t change.',
      'If this was a mistake, an earlier version can be restored: show_history lists them.'
    )
  })
}

const confirmMergedDraft = {
  name: 'confirm_merged_draft',
  title: 'Confirm that a draft has the newer changes',
  description: 'For a draft that show_draft warned about, because the live or shared content changed after the draft was started. Call it when the newer changes have been added to the draft with the editing tools and the person agreed that nothing is missing. The draft then counts as made from what is live now, so it can be published as usual. Changes nothing live.',
  inputSchema: {
    type: 'object',
    properties: {
      draft: theDraft,
      replace_live_code: { type: 'string', maxLength: 400, description: 'The code the last show_draft of this draft gave. It says which newer content the person has seen.' }
    },
    required: ['draft', 'replace_live_code'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: false },
  handler: guarded(async ({ client, user, args }) => {
    const store = createStore(client)
    const opened = await openDraft(store, args.draft, user)
    const { kind, assessment, versionId, revision, state } = opened
    if (!conflictOf(state)) return errorResult('This isn\'t needed: nothing else changed since this draft was started. Nothing was changed. The draft can be published as usual.')
    const code = readSeenCode('replace', args.replace_live_code, 'This isn\'t a complete replace_live_code. Nothing was changed. Copy it exactly from the last reply of show_draft.')
    const again = `Nothing was confirmed: the ${conflictOf(state) === 'shared' ? `shared ${kind}` : 'live content'} changed again after you looked at it, or the code is for another draft. Call show_draft to see the newest changes, and add what is missing to the draft.`
    if (!covers(code, opened, state)) throw new Refusal(again)
    let saved
    try {
      const shared = sharedHash(state)
      saved = await store.saveDraft(assessment, kind, state.draft.content, {
        versionId, revision, editor: normalizeEmail(user.email), rebase: { version: null, hash: state.live.hash, ...(shared ? { sharedHash: shared } : {}) }
      })
    } catch (error) {
      if (isLiveChange(error)) throw new Refusal(again)
      if (error instanceof ContentError && ['conflict', 'not_found'].includes(error.code)) throw staleDraft(kind, assessment, (await store.getState(assessment, kind)).draft, user)
      throw error
    }
    const kept = warningLines(saved.warnings.filter((w) => w.code === 'new-key' || w.code === 'kept-from-live'))
    return paragraphs(
      `Confirmed. The draft of the ${contentName(kind, assessment)} now counts as made from what is ${conflictOf(state) === 'shared' ? 'shared' : 'live'} now. Nothing is live yet.`,
      kept.length > 0 && `Tell the person:\n${block('notes', kept.map((n) => `- ${n}`).join('\n'))}`,
      'Call show_draft once more and show the person everything that publishing changes. Newer changes that the draft still doesn\'t have would be undone, and are listed there. Publish with publish_draft only after a clear yes.',
      codeLine(kind, assessment, saved.draft)
    )
  })
}

const discardDraft = {
  name: 'discard_draft',
  title: 'Discard a draft',
  description: 'Throws a draft away without publishing it. The live content doesn\'t change. First show the person what is in the draft with show_draft and get a clear yes. If a colleague changed it last, say so. A copy stays in the history to read, but it can\'t be brought back as a draft.',
  inputSchema: { type: 'object', properties: { draft: theDraft }, required: ['draft'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true },
  handler: guarded(async ({ client, user, args }) => {
    const store = createStore(client)
    const { kind, assessment, versionId, revision } = await openDraft(store, args.draft, user)
    if (kind === 'assessment' && isUnpublished(assessment)) {
      const { called } = catalog.addedOf(assessment)
      const others = []
      for (const part of ready.ORDER.filter((k) => k !== kind)) {
        if ((await store.getState(ready.keyFor(part, assessment), part)).draft) others.push(part)
      }
      if (others.length) throw new Refusal(`This draft is the ${called} itself, which was never live. Discarding it throws the whole assessment away. It still has drafts with content: ${others.join(', ')}. Nothing was discarded. If the person really wants to throw it all away, discard those drafts first, one by one. Otherwise just leave it: nobody else can see it.`)
      let removed
      try {
        ;({ removed } = await store.withdrawUnpublished(assessment, { versionId, revision, editor: normalizeEmail(user.email) }))
      } catch (error) {
        if (error instanceof ContentError && error.code !== 'busy') {
          if ((error.details || {}).reason === 'was_live') throw new Refusal(`The ${called} is live now: someone published it in the meantime. It wasn't thrown away. show_assessment_status shows how it is.`)
          throw error
        }
        console.error('mcp throwing an assessment away failed:', error.name, error.httpStatusCode || error.code || '')
        throw new Refusal(`Throwing the ${called} away isn't finished. Nobody could start it, so no answers are lost, but some of what was saved for it may still be there. Try again in a minute: call discard_draft again with the same draft code, and it goes on where it stopped.`)
      }
      await catalog.refresh(client, assessment)
      return paragraphs(
        `The ${called} is thrown away. Nobody could ever start it, so no answers are lost.`,
        removed.length > 0 && `Publishing it had stopped halfway and had already saved its ${removed.join(', ')}. ${removed.length > 1 || isMany(removed[0]) ? 'Those are' : 'That is'} removed too.`,
        'It can\'t be shown or brought back.'
      )
    }
    await store.discardDraft(assessment, kind, { versionId, revision, editor: normalizeEmail(user.email) })
    return `The draft of the ${contentName(kind, assessment)} is discarded. What is live hasn't changed. A copy of the draft stays in the history: show_history lists it, and show_version shows it.`
  })
}

module.exports = [showDraft, publishDraft, confirmMergedDraft, discardDraft]
