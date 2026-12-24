// Production's tools for bringing over what is published on the Stage of the same org. They exist only on Production's server
// (see registryNow in index.js), and need a code from Stage's (prepare-stage-copy.js). show_stage_comparison compares and changes nothing. copy_from_stage saves what the comparison
// showed as drafts, through edit() like every other change; publishing stays with publish_draft and publish_assessment.
const { createStore, ContentError, SAME_ENVIRONMENTS } = require('../../lib/versions')
const catalog = require('../../lib/assessment-catalog')
const { environmentOf, stageFor } = require('../../../environments')
const { enabled, isUnpublished, ownerOf, pageArgument } = require('../content')
const { Refusal, by, codeLine, draftSummary, edit, guarded, makeCode, readCode, refused, sharedLine, when } = require('../drafts')
const { neverUsed, startAssessment } = require('../new-assessment')
const { errorResult } = require('../messages')
const { block, inline, paragraphs, pick, plural, splitText } = require('../text')
const { FORMAT, SHARED_CONTENT, addedGroup, fixedGroups } = require('../stage/format')
const stageClient = require('../stage/client')
const { planPart, alreadyIn, liveMark, stageMark } = require('../stage/plan')

const { NOTHING } = stageClient
const LABELS = {
  name_and_texts: 'Name and texts',
  questions: 'Questions',
  prompt: 'First prompt',
  skill: 'Skill',
  template: 'Template',
  skill_self_guided: 'Skill, self-guided',
  skill_facilitator_led: 'Skill, facilitator-led',
  template_self_guided: 'Template, self-guided',
  template_facilitator_led: 'Template, facilitator-led'
}
const EVERYTHING = 'everything'
const labelOf = ({ part, key }) => (key || part === 'prompt' ? LABELS[part] : `Shared ${part}`)

const assessmentText = `cja, aem or the key of an added assessment (without shared questions: self-guided, facilitator-led or aem-sites). ${SHARED_CONTENT} stands for what several assessments use together: the first prompt, the shared skill and the shared template.`
const stageCode = {
  type: 'string',
  maxLength: 2000,
  description: 'Always needed: the Stage copy code from prepare_stage_copy, a tool on Stage\'s own MCP server. It works for 15 minutes; get a new one when it has expired.'
}
const noAccess = () => {
  const [stage, here] = [stageFor, environmentOf].map((f) => f(process.env.__OW_NAMESPACE).name)
  return `This is about ${here}. Its list of people is separate from the one of ${stage}: to copy from one to the other you have to be on both.`
}
const contextOf = ({ client, user, args }) => {
  const stage = stageFor(process.env.__OW_NAMESPACE)
  if (!stage) throw new Refusal('This only works on Production\'s server. Nothing was changed.')
  // without the added assessments, one that is here already would look new
  if (catalog.unreadable()) throw new Refusal('The assessments on Production can\'t be read right now. Nothing was changed. Try again in a few minutes.')
  return { client, user, stage, code: stageClient.codeFrom(args.stage_code, { stage, user }), here: environmentOf(process.env.__OW_NAMESPACE) }
}

/* ---- which assessment ---- */

const lastChange = ({ updatedAt, by: editor }, user) => (updatedAt || editor ? `last changed by ${by(editor, user)}, ${when(updatedAt)}` : 'nobody recorded who changed it last, or when')

/** The assessment that was asked for, with its parts. Added ones are looked for on both sides. */
function groupOf (wanted, overview, { stage, here }) {
  const key = String(wanted).trim()
  const fixed = fixedGroups()
  const known = enabled() && catalog.find(key)
  const id = known ? known.id : key.replace(/-(self-guided|facilitator-led)$/, '')
  const found = fixed.find((g) => g.id === key) || fixed.find((g) => known && g.id === known.id)
  if (found) return found
  const there = enabled() && overview.assessments.find((a) => a.id === id)
  if (there) return { ...addedGroup(there), offline: there.offline }
  if (known) throw new Refusal(`The ${known.called} isn't published on ${stage.name}, so there is nothing to copy. ${here.name} keeps it as it is. ${NOTHING}`)
  const keys = [...fixed.map((g) => g.id), ...overview.assessments.map((a) => a.id)]
  throw new Refusal(`There is no published assessment "${inline(key).slice(0, 100)}" on ${stage.name}. ${NOTHING} Use one of these: ${keys.join(', ')}. An assessment that is still a draft on ${stage.name} has to be published there first.`)
}

