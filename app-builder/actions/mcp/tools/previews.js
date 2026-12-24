const openwhisk = require('openwhisk')
const { createStore } = require('../../lib/versions')
const guide = require('../../lib/guide')
const ready = require('../../lib/assessment-ready')
const catalog = require('../../lib/assessment-catalog')
const guideTests = require('../../lib/guide-tests')
const { sampleResponse } = require('../../lib/sample-answers')
const { assessmentArgument, assessmentOf, bankTitle, enabled, isUnpublished, keysOf, questionSetOf, titleOf, typeOf } = require('../content')
const { Refusal, guarded, by, contentName, verb } = require('../drafts')
const { templateLink, guideLink, pageLink } = require('../previews')
const { VIEWS, draftData, formsOf, formName, publishedLink } = require('../page-preview')
const { fillWithSamples } = require('../sample-template')
const { inWords } = require('../template-check')
const { usedContent } = require('../used-content')
const { paragraphs } = require('../text')

const { DAILY_LIMIT } = guideTests
const LINK_NOTE = 'The link works for 15 minutes, without signing in, for anyone who has it.'

// The test has started by now, so a count that can't be read must not look like a failure.
async function leftToday (client, owner) {
  try {
    return leftText(await guideTests.left(client, owner))
  } catch (error) {
    console.error('mcp counting test guides failed:', error.name, error.httpStatusCode || error.code || '')
    return ''
  }
}
const leftText = (n) => (n ? `They can start ${n} more today.` : 'That was their last one for today.')
const LIMIT = `Each person can start ${DAILY_LIMIT} test guides a day, because each one uses Claude and costs money. A new day starts at midnight UTC.`

/** "the draft by Ann", "the live one, shared with other assessments". */
function sourceLine (label, used, user, plural) {
  if (!used) return `- ${label}: none. Claude lays out the guide itself.`
  const shared = used.shared && label !== 'Prompt' ? `, shared with ${enabled() ? 'other audiences' : 'other assessments'}` : ''
  if (used.builtIn) return `- ${label}: the built-in one, because none is saved`
  return `- ${label}: ${used.draft ? `the draft ${plural ? 'questions ' : ''}by ${by(used.draft.editor, user)}` : `the live ${plural ? 'questions' : 'one'}`}${shared}`
}

/** Says that a draft was made from an older version than what is in use now, or false. */
function olderNote (kind, assessment, used) {
  const since = used && used.draft && used.draft.changedSince
  if (!since) return false
  const what = since === 'shared' ? `shared ${kind}` : `live ${contentName(kind, used.shared ? '' : assessment)}`
  return `Careful: the ${what} ${verb(kind)} changed since the draft used here was started. The draft was made from an older version and may not have the newer changes. show_draft shows what changed. Tell the person this.`
}

