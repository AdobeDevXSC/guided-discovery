#!/usr/bin/env node
// Copies the people data from one workspace's database (the source) to another's (the target), for the cutover to
// the Marketing org (docs/ci-cd.md): profiles and people, responses, AI analyses, rejected answers and the scaffold
// items. Add-only: a document whose id is already in the target is left alone; nothing is updated or deleted.
// Run it once before the cutover and again after it for the delta (documents added since).
//
//   node scripts/copy-data.js --source-file 157OchreTakin-20409-Production.json --target-file 575DarkUrial-4441287-Production.json --dry-run
//   node scripts/copy-data.js --source-file 157OchreTakin-20409-Production.json --target-file 575DarkUrial-4441287-Production.json
//   options: --collections a,b  only these collections (default: all of them)
//            --dry-run          print the counts and what would be added; write nothing
//
// Workspace files are downloaded from Developer Console; each needs the OAuth Server-to-Server credential with the
// App Builder Data Services scopes. The target database must exist (deploy the target, or run copy-settings.js with
// --provision). It prints collection names, ids and counts, never values.
const { fromWorkspaceFile, dbOf, all } = require('./lib/workspace-db')
const assessments = require('../actions/assessments/schema')
const responses = require('../actions/guided-discovery/schema')
const ai = require('../actions/lib/ai')
const answerErrors = require('../actions/lib/answer-errors')

// collection -> how a document is identified (people first, so profiles never point at a person not yet copied),
// and the indexes the actions create, so the target enforces the same uniqueness (e.g. one person per email)
const STABLE = (d) => JSON.stringify(Object.keys(d).sort().map((k) => [k, d[k]]))
const COLLECTIONS = {
  [assessments.USERS_COLLECTION]: { key: (d) => d.userId, field: 'userId', indexes: assessments.USER_INDEXES },
  [assessments.COLLECTION]: { key: (d) => d.submissionId, field: 'submissionId', indexes: assessments.INDEXES },
  [responses.COLLECTION]: { key: (d) => d.responseId, field: 'responseId', indexes: responses.INDEXES },
  [ai.ANALYSES_COLLECTION]: { key: (d) => d.analysisId, field: 'analysisId', indexes: ai.ANALYSES_INDEXES },
  [answerErrors.COLLECTION]: { key: (d) => d.errorId, field: 'errorId', indexes: answerErrors.INDEXES },
  // the scaffold endpoint's documents have no id of their own: matched by their whole content
  items: { key: STABLE, field: 'content', indexes: [] }
}

function options (args) {
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
  const only = opt('--collections') ? opt('--collections').split(',').map((s) => s.trim()).filter(Boolean) : Object.keys(COLLECTIONS)
  const unknown = only.filter((c) => !COLLECTIONS[c])
  const o = { dry: args.includes('--dry-run'), sourceFile: opt('--source-file'), targetFile: opt('--target-file'), only }
  if (!o.sourceFile || !o.targetFile || unknown.length) {
    if (unknown.length) console.error(`unknown collection(s): ${unknown.join(', ')}; known: ${Object.keys(COLLECTIONS).join(', ')}`)
    console.error('usage: node scripts/copy-data.js --source-file <workspace json> --target-file <workspace json> [--collections a,b] [--dry-run]')
    process.exit(1)
  }
  return o
}

// the documents of `source` not in `target` (by id), plus those skipped for having no id
function plan (sourceDocs, targetDocs, key) {
  const strip = ({ _id, ...rest }) => rest
  const existing = new Set(targetDocs.map((d) => key(strip(d))))
  const toAdd = []
  let noId = 0
  for (const doc of sourceDocs.map(strip)) {
    const id = key(doc)
    if (!id) noId += 1
    else if (!existing.has(id)) { toAdd.push(doc); existing.add(id) }
  }
  return { toAdd, noId }
}

async function main () {
  const { dry, sourceFile, targetFile, only } = options(process.argv.slice(2))
  const source = fromWorkspaceFile(sourceFile)
  const target = fromWorkspaceFile(targetFile)
  if (source.namespace === target.namespace) throw new Error(`the source and the target are the same workspace (${source.namespace})`)
  console.log(`source ${source.label} (${source.namespace})  ->  target ${target.label} (${target.namespace})${dry ? '   (dry run)' : ''}`)
  const toBase = await dbOf(target)
  const st = await toBase.provisionStatus()
  if (st.status !== 'PROVISIONED') throw new Error(`the target database is ${st.status}; deploy the target or run copy-settings.js with --provision first`)
  const from = await (await dbOf(source)).connect()
  const to = await toBase.connect()
  let failed = 0
  try {
    for (const name of Object.keys(COLLECTIONS).filter((c) => only.includes(c))) {
      const { key, field, indexes } = COLLECTIONS[name]
      const sourceDocs = await all(from.collection(name))
      const targetDocs = await all(to.collection(name))
      const { toAdd, noId } = plan(sourceDocs, targetDocs, key)
      console.log(`${name}: ${sourceDocs.length} in the source, ${targetDocs.length} in the target, ${toAdd.length} ${dry ? 'would be added' : 'to add'}${noId ? `, ${noId} skipped (no ${field})` : ''}`)
      if (dry || !toAdd.length) continue
      const col = to.collection(name)
      for (const { spec, options } of indexes) {
        try { await col.createIndex(spec, options) } catch (e) { /* already there */ }
      }
      let added = 0
      for (const doc of toAdd) {
        try {
          await col.insertOne(doc)
          added += 1
        } catch (e) {
          // e.g. the same email already in the target under another userId: left for a person to resolve
          failed += 1
          console.log(`  not added ${name}/${field === 'content' ? '(item)' : doc[field]}: ${e.message}`)
        }
      }
      console.log(`  added ${added}`)
    }
  } finally {
    await from.close()
    await to.close()
  }
  console.log(dry ? '\n--dry-run: nothing was written.' : failed ? `\nDone, ${failed} not added (see above).` : '\nDone.')
  if (failed) process.exitCode = 1
}

if (require.main === module) main().catch((e) => { console.error('copy failed:', e.message); process.exit(1) })
module.exports = { COLLECTIONS, plan }