/**
 * Whether an added assessment on Stage is the one Production knows under the same key: one of the names it has or had is the
 * same on both sides. Returns { exists } or { problem }.
 */
async function identityOf (client, group, names, content) {
  const { id } = group
  const same = (a, b) => catalog.idFor(a).replace(/-assessment$/, '') === catalog.idFor(b).replace(/-assessment$/, '')
  const entry = catalog.find(id)
  const taken = catalog.sameName(content.name, id)
  if (taken) return { problem: `Production already has another assessment with this name or one that is almost the same: ${quoteName(taken.name)}, key ${taken.id}. So this one can't be copied. Rename one of the two first.` }
  const store = createStore(client, { asStored: true })
  if (!entry && await neverUsed(client, id)) return { exists: false }
  const { items } = await store.history(id, 'assessment', { limit: 50 })
  const past = await Promise.all(items.map((v) => store.getVersion(id, 'assessment', v.versionId)))
  const mine = [entry && entry.name, ...past.map((v) => v.content && v.content.name)].filter(Boolean)
  if (mine.some((name) => names.some((other) => same(name, other)))) return { exists: Boolean(entry) }
  return {
    problem: entry
      ? `Production already uses the key ${id} for something else: ${quoteName(entry.name)}. A key never changes and is never used twice, so this assessment can't be copied. Make it on Production with create_assessment instead.`
      : `The key ${id} was used on Production before, for something that was thrown away. A key is never used twice, so this assessment can't be copied. Make it on Production with create_assessment instead.`
  }
}
const quoteName = (name) => `"${inline(name)}"`

/** Promise.all that waits for the others when one fails, so that no request is still running after the reply. */
async function allOf (promises) {
  await Promise.allSettled(promises)
  return Promise.all(promises)
}

/** Reads the chosen parts on both sides and compares them. */
async function compare (context, group, { only, applyRetired } = {}) {
  const { client } = context
  const parts = group.parts.filter((p) => !only || only.includes(p.part) || p.part === 'name_and_texts')
  const known = !group.added || catalog.find(group.id)
  const stageItems = await allOf(parts.map((p) => stageClient.item(context, p)))
  const store = createStore(client, known ? {} : { asStored: true })
  const states = await Promise.all(parts.map((p) => store.getState(p.key, p.kind)))
  const owners = await Promise.all(parts.map((p) => ownerOf(store, p.kind, p.key)))
  const plans = parts.map((p, i) => planPart(p, stageItems[i], states[i], { applyRetired, owner: owners[i] }))
  let identity = { exists: true }
  if (group.added) {
    const { content, names = [] } = stageItems[0]
    if (!content) throw new Refusal(`${group.title}: this was just taken away on Stage. ${NOTHING}`)
    identity = await identityOf(client, group, [...names, content.name], content)
  }
  return { plans, identity }
}

const codeFor = (group, plans) => makeCode('stage', [FORMAT, group.id, ...plans.map((p) => p.mark)])

/* ---- comparison ---- */

const STATUS = {
  same: 'the same on both',
  copy: 'different',
  keep: 'different, but there is nothing to copy'
}
const isBare = (kind, live) => live.none || (kind === 'questions' && !live.content.questions.length)
const statusOf = ({ kind, status, item, state: { live } }) => (status === 'same' && item.none && isBare(kind, live) ? 'neither has its own' : status === 'copy' && isBare(kind, live) ? 'only on Stage' : item.none && status === 'keep' ? 'only on Production' : STATUS[status])

const notIncluded = (item, user, stage) => item.draft && `There is an open draft of this on ${stage.name}, last changed by ${by(item.draft.by, user)}, ${when(item.draft.at)}. It is NOT INCLUDED: only what is published on ${stage.name} is compared and copied.`
const inTheWay = (plan, user, here) => plan.state.draft && (alreadyIn(plan)
  ? `${here.name} already has this in an open draft, last changed by ${by(plan.state.draft.editor, user)}, ${when(plan.state.draft.updatedAt)}.`
  : `There is an open draft of this on ${here.name}, last changed by ${by(plan.state.draft.editor, user)}, ${when(plan.state.draft.updatedAt)}. It is never overwritten: it has to be published or discarded before this can be copied.`)

