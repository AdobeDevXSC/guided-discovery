#!/usr/bin/env node
// Adds options to questions already saved in one environment's question bank (assessment_questions).
// Add-only and safe to run again: an option whose key, or whose label (ignoring case, spaces and
// punctuation, the way the pages match labels), is already saved is skipped. Saved options keep their
// order, labels and extra fields; nothing is renamed, reordered or removed. New options go at the end.
// seed-questions.js skips saved questions, so use this when new options join existing questions, for example
// the business-type and industry role cards of the facilitator page's Roles section, or the options the
// facilitator-attendees page added in December 2026:
//
//   node scripts/add-question-options.js --file <workspace>.json --options scripts/owner-role-options.json --dry-run
//   node scripts/add-question-options.js --file <workspace>.json --options scripts/facilitator-options-2026-12.json --dry-run
//
// --file (or --target-file) is the workspace JSON of the target environment, downloaded from Developer Console.
// The options file is either one question, { assessment, questionId, options: [{ id, label, ... }] }, or several,
// { assessment, questions: { <questionId>: [{ key, label, ... }] } } (`key` or `id`). Option keys are stable
// IDs stored with answers: pick them once and never change them. Run it for each environment.
const fs = require('fs')
const path = require('path')
const { fromWorkspaceFile, dbOf } = require('./lib/workspace-db')

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const norm = (v) => String(v || '').toLowerCase().replace(/&amp;/g, '&').replace(/[^a-z0-9]/g, '')

/** The options file as [{ questionId, options: [{ id, label, ... }] }], or throws when it is malformed. */
function readSpec (spec) {
  if (!spec || !spec.assessment) throw new Error('the options file needs an assessment')
  const entries = spec.questions ? Object.entries(spec.questions) : [[spec.questionId, spec.options]]
  return entries.map(([questionId, options]) => {
    if (!questionId || !Array.isArray(options)) throw new Error('the options file needs questionId and options, or questions')
    return { questionId, options: options.map(({ key, ...o }) => (key !== undefined && o.id === undefined ? { id: key, ...o } : o)) }
  })
}

/** The options of `wanted` that are not saved yet, matched by id or normalized label. Throws on an invalid or repeated option. */
function missingOptions (saved, wanted) {
  const ids = new Set(); const labels = new Set()
  for (const o of wanted) {
    if (!o.id || !o.label) throw new Error(`option needs an id and a label: ${JSON.stringify(o)}`)
    if (!ID_RE.test(o.id)) throw new Error(`option id must be lowercase letters, digits and hyphens: ${o.id}`)
    if (ids.has(o.id) || labels.has(norm(o.label))) throw new Error(`option listed twice: ${o.id}`)
    ids.add(o.id); labels.add(norm(o.label))
  }
  const have = new Set((saved || []).flatMap((o) => [o.id, norm(o.id), norm(o.label)]))
  return wanted.filter((o) => !have.has(o.id) && !have.has(norm(o.id)) && !have.has(norm(o.label)))
}

async function main () {
  const args = process.argv.slice(2)
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
  const dry = args.includes('--dry-run')
  const file = opt('--file') || opt('--target-file')
  const optionsFile = opt('--options')
  if (!file || !optionsFile) throw new Error('usage: --file <workspace>.json --options <options>.json [--dry-run]')
  const spec = JSON.parse(fs.readFileSync(path.resolve(optionsFile), 'utf8'))
  const questions = readSpec(spec)
  const ws = fromWorkspaceFile(file)
  const client = await (await dbOf(ws)).connect()
  try {
    const col = client.collection('assessment_questions')
    // check every question before writing any, so a missing one leaves the bank untouched
    const plan = []
    for (const q of questions) {
      const saved = await col.findOne({ assessment: spec.assessment, questionId: q.questionId })
      if (!saved) throw new Error(`${ws.label}: ${spec.assessment}.${q.questionId} is not saved; seed it first`)
      plan.push({ ...q, saved, add: missingOptions(saved.options, q.options) })
    }
    console.log(`${ws.label} (${ws.namespace})${dry ? '   (dry run)' : ''}`)
    let total = 0
    for (const { questionId, saved, add } of plan) {
      const n = (saved.options || []).length
      total += add.length
      console.log(`  ${spec.assessment}.${questionId}: ${n} options, ${add.length} to add${add.length ? ` (-> ${n + add.length}): ${add.map((o) => o.id).join(', ')}` : ''}`)
      if (dry || !add.length) continue
      await col.updateOne({ assessment: spec.assessment, questionId }, { $set: { options: [...(saved.options || []), ...add], updatedAt: new Date().toISOString(), updatedBy: 'add-question-options' } })
    }
    console.log(dry ? `--dry-run: ${total} options would be added; nothing was written.` : `Saved ${total} options.`)
  } finally {
    await client.close()
  }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1) })
module.exports = { missingOptions, readSpec }
