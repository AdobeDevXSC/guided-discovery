// Importing a spreadsheet of questions: an upload link, a preview, and saving exactly that preview to a draft.
const { assessmentArgument, bankName, pageArgument } = require('../content')
const { Refusal, codeLine, draftArgument, edit, guarded, readDraftCode } = require('../drafts')
const { changesText, diffOf, pageNotes, quote } = require('../describe')
const { block, paragraphs, pick, plural, splitText } = require('../text')
const { hashOf } = require('../../lib/versions-util')
const { FileError } = require('../import/errors')
const { MAX_FILE_BYTES, MAX_TEXT_CHARS } = require('../import/limits')
const { planImport, ranges } = require('../import/plan')
const { readText } = require('../import/table')
const store = require('../import/store')
const { newLink } = require('../import/uploads')

const MAX_PROBLEMS = 60
const MAX_MISSING = 60
const annotations = { readOnlyHint: false, destructiveHint: false }
const code = (description) => ({ type: 'string', minLength: 1, maxLength: 500, description })
const bullets = (list) => list.map((l) => `- ${l}`).join('\n')

const NO_UPLOAD = `No uploaded file was found for this code. Nothing was changed. The person may not have uploaded it yet, it may be more than an hour ago, it may have been imported already, the person may have uploaded several newer files since (only their latest ${store.KEEP_LATEST} are kept), or it was uploaded for another assessment or by a link made for someone else. Ask if they saw the message that the file is uploaded. If not, or if it is too old, make a new link with get_question_upload_link.`
const NO_PREVIEW = `This preview can't be used. Nothing was changed. It may have been imported already, be more than an hour old, be older than the person's latest ${store.KEEP_LATEST} previews, or belong to another assessment or person. Use preview_question_import with the file again to make a new one.`
const CHANGED = 'The questions changed after this preview was made, so saving it could undo someone\'s work. Nothing was changed. Use preview_question_import with the same file again, and show the person the new preview.'

/** What the questions were when a preview was made. */
const fingerprint = (before, live) => hashOf({ live: live.hash, before })

/** Ends edit() before it saves, with what the file would do. */
class Previewed {
  constructor (result) { Object.assign(this, result) }
}

// Runs the file through edit(), which knows about drafts and refuses the same things as when saving.
async function planFor (context, { assessment, code, table }) {
  const change = (before, { live }) => {
    throw new Previewed({ before, plan: planImport(table, before, assessment), print: fingerprint(before, live) })
  }
  try {
    return await edit(context, { kind: 'questions', assessment, code, change })
  } catch (error) {
    if (error instanceof Previewed) return error
    throw error
  }
}

function missingText (missing) {
  if (!missing.length) return ''
  const more = missing.length - MAX_MISSING
  return `NOT IN THE FILE (their content stays as it is)\n${bullets(missing.slice(0, MAX_MISSING).map((q) => `${quote(q.title)} (key: ${q.questionId})`))}${more > 0 ? `\n- and ${more} more` : ''}`
}

function problemReply (assessment, { problems, warnings }) {
  const shown = problems.slice(0, MAX_PROBLEMS)
  const more = problems.length - shown.length
  return new Refusal(paragraphs(
    `This file can't be imported into the ${bankName(assessment)} yet: ${plural(problems.length, 'problem')}. Nothing was saved, also not the rows without problems.`,
    block('problems', paragraphs(
      bullets(shown) + (more > 0 ? `\n- and ${plural(more, 'more problem')}, shown after these are solved` : ''),
      warnings.length > 0 && `GOOD TO KNOW\n${bullets(warnings)}`
    )),
    'Tell the person which rows to correct and how. They correct them in their own file, save it, and upload it again with a new link from get_question_upload_link. Don\'t correct the file for them unless they ask.'
  ))
}