async function overviewText (context, overview, user) {
  const { client, stage, here } = context
  const store = createStore(client)
  const items = new Map(overview.items.map((i) => [`${i.kind}|${i.key}`, i]))
  const lineFor = async (p) => {
    const item = items.get(`${p.kind}|${p.key}`)
    if (!item) return `- ${labelOf(p)}: ${stage.name} didn't say anything about this. Compare this assessment on its own.`
    const { live, draft } = await store.getState(p.key, p.kind)
    const none = isBare(p.kind, live)
    const says = item.none
      ? none ? 'neither has its own' : `only on ${here.name}`
      : none ? `only on ${stage.name}` : stageMark(item) === liveMark(p.kind, live) ? 'the same' : 'not identical'
    return [
      `- ${labelOf(p)}: ${says}`,
      item.draft && `  Open draft on ${stage.name}, not included: last changed by ${by(item.draft.by, user)}, ${when(item.draft.at)}`,
      draft && `  Open draft on ${here.name}: last changed by ${by(draft.editor, user)}, ${when(draft.updatedAt)}`
    ].filter(Boolean).join('\n')
  }
  const groupText = async (g) => [`${inline(g.title)} (assessment: ${g.id})${g.offline ? `, taken offline on ${stage.name}` : ''}`, ...await Promise.all(g.parts.map(lineFor))].join('\n')
  const fixed = await Promise.all(fixedGroups().map(groupText))
  const added = await Promise.all(overview.assessments.map(async (a) => {
    if (catalog.find(a.id)) return groupText({ ...addedGroup(a), offline: a.offline })
    return `${inline(a.name)} assessment (assessment: ${a.id})${a.offline ? `, taken offline on ${stage.name}` : ''}\n- Only on ${stage.name}. It can be copied as a whole.`
  }))
  const mine = catalog.added().filter((a) => !overview.assessments.some((x) => x.id === a.id))
  return paragraphs(
    ...fixed, ...added,
    mine.length > 0 && `ONLY ON ${here.name.toUpperCase()} (kept as they are)\n${mine.map((a) => `- ${inline(a.called)} (${a.id})`).join('\n')}`,
    overview.unpublished.length > 0 && `STILL A DRAFT ON ${stage.name.toUpperCase()} (not included, publish them there first)\n${overview.unpublished.map((n) => `- ${inline(n)}`).join('\n')}`
  )
}

const partText = ({ stage, here }, plan, user, affects) => {
  const { item, state: { live } } = plan
  const changed = [
    !item.none && `${stage.name}: ${lastChange(item, user)}.`,
    !isBare(plan.kind, live) && `${here.name}: ${lastChange({ updatedAt: live.updatedAt, by: live.editor }, user)}.`
  ].filter(Boolean).join('\n')
  return paragraphs(
    `===== ${labelOf(plan).toUpperCase()} (part: ${plan.part}): ${statusOf(plan)} =====`,
    changed,
    [plan.status === 'copy' && affects, ...plan.say, notIncluded(item, user, stage), inTheWay(plan, user, here)].filter(Boolean).join('\n'),
    plan.text
  )
}

