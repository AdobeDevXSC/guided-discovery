// What making an assessment needs, whether a person starts it (tools/assessments.js) or it is copied from Stage
// (tools/stage.js): a key that was never used, a name that nothing else has, and its first draft.
const { createStore, ContentError, COLLECTION } = require('../lib/versions')
const { normalizeEmail } = require('../lib/access')
const catalog = require('../lib/assessment-catalog')
const ready = require('../lib/assessment-ready')
const { readOne } = require('../lib/versions-util')
const { Refusal } = require('./drafts')

const FIELDS = { name: 'Name', title: 'Title on the page', intro: 'Introduction', guideOutput: 'Guide output' }
const problemsOf = (errors) => Object.entries(errors).map(([field, message]) => `${FIELDS[field]}: ${message === 'required' ? 'this can\'t be empty' : message}.`)

/** What to know when an assessment gets another guide output. */
const outputNote = (output) => (output === 'plain' ? 'With plain output Claude lays out every guide itself, so no template is used and guides can look different each time.' : 'With this output a template is needed: update_template saves one.')

function checkName (name, except) {
  const other = catalog.sameName(name, except)
  return other ? [`Name: there is already an assessment with this name or one that is almost the same: ${other.name}, key ${other.id}. Choose another name.`] : []
}

/** Whether nothing was ever stored under this key, also not an assessment that was thrown away before it was live. */
async function neverUsed (client, id) {
  const store = createStore(client, { asStored: true })
  const states = await Promise.all(ready.ORDER.map((kind) => store.getState(ready.keyFor(kind, id), kind)))
  if (states.some(({ draft, live }) => draft || (live.content && (!live.content.questions || live.content.questions.length)))) return false
  // one by one and not as a list, which can miss what was thrown away a moment ago
  const past = await Promise.all([...ready.ORDER.map((kind) => [ready.keyFor(kind, id), kind]), [id, 'availability']]
    .map(([assessment, kind]) => readOne(client.collection(COLLECTION), { assessment, kind, record: 'history' })))
  return past.every((record) => !record)
}

// A key is never used again, also not that of an assessment that was thrown away before it was live.
async function freeId (client, name) {
  const wanted = catalog.idFor(name)
  for (let n = 1; n <= 50; n += 1) {
    const end = n === 1 ? '' : `-${n}`
    const id = wanted.slice(0, catalog.MAX_ID - end.length).replace(/-+$/, '') + end
    if (catalog.isId(id) && !catalog.find(id) && await neverUsed(client, id)) return id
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

/** Saves a new assessment's name and texts as its first draft, and returns the draft. */
async function startAssessment (client, user, id, content) {
  const store = createStore(client)
  const editor = normalizeEmail(user.email)
  let draft
  try {
    ;({ draft } = await store.startDraft(id, 'assessment', { editor, content }))
  } catch (error) {
    if (error instanceof ContentError && error.code === 'conflict') throw new Refusal('Someone just created an assessment with this name. Nothing was saved. Call list_assessments to see it.')
    throw error
  }
  await catalog.refresh(client, id)
  const other = await nameTakenBy(client, store, id, content.name)
  if (other) {
    await store.discardDraft(id, 'assessment', { versionId: draft.versionId, revision: draft.revision, editor })
    await catalog.refresh(client, id)
    throw new Refusal(`Someone else created an assessment with almost the same name at the same moment: ${other.name}, key ${other.id}. Yours was taken away again, so there is only that one. Ask the person if they want to work on that one together, or choose another name.`)
  }
  return draft
}

module.exports = { FIELDS, outputNote, problemsOf, checkName, neverUsed, freeId, startAssessment }