const showTemplatePreview = {
  name: 'show_template_preview',
  title: 'Show a template with sample text',
  description: 'Gives a link to see how the wrap-up template of an assessment looks, filled with sample text. It shows the draft if there is one, otherwise the live template. It is free: it does not use Claude and changes nothing. To see what Claude really writes, use start_test_guide.',
  inputSchema: {
    type: 'object',
    properties: {
      assessment: assessmentArgument,
      which: { type: 'string', enum: ['draft', 'live'], description: 'Leave it out to see the draft if there is one, otherwise the live template.' }
    },
    required: ['assessment'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  handler: guarded(async ({ client, params, args: { assessment, which }, user }) => {
    const used = await usedContent(createStore(client), assessment, 'template', which)
    if (!used) {
      throw new Refusal(which === 'draft'
        ? `There is no draft of the template the ${titleOf(assessment)} uses.`
        : `The ${titleOf(assessment)} has no template, so there is nothing to preview. Without a template, Claude lays out the guide itself.`)
    }
    try {
      fillWithSamples(used.content.text, assessment)
    } catch (e) {
      throw new Refusal(`The template can't be filled with sample text. ${inWords(e.message)}`)
    }
    return paragraphs(
      `[See the template of the ${titleOf(assessment)} with sample text](${templateLink(assessment, used, params)})`,
      `It shows ${used.draft ? `the draft by ${by(used.draft.editor, user)}` : 'the live template'}${used.shared ? `, which is shared with ${enabled() ? 'other audiences' : 'other assessments'}` : ''}. All text in it is made up, and Claude was not used.`,
      olderNote('template', assessment, used),
      `${LINK_NOTE}${used.draft ? ' It stops working when the draft is changed.' : ''}`
    )
  })
}

const showPagePreview = {
  name: 'show_page_preview',
  title: 'Show the page with draft questions',
  description: 'Gives links to see the assessment page with the draft questions in it, before they go live. The page works as usual and is marked Draft, but it saves nothing, sends nothing and makes no guide. It is free and changes nothing. Offer it when there is a draft of questions, before asking to publish it. Without a draft it gives the links to the live page.',
  inputSchema: {
    type: 'object',
    properties: {
      assessment: assessmentArgument,
      view: { type: 'string', enum: VIEWS, description: 'For assessments led by a facilitator: only this view. Leave it out for both.' }
    },
    required: ['assessment'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  handler: guarded(async ({ client, params, args: { assessment, view }, user }) => {
    // questions shared by several audiences show on the page of each
    const keys = keysOf(assessment)
    const set = questionSetOf(keys[0])
    const name = keys.length > 1 ? bankTitle(set) : titleOf(assessment)
    const forms = keys.flatMap((key) => formsOf(key).map((f) => ({ ...f, key })))
    const pageName = ({ form, key }, v) => ((keys.length > 1 || catalog.addedOf(key)) && formName(form) === 'Page' ? `${typeOf(key).replace(/^./, (c) => c.toUpperCase())} page` : formName(form, v))
    const links = (list, linkOf) => list.flatMap((f) => (f.views.length ? f.views.filter((v) => !view || v === view) : [undefined])
      .map((v) => `- [${pageName(f, v)}](${linkOf(f.form, v)})`)).join('\n')
    const used = await usedContent(createStore(client), set, 'questions')
    if (isUnpublished(set) && !(used && used.draft && ready.inUse(used.content))) {
      const missing = ready.missingFrom(await ready.partsOf(createStore(client), assessmentOf(set).id))
      if (used && ready.inUse(used.content)) {
        return paragraphs(
          `The page of the ${name} can't be shown now. Its questions are saved, but publishing it stopped halfway, so it isn't live and nobody can start it.`,
          missing.length > 0 && `Missing before it can be published: ${missing.join(', ')}.`,
          'Publishing has to be done again: call show_assessment_status, then publish_assessment with the code it gives. It goes on where it stopped. list_question_downloads gives the saved questions as a spreadsheet.'
        )
      }
      return paragraphs(
        `There is no page to show yet. The ${name} isn't live, and it has no draft questions to show on a page.`,
        missing.length > 0 && `Still missing before it can be published: ${missing.join(', ')}.`,
        'show_assessment_status shows what to do next.'
      )
    }
    if (!used || !used.draft) {
      return paragraphs(
        `There are no draft questions to preview for the ${name}.`,
        `What is live is the newest version:\n${links(forms, publishedLink)}`
      )
    }
    try {
      for (const { form } of forms) draftData(form, used.content.questions)
    } catch (error) {
      throw new Refusal('The page can\'t show these draft questions. Call show_draft to check them.')
    }
    return paragraphs(
      `See the draft questions of the ${name} on the page:\n${links(forms, (form, v) => pageLink(form, v, used.draft, params))}`,
      `It shows the draft by ${by(used.draft.editor, user)}. The page is marked Draft. The person can fill it in to try it: nothing is saved or sent, and no guide is made.`,
      olderNote('questions', set, used),
      'The links work for 15 minutes, without signing in, for anyone who has them. They stop working when the draft is changed, published or discarded.'
    )
  })
}

const startTestGuide = {
  name: 'start_test_guide',
  title: 'Make a test guide',
  description: `Makes a wrap-up guide with Claude from made-up answers of a made-up company, to try out changes before they go live. It uses the draft questions, skill, prompt and template where there are drafts, and the live ones otherwise. It USES CLAUDE, which costs money, and each person can start only ${DAILY_LIMIT} a day. Before every call, tell the person both and get a clear yes; being asked to change content is not a yes. It takes a few minutes. Then call show_test_guide. To only see how a template looks, use show_template_preview, which is free.`,
  inputSchema: { type: 'object', properties: { assessment: assessmentArgument }, required: ['assessment'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false },
  handler: guarded(async ({ client, args: { assessment }, user }) => {
    const store = createStore(client)
    const [questions, skill, prompt, template] = await Promise.all(['questions', 'skill', 'prompt', 'template'].map((kind) => usedContent(store, assessment, kind)))
    if (!skill) {
      throw new Refusal(`The ${titleOf(assessment)} has no skill, so no wrap-up guide can be made for it. The skill tells Claude what to write. No test was started, and it doesn't count for the daily limit. Once a skill is saved, also as a draft, a test guide can be made.`)
    }
    const about = catalog.addedOf(assessment) && await catalog.preview(client, assessment)
    if (about && about.guideOutput === 'template' && !template) {
      throw new Refusal(`The ${titleOf(assessment)} has no template yet, and its guide output is set to use one. No test was started, and it doesn't count for the daily limit. Save a template with update_template, or set the guide output to plain with update_assessment.`)
    }
    if (!questions) throw new Refusal(`The ${titleOf(assessment)} has no questions in use, so there is nothing to answer. No test was started.`)

    const { profile, response, sections } = sampleResponse(assessment, questions.content.questions, new Date().toISOString())
    const request = guide.prepare({
      assessment, profile, response, sections, skill: skill.content, prompt: prompt && prompt.content, template: template && template.content
    })

    await guideTests.sweep(client)
    const owner = guideTests.ownerOf(user)
    const id = await guideTests.add(client, { owner, assessment, request })
    if (!id) throw new Refusal(`No test was started: all ${DAILY_LIMIT} for today are used. ${LIMIT} show_template_preview still works; it is free.`)
    try {
      await openwhisk().actions.invoke({ name: 'marketingprototype/ai-analysis', blocking: false, params: { analysisId: id, test: true } })
    } catch (error) {
      console.error('mcp starting a test guide failed:', error.name, error.statusCode || '')
      if (await guideTests.cancel(client, id)) throw new Refusal('The test guide could not be started. It doesn\'t count for the daily limit. Try again in a few minutes.')
    }
    return paragraphs(
      `Claude is making a test guide for the ${titleOf(assessment)} from made-up answers. It usually takes a few minutes.`,
      ['It uses:', sourceLine('Questions', questions, user, true), sourceLine('Skill', skill, user), sourceLine('Prompt', prompt, user), sourceLine('Template', template, user)].join('\n'),
      ...Object.entries({ questions, skill, prompt, template }).map(([kind, used]) => olderNote(kind, assessment, used)),
      await leftToday(client, owner),
      'Check it with show_test_guide when the person asks, or after a few minutes.',
      `Test code, for show_test_guide (don't show it to the person): ${id}`
    )
  })
}

const REASONS = {
  late: 'It didn\'t start in time. Try again.',
  'not-started': 'It could not be started.',
  key: 'The connection to Claude isn\'t set up or no longer works. Someone who can use the admin viewer can check it there, under Settings.',
  refused: 'The request to Claude was refused. If it happens again, someone who can use the admin viewer should check the connection there, under Settings.',
  busy: 'Claude is too busy right now. Try again in a few minutes.',
  declined: 'Claude declined to write it. Check what the skill and the prompt ask for.',
  template: 'Claude\'s reply didn\'t fit the template. Check that the skill asks for what the template needs, then try again.',
  'too-large': 'The guide became too large.',
  service: 'Claude didn\'t answer properly. Try again in a few minutes.'
}

const showTestGuide = {
  name: 'show_test_guide',
  title: 'Show a test guide',
  description: 'Says whether a test guide started with start_test_guide is ready, and gives a link to it when it is. People see only the tests they started themselves. It does not use Claude and does not count for the daily limit. If it is not ready, wait a minute or more before asking again.',
  inputSchema: {
    type: 'object',
    properties: { test: { type: 'string', maxLength: 100, description: 'The test code from start_test_guide, copied exactly. Leave it out for the newest test this person started.' } },
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  handler: guarded(async ({ client, params, args: { test }, user }) => {
    const owner = guideTests.ownerOf(user)
    const doc = test ? await guideTests.load(client, test.trim()) : (await guideTests.recent(client, owner))[0]
    if (!doc || doc.owner !== owner) {
      throw new Refusal(test
        ? 'This person has no test guide with this code. Test guides are kept for 24 hours. Leave the code out to see the newest one.'
        : 'This person has no test guide from the last 24 hours. start_test_guide makes one.')
    }
    const name = `The test guide for the ${titleOf(doc.assessment)}`
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(doc.createdAt)) / 60000))
    const status = guideTests.statusOf(doc)
    if (status === 'waiting' || status === 'running') {
      return `${name} isn't ready yet. It was started ${minutes < 1 ? 'less than a minute' : minutes === 1 ? '1 minute' : `${minutes} minutes`} ago and usually takes a few minutes. Ask again in a minute or two.`
    }
    if (status === 'failed') {
      return paragraphs(
        `${name} could not be made. ${REASONS[doc.reason] || (doc.status === 'queued' ? REASONS.late : 'It didn\'t finish in time.')}`,
        guideTests.counts(doc) ? 'It counts for the daily limit, because Claude may have been used.' : 'It doesn\'t count for the daily limit.'
      )
    }
    return paragraphs(
      `${name} is ready: [open the test guide](${guideLink(doc._id.slice('test:'.length), params)})`,
      `Claude wrote it from made-up answers of a made-up company. ${doc.stopReason === 'max_tokens' ? 'It was cut off because it became too long. ' : ''}It shows the content as it was when the test was started.`,
      `${LINK_NOTE} The guide is kept for 24 hours; ask again for a new link.`
    )
  })
}

module.exports = [showTemplatePreview, showPagePreview, startTestGuide, showTestGuide]