const showStageComparison = {
  name: 'show_stage_comparison',
  title: 'Compare Production with Stage',
  description: 'Compares what is published on Stage with what is live on Production, and changes nothing. Needs a Stage copy code: call prepare_stage_copy on Stage\'s MCP server first, which has to be connected in Copilot too. Without an assessment: a list of all assessments and parts, saying which are the same and which aren\'t. With an assessment: every difference with its texts, what would be copied, what stays, and the comparison code that copy_from_stage needs. Drafts on Stage are named but never included. Always use this before copy_from_stage and show the person the result.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  noAccess,
  inputSchema: {
    type: 'object',
    properties: {
      stage_code: stageCode,
      assessment: { type: 'string', minLength: 1, maxLength: 100, description: `Which one to compare in detail: ${assessmentText} Leave out for the list of all.` },
      comparison: { type: 'string', maxLength: 4000, description: 'Only for page 2 and later: the comparison code from the page before.' },
      page: pageArgument
    },
    additionalProperties: false
  },
  handler: guarded(async (given) => {
    const { user, args } = given
    const context = contextOf(given)
    const { stage, here } = context
    const page = args.page || 1
    const overview = await stageClient.overview(context)
    if (args.assessment === undefined) {
      const { text, label, more, problem } = pick(splitText(await overviewText(context, overview, user)), page)
      if (problem) throw new Refusal(problem)
      return paragraphs(
        `This compares what is published on ${stage.name} with what is live on ${here.name}. Nothing was changed. ${label}`.trim(),
        block('comparison', text),
        more,
        'Tell the person in plain words what isn\'t the same, and ask which assessment they want to look at. Then call show_stage_comparison with that assessment: it shows every difference. "Not identical" can also be something small that people don\'t see.'
      )
    }

    if (page > 1 && args.comparison === undefined) throw new Refusal('To read page 2 and later, pass the comparison code from the page before.')
    const group = groupOf(args.assessment, overview, context)
    const { plans, identity } = await compare(context, group)
    const code = codeFor(group, plans)
    if (args.comparison !== undefined && args.comparison.trim() !== code) {
      throw new Refusal(`${stage.name} or ${here.name} changed since that page, or the code belongs to another comparison. Nothing was changed. Start again with page 1, so that the person sees one complete comparison.`)
    }
    const store = createStore(context.client, { asStored: true })
    const affects = await Promise.all(plans.map((p) => (identity.exists ? sharedLine(store, p.kind, p.key) : '')))
    const { text, label, more, problem } = pick(splitText(plans.map((p, i) => partText(context, p, user, affects[i])).join('\n\n\n')), page)
    if (problem) throw new Refusal(problem)
    const able = plans.filter((p) => p.status === 'copy')
    const retired = plans.flatMap((p) => p.retired)
    return paragraphs(
      `This compares the ${group.id === SHARED_CONTENT ? 'content that several assessments share' : inline(group.title)}: what is published on ${stage.name} with what is live on ${here.name}. "Would" means: if it is copied and then published. Nothing was changed. ${label}`.trim(),
      identity.problem && `THIS ASSESSMENT CAN'T BE COPIED. Tell the person this first:\n${block('reason', identity.problem)}`,
      !identity.problem && !identity.exists && `This assessment isn't on ${here.name} yet. Copying it makes a draft there with the same key, ${group.id}. Nobody can start it before publish_assessment.`,
      group.offline && `It is taken offline on ${stage.name}. That isn't copied: ${here.name} decides for itself.`,
      block('comparison', text),
      more && `${more} Pass the comparison code. Read all pages before copying anything.`,
      identity.problem ? '' : able.length
        ? `What can be copied: ${able.map((p) => `${labelOf(p)} (${p.part})`).join(', ')}. Show the person the differences and ask which of these to copy. Then call copy_from_stage with their choice. It saves drafts on ${here.name}. Nothing goes live by copying.${retired.length ? ' Questions under RETIRED DIFFERENTLY are left as they are, unless the person names the ones to change; pass those keys as apply_retired.' : ''}`
        : retired.length
          ? 'Only questions under RETIRED DIFFERENTLY can be copied. If the person wants that, call copy_from_stage with the part questions and those keys as apply_retired.'
          : `There is nothing to copy. ${here.name} stays as it is.`,
      !identity.problem && (able.length || retired.length) > 0 && `Comparison code, for copy_from_stage or the next page (don't show it to the person). If the Stage copy code expires before the person has decided, get a new one; this comparison code stays good as long as nothing changes: ${code}`
    )
  })
}

/* ---- copying ---- */

/** The marks in a comparison code, by "kind~key". */
function readComparison (code, group) {
  const [format, id, ...marks] = readCode('stage', code, `This comparison code isn't complete or isn't a comparison code. ${NOTHING} Call show_stage_comparison for a new one.`)
  if (Number(format) !== FORMAT) throw new Refusal(`This comparison was made by an older version of the app. ${NOTHING} Call show_stage_comparison again.`)
  if (id !== group.id) throw new Refusal(`This comparison code belongs to another assessment (${inline(id)}). ${NOTHING} Call show_stage_comparison for ${group.id} first.`)
  return new Map(marks.map((m) => [m.split('~').slice(0, 2).join('~'), m]))
}

function checkUnchanged (plans, seen, { stage, here }) {
  const lines = plans.flatMap((p) => {
    const was = (seen.get(`${p.kind}~${p.key}`) || '').split('~')
    const now = p.mark.split('~')
    return [was[2] !== now[2] && `${labelOf(p)} on ${stage.name}`, was[3] !== now[3] && `${labelOf(p)} on ${here.name}`].filter(Boolean)
  })
  if (lines.length) throw new Refusal(`This changed since the comparison: ${lines.join('; ')}. Nothing was copied, so that nothing goes over that nobody looked at. Call show_stage_comparison again and show the person the new result.`)
}

