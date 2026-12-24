// What an added assessment (assessment-catalog.js) needs before it can be live, and what has to stay while it is. It goes
// live as a whole: its questions, skill and template first and the assessment itself last, because the public knows it
// only from then on. So there is never a public assessment with a part missing.
const catalog = require('./assessment-catalog')

/** The order in which the parts go live. */
const ORDER = ['questions', 'skill', 'template', 'assessment']

const inUse = (content) => ((content && content.questions) || []).filter((q) => q.retired !== true).length
/** Whether content has what this kind needs to be live. */
const isThere = (kind, content) => (kind === 'questions' ? inUse(content) > 0 : kind === 'assessment' ? Boolean(content) : Boolean(content && content.text))
const keyFor = (kind, id) => (kind === 'assessment' ? id : `${id}-facilitator-led`)

/**
 * Each part as it is with the drafts in it: { questions: { state, content, ready, needed }, … }. A template isn't needed
 * when the guide output is plain.
 */
async function partsOf (store, id) {
  const states = await Promise.all(ORDER.map((kind) => store.getState(keyFor(kind, id), kind)))
  const parts = Object.fromEntries(ORDER.map((kind, i) => {
    const content = states[i].draft ? states[i].draft.content : states[i].live.content
    return [kind, { state: states[i], content, ready: isThere(kind, content), needed: true }]
  }))
  parts.template.needed = !(parts.assessment.content && parts.assessment.content.guideOutput === 'plain')
  return parts
}

const missingFrom = (parts) => ORDER.filter((kind) => parts[kind].needed && !parts[kind].ready)

const NEEDED = {
  questions: 'needs at least one question that is in use. To stop people from using it, take it offline',
  skill: 'needs a skill: without one no guide can be written',
  template: 'needs its template, because its guide output is set to use one. To do without, first set the guide output to plain and publish that'
}

/**
 * Why this content can't go live on its own, as a sentence, or '' when it can. For publishing or restoring one part.
 * Anything that isn't of an added assessment is always fine.
 */
async function refusal (store, kind, key, content) {
  const entry = catalog.addedOf(key)
  if (!entry || !(ORDER.includes(kind))) return ''
  if (!entry.published) return `The ${entry.called} isn't live yet, so its parts can't go live one by one. The whole assessment goes live at once.`
  if (kind !== 'assessment') {
    if (isThere(kind, content)) return ''
    if (kind === 'template') {
      const { live } = await store.getState(entry.id, 'assessment')
      if (live.content && live.content.guideOutput === 'plain') return ''
    }
    return `The ${entry.called} ${NEEDED[kind]}.`
  }
  if (!content) return '' // the engine refuses this itself
  const other = catalog.sameName(content.name, entry.id)
  if (other) return `The name "${content.name}" is too much like another assessment, ${other.name}. Choose another name.`
  if (content.guideOutput === 'plain') return ''
  const { live } = await store.getState(entry.questions, 'template')
  return isThere('template', live.content) ? '' : `The guide output is set to use a template, but the ${entry.called} has no live template. Publish a template first, or choose plain.`
}

module.exports = { ORDER, keyFor, isThere, inUse, partsOf, missingFrom, refusal }
