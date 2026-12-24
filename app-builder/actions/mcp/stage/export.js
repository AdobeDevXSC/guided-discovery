// What Stage's server gives to the Production server of the same org: published content, to be saved there as drafts
// (tools/stage.js). It only reads, and only on Stage; everywhere else this path doesn't exist. The request carries the token
// of the person who asked on Production, and it is checked here in full, as for every tool: Adobe has to accept it, and the
// person has to be on Stage's own access list. So this gives nobody more than Stage's tools already show them.
const access = require('../../lib/access')
const catalog = require('../../lib/assessment-catalog')
const { createStore } = require('../../lib/versions')
const { environmentOf } = require('../../../environments')
const { enabled, editorOf, isUnpublished } = require('../content')
const { FORMAT, PATH, MAX_REPLY_BYTES, KINDS, fixedGroups, addedGroup, hashFor, isObject, isKey } = require('./format')

const NAMES_READ = 20

/** What is published of one item, without its content. Never what is used instead while nothing is saved. */
function describe ({ kind, key }, { live, draft }) {
  const none = live.none
  return {
    kind,
    key,
    none,
    hash: none ? null : hashFor(kind, live.content),
    updatedAt: (!none && live.updatedAt) || '',
    by: none ? '' : editorOf(live.editor),
    draft: draft ? { by: editorOf(draft.editor), at: draft.updatedAt || '' } : null
  }
}

const isPublished = (kind, live) => !live.none && (kind !== 'questions' || live.content.questions.length > 0)
const stateOf = async (store, { kind, key }) => {
  const state = await store.getState(key, kind)
  return isPublished(kind, state.live) ? state : { ...state, live: { ...state.live, none: true, content: null } }
}

/** The names an assessment had while it was live, so that Production knows it again after it was renamed. */
async function namesOf (store, id) {
  const { items } = await store.history(id, 'assessment', { limit: NAMES_READ })
  const versions = await Promise.all(items.filter((v) => v.status === 'published').map((v) => store.getVersion(id, 'assessment', v.versionId)))
  return [...new Set(versions.map((v) => v.content && v.content.name).filter(Boolean))]
}

// The items there are to ask for: those of the assessments in the app, and of the ones people added that are live.
const groups = () => [...fixedGroups(), ...catalog.added().filter((a) => a.published).map(addedGroup)]

async function read (client, item) {
  const store = createStore(client)
  const base = { format: FORMAT, sharing: enabled() }
  const parts = groups().flatMap((g) => g.parts)
  if (!item) {
    const items = await Promise.all(parts.map(async (p) => describe(p, await stateOf(store, p))))
    const added = catalog.added()
    return {
      ...base,
      assessments: added.filter((a) => a.published).map(({ id, name, offline }) => ({ id, name, offline: Boolean(offline) })),
      unpublished: added.filter((a) => isUnpublished(a.id)).map((a) => a.name),
      items
    }
  }
  const part = parts.find((p) => p.kind === item.kind && p.key === item.key)
  if (!part) return null
  const state = await stateOf(store, part)
  return {
    ...base,
    item: { ...describe(part, state), content: state.live.none ? null : state.live.content, ...(part.kind === 'assessment' && { names: await namesOf(store, part.key) }) }
  }
}

/** The reply to a request for the export, or null when this isn't one or this isn't a Stage. */
async function serve (params, namespace, method, { adobeUser, parseBody, json }) {
  const here = environmentOf(namespace)
  if (params.__ow_path !== PATH || method !== 'post' || !here || here.target !== 'stage') return null

  let user
  try {
    user = await adobeUser(params.__ow_headers || {})
  } catch (error) {
    console.error('Adobe sign-in check failed:', error.message)
    return json(502, { error: 'sign_in_unavailable' })
  }
  if (!user) return json(401, { error: 'invalid_token' })

  const request = parseBody(params.__ow_body)
  if (!isObject(request)) return json(400, { error: 'invalid_request' })
  let reply
  try {
    await catalog.withAssessments(params, async (client) => {
      const { allowed, reason } = await access.check(client, user)
      if (allowed !== true) { reply = json(400, { error: 'no_access', reason: reason || '' }); return }
      if (request.format !== FORMAT) { reply = json(400, { error: 'format', format: FORMAT }); return }
      const { item } = request
      if (item !== undefined && !(isObject(item) && KINDS.includes(item.kind) && isKey(item.key))) { reply = json(400, { error: 'invalid_request' }); return }
      // without the added ones the reply would say that they don't exist
      if (catalog.unreadable()) { reply = json(502, { error: 'unavailable' }); return }
      const body = await read(client, item)
      if (!body) reply = json(400, { error: 'not_published' })
      else reply = Buffer.byteLength(JSON.stringify(body)) > MAX_REPLY_BYTES ? json(400, { error: 'too_large' }) : json(200, body)
    }, { all: true })
  } catch (error) {
    // only the kind of error: its message can quote content
    console.error('mcp export failed:', error.name || 'Error', error.httpStatusCode || error.code || '')
    return json(502, { error: 'unavailable' })
  }
  return reply
}

module.exports = { serve, stateOf, namesOf }
