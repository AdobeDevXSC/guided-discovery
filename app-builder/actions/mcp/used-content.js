// Which content a wrap-up guide of an assessment would use if its drafts were live: its own before the shared one (only
// some assessments have a shared one), and a draft before the live content it replaces.
const catalog = require('../lib/assessment-catalog')
const { SHARED_SETTING_ASSESSMENTS } = require('../lib/settings')

const filled = (kind, content) => Boolean(content) && (kind === 'questions' ? (content.questions || []).some((q) => q.retired !== true) : Boolean(content.text))

/**
 * The questions, skill, prompt or template to use, or null when there is none:
 * { content, shared, builtIn?, draft: { versionId, revision, editor, updatedAt, changedSince } | null }.
 * changedSince: what changed after the draft was started, 'live' or the 'shared' content it was made from, or null.
 * `which` 'draft' or 'live' looks at only those.
 */
async function usedContent (store, assessment, kind, which) {
  // an added assessment that is set to plain guides has no use for a template
  if (kind === 'template' && catalog.partsOf(assessment)) {
    const { live, draft } = await store.getState(catalog.partsOf(assessment).id, 'assessment')
    const about = which === 'live' || !draft ? live.content : draft.content
    if (about && about.guideOutput === 'plain') return null
  }
  const shared = kind === 'prompt'
  const from = (state, isShared) => {
    if (which !== 'live' && state.draft && filled(kind, state.draft.content)) {
      const { content, versionId, revision, editor, updatedAt, conflict, sharedChanged } = state.draft
      return { content, shared: isShared, draft: { versionId, revision, editor, updatedAt, changedSince: conflict ? 'live' : sharedChanged ? 'shared' : null } }
    }
    if (filled(kind, state.live.content)) return which === 'draft' ? 'live' : { content: state.live.content, shared: isShared, draft: null }
    return null
  }
  let found = from(await store.getState(shared ? '' : assessment, kind), shared)
  if (!found && !shared && kind !== 'questions' && SHARED_SETTING_ASSESSMENTS.includes(assessment)) {
    found = from(await store.getState('', kind), true)
  }
  if (found === 'live') return null // asked for a draft, but the content in use has none
  if (!found && shared && which !== 'draft') {
    const { live } = await store.getState('', kind)
    if (live.fallback) return { content: live.fallback.content, shared, builtIn: true, draft: null }
  }
  return found
}

module.exports = { usedContent }