/** Saves one part as a draft, and resolves to edit's reply. */
async function save (context, group, plan, exists) {
  const { client, user, here } = context
  const { kind, key, content } = plan
  if (kind === 'assessment' && !exists) {
    await startAssessment(client, user, key, content)
    return ''
  }
  const reply = await edit({ client, user }, {
    kind,
    assessment: key,
    keepKeys: SAME_ENVIRONMENTS,
    change (before, { live }) {
      if (liveMark(kind, live) !== plan.mark.split('~')[3]) throw new Refusal(`${labelOf(plan)} on ${here.name} changed at this moment. It was not copied. Call show_stage_comparison again.`)
      return { content, warnings: plan.warnings }
    }
  })
  if (kind === 'assessment') await catalog.refresh(client, key)
  return reply
}

const partial = ({ here }, saved, failed, rest, why) => errorResult(paragraphs(
  `Only a part was copied to ${here.name}. Tell the person this first. Nothing is live.`,
  `Saved as drafts: ${saved.map(labelOf).join(', ')}.\nNot saved: ${labelOf(failed)}.${rest.length ? `\nNot tried any more: ${rest.map(labelOf).join(', ')}.` : ''}`,
  why ? `Why:\n${why}` : 'Something went wrong while saving. It isn\'t the person\'s fault.',
  'To copy the rest, call copy_from_stage again with the same arguments and the same comparison code. What is saved already is left alone and not saved twice.'
))