function previewText (assessment, { before, plan }) {
  const { content, rows, missing, warnings, notes, skipped } = plan
  const diff = diffOf('questions', before, content)
  const touched = new Set([...diff.added, ...diff.changed, ...diff.retired, ...diff.unretired, ...diff.moved].map((q) => q.question))
  const unchanged = [...rows].filter(([key]) => !touched.has(key)).map(([, row]) => row)
  const count = (n, text) => (n ? `${n} ${text}` : '')
  const renamed = diff.sections.renamed.length
  const summary = [
    count(diff.added.length, 'new'), count(diff.changed.length, 'changed'), count(diff.retired.length, 'retired'), count(diff.unretired.length, 'brought back'),
    count(diff.moved.length, 'moved'), count(unchanged.length, 'unchanged')
  ].filter(Boolean).join(', ')
  const good = [...new Set([...warnings, ...notes, ...pageNotes(assessment, diff, before, plan.content)])]
  return {
    same: diff.same,
    summary: `Questions in the file: ${summary}.${renamed ? ` ${plural(renamed, 'section')} renamed.` : ''}${missing.length ? ` ${plural(missing.length, 'question')} of the assessment ${missing.length > 1 ? 'aren\'t' : 'isn\'t'} in the file and will stay as ${missing.length > 1 ? 'they are' : 'it is'}.` : ''}`,
    text: paragraphs(
      !diff.same && changesText('questions', diff, before, content, { rows }),
      unchanged.length > 0 && `UNCHANGED\n- ${plural(unchanged.length, 'question')}, in ${unchanged.length > 1 ? 'rows' : 'row'} ${ranges(unchanged)}`,
      skipped > 0 && `SKIPPED\n- ${plural(skipped, 'row')} marked NOTE or EXAMPLE`,
      missingText(missing),
      good.length > 0 && `GOOD TO KNOW\n${bullets(good)}`
    )
  }
}

const ASK_MISSING = 'Ask the person if the questions that aren\'t in the file should stay. Only if they want them gone, retire them with retire_questions after importing, with the draft code that import_questions gives.'

function previewReply (assessment, id, { summary, text, missing }, page) {
  const { text: shown, label, more, problem } = pick(splitText(text), page)
  if (problem) throw new Refusal(problem)
  return paragraphs(
    `Preview of the file for the ${bankName(assessment)}. Nothing is saved yet.`,
    summary,
    label,
    block('preview', shown),
    more && `${more} To do that, call preview_question_import with \`preview\` and \`page\`.`,
    'Show the person what will change, with the old and new wording, and what is under GOOD TO KNOW, if there is such a part. Ask if this is right. Only after a clear yes, call import_questions with this preview. It saves to a draft; nothing goes live.',
    missing > 0 && ASK_MISSING,
    `Preview code, for import_questions (don't show it to the person): ${id}`
  )
}

async function tableFor (client, args, who) {
  if (args.upload !== undefined) {
    const table = await store.load(client, 'upload', store.idIn(args.upload), who)
    if (!table) throw new Refusal(NO_UPLOAD)
    return table
  }
  try {
    return readText(args.file_text)
  } catch (error) {
    if (error instanceof FileError) throw new Refusal(`${error.message} Nothing was changed.`)
    throw error
  }
}

const uploadLink = {
  name: 'get_question_upload_link',
  title: 'Get a link to upload questions',
  description: `Makes a private link where the person uploads a CSV or Excel (.xlsx) file with questions for an existing assessment, in the same format as the files from list_question_downloads. The link works once, for 15 minutes, for files up to ${MAX_FILE_BYTES / 1000} KB. Uploading changes nothing. Use preview_question_import afterwards.`,
  inputSchema: { type: 'object', properties: { assessment: assessmentArgument }, required: ['assessment'], additionalProperties: false },
  annotations,
  handler: async ({ client, user, args: { assessment }, params }) => {
    await store.sweep(client)
    const { id, link } = newLink(params, assessment, store.ownerOf(user))
    return paragraphs(
      `Upload link for questions of the ${bankName(assessment)}:\n${link}`,
      'Give the person the whole link, unchanged, and these steps:\n1. Open the link in a browser.\n2. Choose the CSV or Excel (.xlsx) file and select Upload.\n3. Come back here and say that the file is uploaded.',
      'The link works for one file, for 15 minutes. It is only for this person: they shouldn\'t share it. Uploading changes nothing yet.',
      'If you can read the file and send web requests yourself, you can do it for them: POST the bytes of the file, unchanged, to the link with the header Content-Type: application/octet-stream.',
      `After the upload, call preview_question_import with this upload code (don't show it to the person): ${id}`
    )
  }
}

