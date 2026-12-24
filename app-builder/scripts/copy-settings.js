#!/usr/bin/env node
// Copies the admin settings from one workspace's database (the source) to another's (the target): Stage to
// Production in one org, or the old org to the Marketing org (see environments.json and docs/ci-cd.md).
//   - app_settings: the encrypted Bedrock API key and the wrap-up skills and templates (every key: the shared
//                   'skill' / 'template' and the per-assessment 'skill:<id>' / 'template:<id>')
//                   except 'mcp-access': each environment decides for itself who may manage its content
//   Assessments that people added through the MCP server are left out: they have their own list and history in each
//   environment, and their content alone would be unused in the target and keep their name taken
//   - ai_prompts:   the saved prompts
//   - with --questions: the question bank (assessment_questions) and the RFI intake definitions (profile_questions)
// The saved API key is copied exactly as stored (encrypted). It stays readable in the target only when the target
// is deployed with the same AI_KEY_PUBLIC / AI_KEY_PRIVATE pair as the source (every environment uses one pair).
//
//   node scripts/copy-settings.js --target-file 157OchreTakin-20409-Production.json --dry-run
//   node scripts/copy-settings.js --source-file 157OchreTakin-20409-Stage.json --target-file 575DarkUrial-4441287-Stage.json --update --dry-run
//   options: --source-file  the source workspace file (default: the workspace in .env, or --env-file)
//            --target-file  the target workspace file (--prod-file is the older name)
//            --provision    create the target database first if it does not exist
//            --update       overwrite documents that already exist in the target with the source's values
//                           (--overwrite is an alias; default: leave them alone)
//            --questions    also copy the question bank and the RFI intake definitions
//            --overwrite-shared-questions
//                           needed for --questions with --update when the target has the "shared-questions" feature:
//                           its questions were published there, and this replaces them with the source's
//            --dry-run      list what would change and write nothing
//
// Workspace files are downloaded from Developer Console; each needs the OAuth Server-to-Server credential with the
// App Builder Data Services scopes. Only adds or (with --update) updates documents by their own key; it never
// deletes anything, and it prints names and counts, never values.
const { KEY: ACCESS_KEY } = require('../actions/lib/access')
const { fromWorkspaceFile, fromEnvFile, dbOf, all } = require('./lib/workspace-db')
const { checkQuestionCopy } = require('./lib/question-set')

const args = process.argv.slice(2)
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d }
const dry = args.includes('--dry-run')
const update = args.includes('--update') || args.includes('--overwrite')
const sourceFile = opt('--source-file')
const targetFile = opt('--target-file', opt('--prod-file'))
if (!targetFile) {
  console.error('usage: node scripts/copy-settings.js [--source-file <workspace json>] --target-file <workspace json> [--dry-run] [--provision] [--update] [--questions] [--overwrite-shared-questions]')
  process.exit(1)
}

const source = sourceFile ? fromWorkspaceFile(sourceFile) : fromEnvFile(opt('--env-file', '.env'))
const target = fromWorkspaceFile(targetFile)
if (source.namespace === target.namespace) { console.error(`the source and the target are the same workspace (${source.namespace})`); process.exit(1) }

// collection -> the fields that identify a document in it
const COLLECTIONS = {
  app_settings: ['key'],
  ai_prompts: ['promptId'],
  ...(args.includes('--questions') ? { assessment_questions: ['assessment', 'questionId'], profile_questions: ['questionId'] } : {})
}

// skill:<id>-facilitator-led in app_settings, <id>-facilitator-led/<question> in assessment_questions
const OF_ADDED = /^(?:(?:skill|template):)?[a-z0-9-]+-(?:self-guided|facilitator-led)(?:\/|$)/

// CI deploys with an aio CLI that does not act on `database: auto-provision`, so a new workspace's database
// has to be requested once. --provision asks for it (only when it does not exist yet) and waits until it is ready.
async function ensureProvisioned (db, label) {
  let st = await db.provisionStatus()
  if (st.status === 'PROVISIONED') return
  if (!args.includes('--provision')) throw new Error(`the ${label} database is ${st.status}; run again with --provision to request it`)
  if (dry) { console.log(`  (dry run) would request the ${label} database`); return }
  if (st.status === 'NOT_PROVISIONED') { await db.provisionRequest(); console.log(`  requested the ${label} database`) }
  for (let i = 0; i < 40; i += 1) {
    st = await db.provisionStatus()
    if (st.status === 'PROVISIONED') { console.log(`  the ${label} database is ready`); return }
    if (/FAIL|ERROR/i.test(st.status)) throw new Error(`provisioning the ${label} database failed: ${st.message}`)
    await new Promise((r) => setTimeout(r, 6000))
  }
  throw new Error(`the ${label} database is still ${st.status}; run again in a few minutes`)
}

async function main () {
  checkQuestionCopy({ questions: args.includes('--questions'), update, overwriteShared: args.includes('--overwrite-shared-questions') }, target.namespace)
  console.log(`source ${source.label} (${source.namespace})  ->  target ${target.label} (${target.namespace})${dry ? '   (dry run)' : ''}${update ? '   (--update)' : ''}`)
  const fromBase = await dbOf(source)
  const toBase = await dbOf(target)
  await ensureProvisioned(toBase, 'target')
  if (dry && (await toBase.provisionStatus()).status !== 'PROVISIONED') { console.log('\n--dry-run: the target has no database yet, so nothing more to compare.'); return }
  const from = await fromBase.connect()
  const to = await toBase.connect()
  try {
    for (const [name, idFields] of Object.entries(COLLECTIONS)) {
      const keyOf = (d) => (idFields.every((f) => d[f]) ? idFields.map((f) => d[f]).join('/') : '')
      const docs = await all(from.collection(name))
      const existing = new Set((await all(to.collection(name))).map(keyOf))
      let added = 0; let updated = 0; let kept = 0
      for (const doc of docs) {
        const { _id, ...rest } = doc
        const id = keyOf(rest)
        if (!id) { console.log(`  ${name}: skipped a document with no ${idFields.join(' / ')}`); continue }
        const label = `${name}/${id}`
        if (name === 'app_settings' && id === ACCESS_KEY) { console.log(`  skip     ${label} (not copied between environments)`); continue }
        if ((name === 'app_settings' || name === 'assessment_questions') && OF_ADDED.test(id)) { console.log(`  skip     ${label} (an added assessment; not copied between environments)`); continue }
        if (existing.has(id)) {
          if (!update) { kept += 1; console.log(`  keep     ${label} (already in the target)`); continue }
          if (!dry) await to.collection(name).updateOne(Object.fromEntries(idFields.map((f) => [f, rest[f]])), { $set: rest })
          updated += 1; console.log(`  update   ${label}`)
        } else {
          if (!dry) await to.collection(name).insertOne(rest)
          added += 1; console.log(`  add      ${label}`)
        }
      }
      console.log(`${name}: ${docs.length} in the source, ${added} added, ${updated} updated, ${kept} left as they were`)
    }
  } finally {
    await from.close()
    await to.close()
  }
  console.log(dry ? '\n--dry-run: nothing was written.' : '\nDone.')
}

main().catch((e) => { console.error('copy failed:', e.message); process.exit(1) })