const copyFromStage = {
  name: 'copy_from_stage',
  title: 'Copy from Stage to a draft on Production',
  description: 'Saves what is published on Stage as drafts on Production, for one assessment and the parts the person chose. Nothing goes live and nothing changes on Stage. Needs the comparison code from show_stage_comparison, a Stage copy code from prepare_stage_copy on Stage\'s MCP server (the one used for the comparison, or a new one when it has expired), and a clear yes from the person after they saw the comparison. Refuses when Stage or Production changed since, and when someone has an open draft of a chosen part on Production. Questions are never deleted; questions only Production has stay.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  noAccess,
  inputSchema: {
    type: 'object',
    properties: {
      stage_code: stageCode,
      assessment: { type: 'string', minLength: 1, maxLength: 100, description: `The same as in show_stage_comparison: ${assessmentText}` },
      parts: {
        type: 'array',
        minItems: 1,
        maxItems: 10,
        items: { type: 'string', enum: [EVERYTHING, ...Object.keys(LABELS)] },
        description: `What to copy, as named in the comparison. ${EVERYTHING}: every part that has something to copy. An added assessment that isn't on Production yet needs name_and_texts, or ${EVERYTHING}.`
      },
      comparison: { type: 'string', minLength: 1, maxLength: 4000, description: 'The comparison code from show_stage_comparison, exactly as it was given.' },
      apply_retired: {
        type: 'array',
        maxItems: 200,
        items: { type: 'string', minLength: 1, maxLength: 100 },
        description: 'Keys of questions listed under RETIRED DIFFERENTLY whose state on Stage the person wants on Production too: retired there means retire it here, asked there means ask it again here. Leave out unless the person named them.'
      }
    },
    required: ['assessment', 'parts', 'comparison'],
    additionalProperties: false
  },
  handler: guarded(async (given) => {
    const { client, user, args } = given
    const context = contextOf(given)
    const { stage, here } = context
    const overview = await stageClient.overview(context)
    const group = groupOf(args.assessment, overview, context)
    const seen = readComparison(args.comparison, group)
    const all = args.parts.includes(EVERYTHING)
    const strange = args.parts.filter((p) => p !== EVERYTHING && !group.parts.some((x) => x.part === p))
    if (strange.length) throw new Refusal(`${strange.join(' and ')}: there is no such part here. ${NOTHING} The parts are ${group.parts.map((p) => p.part).join(', ')}.`)

    const applyRetired = args.apply_retired || []
    const { plans, identity } = await compare(context, group, { only: all ? undefined : args.parts, applyRetired })
    if (identity.problem) throw refused([identity.problem], 'Nothing was copied')
    const chosen = plans.filter((p) => all || args.parts.includes(p.part))
    checkUnchanged(chosen, seen, context)
    const unlisted = applyRetired.filter((k) => !chosen.some((p) => p.retired.includes(k)))
    if (unlisted.length) throw new Refusal(`These keys aren't under RETIRED DIFFERENTLY in the questions to copy: ${unlisted.map((k) => inline(k)).join(', ')}. ${NOTHING}`)
    if (!identity.exists && !chosen.some((p) => p.kind === 'assessment')) {
      throw new Refusal(`This assessment isn't on ${here.name} yet, so its name and texts have to be copied too. ${NOTHING} Add name_and_texts to the parts, or use ${EVERYTHING}. Ask the person first.`)
    }

    const wanted = chosen.filter((p) => p.status === 'copy')
    const idle = chosen.filter((p) => p.status !== 'copy')
    const usual = idle.filter((p) => !p.problems.length)
    const skipped = paragraphs(
      usual.length > 0 && !all && `Not copied, because there is nothing to copy: ${usual.map(labelOf).join(', ')}.`,
      ...chosen.filter((p) => p.problems.length).map((p) => `${labelOf(p)}: ${p.status === 'copy' ? 'not everything could be copied' : 'not copied'}, because of this. Tell the person.\n${block('problems', p.problems.join('\n'))}`)
    )
    if (!wanted.length) {
      return paragraphs(
        `There is nothing to copy. Nothing was saved, and ${here.name} stays as it is.`,
        ...idle.flatMap((p) => [p.say.length > 0 && `${labelOf(p)}: ${p.say.join(' ')}`, p.problems.length > 0 && block('problems', p.problems.join('\n'))]).filter(Boolean)
      )
    }

    const ready = wanted.filter(alreadyIn)
    const todo = wanted.filter((p) => !ready.includes(p))
    const blocked = todo.filter((p) => p.state.draft)
    if (blocked.length) {
      throw new Refusal(paragraphs(
        `Nothing was copied, because someone's work on ${here.name} would be in the way:\n${blocked.map((p) => `- ${labelOf(p)}: open draft, last changed by ${by(p.state.draft.editor, user)}, ${when(p.state.draft.updatedAt)}`).join('\n')}`,
        'An open draft is never overwritten. It has to be published or discarded first. show_draft shows what is in it. Ask the person what they want, and if it is a colleague\'s work, suggest checking with them. After a discard, the same comparison code still works. After publishing, compare again.'
      ))
    }

    const saved = []
    let reply = ''
    for (const [i, plan] of todo.entries()) {
      try {
        reply = await save(context, group, plan, identity.exists)
        saved.push(plan)
      } catch (error) {
        const known = error instanceof Refusal || error instanceof ContentError
        if (!known) console.error('mcp copy from Stage failed:', plan.kind, error.name || 'Error', error.httpStatusCode || error.code || '')
        if (!saved.length) throw error
        // guarded has the words for what the engine refuses
        const told = known && await guarded(async () => { throw error })()
        return partial(context, saved, plan, todo.slice(i + 1), told && told.content[0].text)
      }
    }

    const from = `Copied from what is published on ${stage.name} to ${saved.length === 1 ? 'a draft' : 'drafts'} on ${here.name}. ${stage.name} wasn't changed, and nothing is live on ${here.name} yet.`
    const before = ready.length > 0 && `Already saved in a draft before, so left alone: ${ready.map(labelOf).join(', ')}.`
    if (saved.length === 1 && reply && !ready.length) return paragraphs(from, skipped, reply)

    const store = createStore(client)
    const lines = await Promise.all([...ready, ...saved].map(async (p) => {
      const state = await store.getState(p.key, p.kind)
      if (!state.draft) return `${labelOf(p)}: this draft was just published or discarded by someone.`
      return paragraphs(`${labelOf(p)}`, block('summary', draftSummary(p.kind, state)), await sharedLine(store, p.kind, p.key), p.warnings.length > 0 && `Good to know:\n${block('notes', p.warnings.map((w) => `- ${w}`).join('\n'))}`, codeLine(p.kind, p.key, state.draft))
    }))
    return paragraphs(
      saved.length ? from : `Everything that was chosen is in open drafts on ${here.name} already. Nothing was saved again, and nothing is live yet.`,
      saved.length > 0 && before,
      skipped,
      saved.length > 1 && `${plural(saved.length, 'draft was', 'drafts were')} saved:`,
      ...lines,
      group.added && isUnpublished(group.id)
        ? `This assessment isn't live on ${here.name}. Show the person what is in the drafts with show_draft and the page with show_page_preview. show_assessment_status says what is still missing. When nothing is missing and the person says yes, publish_assessment makes the whole assessment live at once.`
        : `Show the person each draft with show_draft${wanted.some((p) => p.kind === 'questions') ? ', and offer the page with the draft questions with show_page_preview' : ''}. Each draft is published on its own with publish_draft, only after a clear yes.`
    )
  })
}

module.exports = [showStageComparison, copyFromStage]
