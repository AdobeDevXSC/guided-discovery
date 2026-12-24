#!/usr/bin/env node
// Adds options to a question already saved in one environment's question bank (assessment_questions).
// Add-only: an option whose id is already saved is left alone, and nothing is renamed or removed.
// seed-questions.js skips saved questions, so use this when new options join an existing question,
// for example the business-type and industry role cards of the facilitator page's Roles section:
//
//   node scripts/add-question-options.js --file <workspace>.json --options scripts/owner-role-options.json --dry-run
//   node scripts/add-question-options.js --file <workspace>.json --options scripts/owner-role-options.json
//
// The options file is { assessment, questionId, options: [{ id, label, ... }] }. Run it for each environment.
const fs = require('fs')
const path = require('path')
const { fromWorkspaceFile, dbOf } = require('./lib/workspace-db')
const { checkSetInUse } = require('./lib/question-set')

const args = process.argv.slice(2)
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const dry = args.includes('--dry-run')

/** The options of `wanted` whose id is not saved yet, or throws on an option without an id or label. */
function missingOptions (saved, wanted) {
  const have = new Set((saved || []).map((o) => o.id))
  for (const o of wanted) if (!o.id || !o.label) throw new Error(`option needs an id and a label: ${JSON.stringify(o)}`)
  return wanted.filter((o) => !have.has(o.id))
}

async function main () {
  const file = opt('--file')
  const optionsFile = opt('--options')
  if (!file || !optionsFile) throw new Error('usage: --file <workspace>.json --options <options>.json [--dry-run]')
  const spec = JSON.parse(fs.readFileSync(path.resolve(optionsFile), 'utf8'))
  const ws = fromWorkspaceFile(file)
  checkSetInUse(spec.assessment, ws.namespace)
  const client = await (await dbOf(ws)).connect()
  try {
    const col = client.collection('assessment_questions')
    const filter = { assessment: spec.assessment, questionId: spec.questionId }
    const saved = await col.findOne(filter)
    if (!saved) throw new Error(`${ws.label}: ${spec.assessment}.${spec.questionId} is not saved; seed it first`)
    const add = missingOptions(saved.options, spec.options)
    console.log(`${ws.label}: ${spec.questionId} has ${(saved.options || []).length} options; ${add.length} to add${add.length ? ': ' + add.map((o) => o.id).join(', ') : ''}`)
    if (dry || !add.length) return
    await col.updateOne(filter, { $set: { options: [...(saved.options || []), ...add], updatedAt: new Date().toISOString(), updatedBy: 'add-question-options' } })
    console.log('Saved.')
  } finally {
    await client.close()
  }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1) })
module.exports = { missingOptions, main }
