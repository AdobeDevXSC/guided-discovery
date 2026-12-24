#!/usr/bin/env node
// Loads a question file (for example scripts/aem-sites-questions.json) into one environment's
// question bank (assessment_questions). Add-only: a question whose key is already saved is left
// alone, so edits made in the admin viewer are never overwritten. Every question is checked with
// the same rules as the viewer's editor before anything is written.
//
//   node scripts/seed-questions.js --file <workspace>.json --questions scripts/aem-sites-questions.json --dry-run
//   node scripts/seed-questions.js --file <workspace>.json --questions scripts/aem-sites-questions.json
//
// --file is the workspace JSON of the target environment, downloaded from Developer Console: any of the
// environments in environments.json (each org's Stage or Production). Each org has its own database, so seed each
// one you use (or copy the bank across with copy-settings.js --questions).
//
// --sync also brings saved questions of this assessment that are in the file in line with it, but
// only their `required`, `order` and `sectionOrder` (never titles, options or anything else, and
// nothing is deleted). Use it when the file adds questions in the middle of saved sections or
// changes which questions are required. The file's order wins, so a question added in the viewer
// that is not in the file keeps its own order and may need moving there. Combine with --dry-run
// to list the changes first.
//
// In an environment with the "shared-questions" feature the audiences of an assessment use one set of questions
// (actions/lib/question-sets.js). A file for a set that nothing uses there is refused.
//
// A question may give its own integer `order` (its position in the section). Use it when a file adds
// questions to sections already saved by another file or the viewer, for example
// scripts/facilitator-feedback-questions.json, whose questions start at 100 so they come after the
// facilitator-led questions already saved in Discovery, Identity, Governance and Roles.
const fs = require('fs')
const path = require('path')
const { generateAccessToken } = require('@adobe/aio-sdk').Core.AuthClient
const libDb = require('@adobe/aio-lib-db')
const questions = require('../actions/lib/questions')
const { ensureIndexes } = require('../actions/lib/db')
const { ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')
const { checkSetInUse } = require('./lib/question-set')

const args = process.argv.slice(2)
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const dry = args.includes('--dry-run')
const sync = args.includes('--sync')

const SYNC_FIELDS = ['required', 'order', 'sectionOrder']

/** [{ questionId, set }] for saved questions in the file whose synced fields differ from it. */
function syncChanges (docs, saved) {
  const byKey = new Map(docs.map((d) => [d.questionId, d]))
  return saved.filter((s) => byKey.has(s.questionId)).map((s) => {
    const d = byKey.get(s.questionId)
    const set = Object.fromEntries(SYNC_FIELDS.filter((f) => s[f] !== d[f]).map((f) => [f, d[f]]))
    return { questionId: s.questionId, set }
  }).filter((c) => Object.keys(c.set).length)
}

/** The documents to insert, in page order, or throws listing every invalid question. */
function plan (bank, now) {
  if (!ADMIN_ASSESSMENT_IDS.includes(bank.assessment)) throw new Error(`unknown assessment ${bank.assessment}`)
  const sectionOrder = new Map()
  const order = new Map()
  const problems = []
  const docs = bank.questions.map((q) => {
    const { doc, errors } = questions.validateEdit(q, null, now, 'seed-questions')
    if (Object.keys(errors).length) problems.push(`${q.questionId}: ${JSON.stringify(errors)}`)
    if (!sectionOrder.has(doc.section)) sectionOrder.set(doc.section, sectionOrder.size)
    const n = order.get(doc.section) || 0
    order.set(doc.section, n + 1)
    const extras = {}
    if (q.sourceId) extras.sourceId = q.sourceId
    if (q.condition) extras.condition = q.condition
    // an explicit `order` places questions after ones already saved in the same section
    const at = Number.isInteger(q.order) && q.order >= 0 ? q.order : n
    return { assessment: bank.assessment, ...doc, ...extras, sectionOrder: sectionOrder.get(doc.section), order: at }
  })
  const keys = docs.map((d) => d.questionId)
  const dupes = keys.filter((k, i) => keys.indexOf(k) !== i)
  if (dupes.length) problems.push(`duplicate keys: ${dupes.join(', ')}`)
  if (problems.length) throw new Error(`invalid questions:\n  ${problems.join('\n  ')}`)
  return docs
}

async function main () {
  const file = opt('--file')
  const qfile = opt('--questions')
  if (!file || !qfile) {
    console.error('usage: node scripts/seed-questions.js --file <workspace json> --questions <question json> [--sync] [--dry-run]')
    process.exit(1)
  }
  const bank = JSON.parse(fs.readFileSync(path.resolve(qfile), 'utf8'))
  const docs = plan(bank, new Date().toISOString())

  const project = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')).project
  const ws = project.workspace.details
  const s2s = (ws.credentials.find((c) => c.oauth_server_to_server) || {}).oauth_server_to_server
  const namespace = ws.runtime.namespaces[0].name
  checkSetInUse(bank.assessment, namespace)
  const token = await generateAccessToken({ clientId: s2s.client_id, clientSecret: s2s.client_secrets[0], orgId: project.org.ims_org_id, scopes: s2s.scopes })
  const client = await (await libDb.init({ token: token.access_token, ow: { namespace }, region: 'amer' })).connect()
  try {
    const col = client.collection(questions.COLLECTION)
    const saved = await col.find({ assessment: bank.assessment }).limit(1000).toArray()
    if (saved.length && !sync) {
      // keep new questions after anything already saved
      const offset = Math.max(...saved.map((q) => q.sectionOrder)) + 1
      const known = new Map(saved.map((q) => [q.section, q.sectionOrder]))
      docs.forEach((d) => { if (known.has(d.section)) d.sectionOrder = known.get(d.section); else d.sectionOrder += offset })
    }
    const have = new Set(saved.map((q) => q.questionId))
    const todo = docs.filter((d) => !have.has(d.questionId))
    const changes = sync ? syncChanges(docs, saved) : []
    console.log(`${namespace} · ${bank.assessment}: ${docs.length} in file, ${saved.length} saved, ${todo.length} to add${sync ? `, ${changes.length} to sync` : ''}${dry ? '   (dry run)' : ''}`)
    if (dry) {
      todo.forEach((d) => console.log(`  add  ${d.section} #${d.order} ${d.questionId}`))
      changes.forEach((c) => console.log(`  sync ${c.questionId} ${JSON.stringify(c.set)}`))
      return
    }
    if (todo.length) {
      await ensureIndexes(col, questions.INDEXES)
      for (const d of todo) await col.insertOne(d)
      console.log(`added ${todo.length} questions in ${new Set(todo.map((d) => d.section)).size} sections`)
    }
    for (const c of changes) await col.updateOne({ assessment: bank.assessment, questionId: c.questionId }, { $set: c.set })
    if (changes.length) console.log(`synced ${changes.length} saved questions (${SYNC_FIELDS.join(', ')} only)`)
  } finally {
    await client.close()
  }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1) })

module.exports = { plan, syncChanges, main }
