#!/usr/bin/env node
// Loads a question file (for example scripts/aem-sites-questions.json) into one environment's
// question bank (assessment_questions). Add-only: a question whose key is already saved is left
// alone, so edits made in the admin viewer are never overwritten. Every question is checked with
// the same rules as the viewer's editor before anything is written.
//
//   node scripts/seed-questions.js --file 157OchreTakin-20409-Stage.json --questions scripts/aem-sites-questions.json --dry-run
//   node scripts/seed-questions.js --file 157OchreTakin-20409-Stage.json --questions scripts/aem-sites-questions.json
//
// --file is the workspace JSON of the target environment (Stage or Production).
const fs = require('fs')
const path = require('path')
const { generateAccessToken } = require('@adobe/aio-sdk').Core.AuthClient
const libDb = require('@adobe/aio-lib-db')
const questions = require('../actions/lib/questions')
const { ensureIndexes } = require('../actions/lib/db')
const { ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')

const args = process.argv.slice(2)
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const dry = args.includes('--dry-run')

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
    return { assessment: bank.assessment, ...doc, ...extras, sectionOrder: sectionOrder.get(doc.section), order: n }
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
    console.error('usage: node scripts/seed-questions.js --file <workspace json> --questions <question json> [--dry-run]')
    process.exit(1)
  }
  const bank = JSON.parse(fs.readFileSync(path.resolve(qfile), 'utf8'))
  const docs = plan(bank, new Date().toISOString())

  const project = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')).project
  const ws = project.workspace.details
  const s2s = (ws.credentials.find((c) => c.oauth_server_to_server) || {}).oauth_server_to_server
  const namespace = ws.runtime.namespaces[0].name
  const token = await generateAccessToken({ clientId: s2s.client_id, clientSecret: s2s.client_secrets[0], orgId: project.org.ims_org_id, scopes: s2s.scopes })
  const client = await (await libDb.init({ token: token.access_token, ow: { namespace }, region: 'amer' })).connect()
  try {
    const col = client.collection(questions.COLLECTION)
    const saved = await col.find({ assessment: bank.assessment }).limit(1000).toArray()
    if (saved.length && !dry) {
      // keep new questions after anything already saved
      const offset = Math.max(...saved.map((q) => q.sectionOrder)) + 1
      const known = new Map(saved.map((q) => [q.section, q.sectionOrder]))
      docs.forEach((d) => { if (known.has(d.section)) d.sectionOrder = known.get(d.section); else d.sectionOrder += offset })
    }
    const have = new Set(saved.map((q) => q.questionId))
    const todo = docs.filter((d) => !have.has(d.questionId))
    console.log(`${namespace} · ${bank.assessment}: ${docs.length} in file, ${saved.length} saved, ${todo.length} to add${dry ? '   (dry run)' : ''}`)
    if (dry || !todo.length) return
    await ensureIndexes(col, questions.INDEXES)
    for (const d of todo) await col.insertOne(d)
    console.log(`added ${todo.length} questions in ${new Set(todo.map((d) => d.section)).size} sections`)
  } finally {
    await client.close()
  }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1) })

module.exports = { plan }