const preview = {
  name: 'preview_question_import',
  title: 'Preview an import of questions',
  description: 'Shows what a spreadsheet of questions would change in an existing assessment, row by row, or which rows have problems. Saves nothing. Give one of: `upload` (after the person used the link from get_question_upload_link), `file_text` (only for a short CSV whose exact text you have) or `preview` with `page` (to read on in a preview you already made).',
  inputSchema: {
    type: 'object',
    properties: {
      assessment: assessmentArgument,
      upload: code('The upload code from get_question_upload_link.'),
      file_text: { type: 'string', minLength: 1, maxLength: MAX_TEXT_CHARS, description: 'The exact text of a short CSV file, with its heading row. Never retype, shorten or correct it. For an Excel file, or when you don\'t have the exact text, use an upload link.' },
      preview: code('The preview code from an earlier reply, to read another page of it.'),
      page: pageArgument,
      draft: draftArgument
    },
    required: ['assessment'],
    additionalProperties: false
  },
  annotations,
  handler: guarded(async ({ client, user, args }) => {
    const { assessment, page } = args
    if (['upload', 'file_text', 'preview'].filter((a) => args[a] !== undefined).length !== 1) throw new Refusal('Give exactly one of `upload`, `file_text` and `preview`. Nothing was changed.')
    const who = { owner: store.ownerOf(user), assessment }
    if (args.preview !== undefined) {
      const id = store.idIn(args.preview)
      const stored = await store.load(client, 'preview', id, who)
      if (!stored) throw new Refusal(NO_PREVIEW)
      return previewReply(assessment, id, stored, page)
    }
    await store.sweep(client)
    const found = await planFor({ client, user }, { assessment, code: args.draft, table: await tableFor(client, args, who) })
    const { plan, print } = found
    if (plan.problems.length) throw problemReply(assessment, plan)
    const { same, summary, text } = previewText(assessment, found)
    if (same) {
      const { text: shown, more } = pick(splitText(text), 1)
      return paragraphs(
        `This file changes nothing: the questions of the ${bankName(assessment)} already are like that${args.draft ? ' in the draft' : ''}. There is nothing to import.`,
        summary,
        block('preview', shown),
        more && 'The rest is left out.',
        plan.missing.length > 0 && 'Ask the person if the questions that aren\'t in the file should stay. Only if they want them gone, retire them with retire_questions.',
        args.draft && (({ versionId, revision }) => codeLine('questions', assessment, { versionId, revision }))(readDraftCode(args.draft))
      )
    }
    const stored = {
      content: plan.content,
      warnings: [...plan.warnings, ...plan.notes],
      missing: plan.missing.length,
      print,
      draft: args.draft,
      upload: args.upload === undefined ? undefined : store.idIn(args.upload),
      summary,
      text
    }
    const id = await store.addPreview(client, { ...who, plan: stored })
    return previewReply(assessment, id, stored, page)
  })
}

const importQuestions = {
  name: 'import_questions',
  title: 'Import questions',
  description: 'Saves a preview from preview_question_import to a draft, exactly as it was shown. Only after the person has seen the preview and clearly said yes. Nothing goes live until publish_draft. It is refused if the questions changed after the preview.',
  inputSchema: {
    type: 'object',
    properties: { assessment: assessmentArgument, preview: code('The preview code from preview_question_import.') },
    required: ['assessment', 'preview'],
    additionalProperties: false
  },
  annotations,
  handler: guarded(async ({ client, user, args: { assessment, preview: given } }) => {
    const id = store.idIn(given)
    const plan = await store.load(client, 'preview', id, { owner: store.ownerOf(user), assessment })
    if (!plan) throw new Refusal(NO_PREVIEW)
    const change = (before, { live }) => {
      if (fingerprint(before, live) !== plan.print) throw new Refusal(CHANGED)
      return {
        content: plan.content,
        warnings: plan.warnings,
        notes: plan.missing ? [`${plural(plan.missing, 'question')} that ${plan.missing > 1 ? 'weren\'t' : 'wasn\'t'} in the file stayed as ${plan.missing > 1 ? 'they were' : 'it was'}. Retire ${plan.missing > 1 ? 'them' : 'it'} with retire_questions only if the person asked for that.`] : []
      }
    }
    const reply = await edit({ client, user }, { kind: 'questions', assessment, code: plan.draft, change })
    await store.finish(client, id, plan.upload)
    return reply
  })
}

module.exports = [uploadLink, preview, importQuestions]
