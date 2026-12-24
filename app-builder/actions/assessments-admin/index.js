const crypto = require('crypto')
const assessments = require('../assessments/schema')
const responses = require('../guided-discovery/schema')
const { withDb, isNotFound, findOneOrNull, ensureIndexes } = require('../lib/db')
const questions = require('../lib/questions')
const { audiencesOf, questionSetOf, enabled: sharesQuestions } = require('../lib/question-sets')
const { askedSectionsOf } = require('../lib/asked-questions')
const { labelResult } = require('../lib/result')
const settings = require('../lib/settings')
const ai = require('../lib/ai')
const guide = require('../lib/guide')
const profileQuestions = require('../lib/profile-questions')
const answerErrors = require('../lib/answer-errors')
const features = require('../lib/features')
const catalog = require('../lib/assessment-catalog')
const access = require('../lib/access')
const { shownQuestions } = require('../lib/versions-current')
const content = require('./content')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
const reply = (statusCode, body) => ({ statusCode, headers, body })

const MAX_LIMIT = 500

// An assessment people added is known only once the database was read: first its form is checked, then whether it exists.
const mayExist = (key) => assessments.ADMIN_ASSESSMENT_IDS.includes(key) || Boolean(catalog.partsOf(key))
const invalidAssessment = () => reply(400, { ok: false, error: 'invalid assessment' })
// The reply for an added assessment that isn't there, or null. While they can't be read, that says nothing about this one.
function missing (key) {
  if (!catalog.partsOf(key) || catalog.addedOf(key)) return null
  return catalog.unreadable() ? reply(500, { ok: false, error: catalog.TRY_LATER }) : invalidAssessment()
}
// opens the database with every added assessment known
const withAll = (params, fn) => catalog.withAssessments(params, fn, { all: true })

// Datasets the viewer can read: profiles (the initial form) and responses (the answers). Both
// carry `assessment` and use the same status values. 'guided-discovery' is the old name for responses.
const RESPONSES = { collection: responses.COLLECTION, idField: 'responseId', statuses: responses.STATUSES }
const DATASETS = {
  assessments: { collection: assessments.COLLECTION, idField: 'submissionId', statuses: assessments.STATUSES },
  responses: RESPONSES,
  'guided-discovery': RESPONSES
}

// Admin read API for the submissions viewer. Contains PII, so the action is deployed with
// `require-adobe-auth: true`: the gateway only lets through a valid Adobe IMS user token that
// belongs to this project's org (sent as Authorization + x-gw-ims-org-id by the UI).
//   GET ?dataset=assessments|responses &status=started|in_progress|completed &limit=1..500 &skip=0
//   -> { ok, dataset, total, count, items } newest first
//        &assessment=self-guided filters either dataset
//        profiles (dataset=assessments) carry `run`: their latest linked response's
//        { responseId, status, answered, totalQuestions, completedSections, totalSections, updatedAt },
//        or null if none (answered = bank questions with at least one value; retired questions count only when answered)
//   POST {op:'delete', dataset, id} -> { ok, deleted: 1 } permanently removes one record (404 if absent)
//   POST {op:'delete', dataset, ids:[...]} -> { ok, deleted, notFound } removes up to 100 records
//        deleting profiles (dataset assessments) also deletes their LLM log entries -> + { analysesDeleted,
//        analysesRunning? } (queued/running ones are skipped and listed); their responses are kept
//        (legacy body {op:'delete', submissionId} deletes from assessments)
//   GET ?dataset=questions&assessment=self-guided -> { ok, items } the question bank, in page order
//   GET ?dataset=profile-answers&submissionId=... -> { ok, submission, runs } the initial form (profile,
//        consent, source; null if the profile is gone) and every response linked to that profile,
//        each laid out against the whole question bank (answered or not), newest first, with its
//        attendees ([{firstName,lastName,email,role}]) when the session listed any
//   GET ?dataset=settings &assessment= -> { ok, ai: {provider, hasKey, keyHint, updatedAt, updatedBy}, prompts,
//        assessment, skill, template, inUse: { skill, template } }
//        the API key is never returned, only whether one is saved and its last 4 characters.
//        skill/template are the ones saved for `assessment` (key 'skill:<id>'), or without it the shared CJA ones
//        (key 'skill'); inUse names the keys a wrap-up of that assessment uses now (CJA assessments fall back to
//        the shared ones, others never do), null when none. An assessment not in ADMIN_ASSESSMENT_IDS -> 400
//   POST {op:'settings-save', ai:{apiKey} | {clearKey:true}, editor?} -> { ok, ai }
//        stores the key encrypted with the public key; this action cannot decrypt it
//   POST {op:'skill-save', assessment?, skill:{name, text, files?}, editor?} -> { ok, assessment, skill } the wrap-up
//        skill (system prompt for the guide generated when a user finishes the assessment); GET settings returns it
//   POST {op:'template-save', assessment?, template:{text} | clear:true, editor?} -> { ok, assessment, template }
//   POST {op:'template-preview', template:{text}} -> { ok, html, fields } fills it with placeholder text
//   GET ?dataset=llm-log &status= &trigger=manual|wrapup &limit= &skip= -> { ok, total, items } every LLM query,
//        newest first, without the long input/output; &analysisId=... -> { ok, entry } one in full
//   GET ?dataset=ai-analyses&responseId=... -> { ok, analyses } AI replies for one response, newest first
//   POST {op:'ai-send', responseId, editor?} -> 201 { ok, analysis } sends a completed response
//        using the shared prompt, skill/resources and template used by Finish & Wrap Up; poll the
//        list until status is done/failed
//   POST {op:'prompt-save', prompt:{promptId?, name, text}, editor?} -> { ok, prompt, created }
//   POST {op:'prompt-delete', promptId} -> { ok, deleted }
//   POST {op:'llm-rerun', analysisId, editor?} -> 201 { ok, analysis } sends that query again as a new entry
//        (a wrap-up uses the shared prompt, skill and template as saved now); 409 while running
//   POST {op:'llm-delete', analysisId} -> { ok, deleted } removes one LLM log entry (wrap-up or admin query), by id only;
//        409 while it is queued or running. Deleting a wrap-up lets that response be wrapped up again.
//   GET ?dataset=answer-errors &assessment= &op=start|save|answer &responseId= &limit=1..200 &skip=
//        -> { ok, total, items } answers the public API rejected (400), newest first; owner names are masked
//   POST {op:'answer-error-delete', errorId} -> { ok, deleted:1 } removes one, by id only
//   GET ?dataset=mcp-access -> { ok, people: [{ email, addedAt, addedBy, hasSignedIn }], source: 'initial'|'saved' }
//        who may manage content through the MCP server (lib/access.js); 'initial' = no list saved yet, so the one in
//        environments.json is used. 404 for an org without the content-mcp feature
//   POST {op:'mcp-access-save', add:{email} | remove:{email}, editor?} -> { ok, people, source } one change per call;
//        400 { errors: { email } } for an invalid or duplicate email, someone not listed, or the last person
//   GET ?dataset=assessment-catalog -> { ok, assessments: [{ id, name, fullName, questions, audiences: [{ id, type, title }],
//        added, published, offline, guideOutput }] } every assessment there is, the ones people added through the MCP
//        server (lib/assessment-catalog.js) last. Their audiences' keys can be used wherever `assessment` is one. They have no
//        score, so `result` and the scoring columns are left out of what is returned about them. unreadable: true
//        when they couldn't be read. 404 for an org that can't have them
//   GET ?dataset=answers-export&assessment=self-guided -> { ok, columns, rows } for the CSV export:
//        columns = every bank question in page order; rows = { submissionId: latest run's status,
//        result and answers as text } for every profile with a linked response
//   POST {op:'question-save', assessment, question:{questionId, section, sectionTitle, title, help,
//         type, required, options:[{key, label}]}, editor?} -> { ok, question, created }
//        creates a question, or updates one with question.update:true; keys are fixed once saved
//        (see lib/questions.js)
//
// Drafts and history (lib/versions.js, collection content_versions), only for an org with the content-mcp feature, else 404.
// There, question-save, skill-save, template-save, prompt-save and prompt-delete also record a version; they can then
// reply 409 (someone else is changing or changed the same content) or 500 (not saved, the content was put back) with
// { error, code, details }. kind = questions|skill|template|prompt. assessment is required for questions, left out for the
// shared skill and template, and ignored for the prompt (every assessment uses the same one: shared: true).
//   GET ?dataset=content-history &assessment= &kind= &limit=1..100 &offset=
//        -> { ok, assessment, kind, shared, items, nextOffset } versions, failed publishes and discarded drafts, newest
//        first, without their content: { versionId, version, status, source, editor, note, summary, recordedAt, ... }
//   GET ?dataset=content-history &assessment= &kind= &version=<number or versionId>
//        -> { ok, version (with content, or contentTooLarge), changes (from the version before it), diff (what restoring it
//        would change now), warnings, live: { version, hash } }; live.version is null when the live content was changed
//        outside the store since. In a reply near 1 MB, changes and diffs are cut short: truncated: true, summary is complete
//   GET ?dataset=content-draft &assessment= &kind= -> { ok, assessment, kind, shared, live, draft, publishing, diff,
//        comparedWith, conflict, warnings, liveChanges, sharedHash }; draft is null when there is none. sharedHash is the hash
//        of the shared skill or template in use now, else null. A draft that began as a copy of the shared one has
//        baseSharedHash, and sharedChanged: true when the shared one is different now
//   POST {op:'content-publish', assessment, kind, versionId, revision, note?, overwrite?:{version, hash}, seenShared?, editor?}
//        -> { ok, version, diff, warnings } makes that draft live. 409 when the draft or the live content changed; for the
//        live content, details has { liveVersion, liveHash, diff }: send them as overwrite to publish anyway.
//        seenShared is the sharedHash seen with the draft: 409 with details { reason: 'shared_changed', sharedHash } when the
//        shared one is different now; without it that isn't checked. 400 with errors.seenShared when it isn't a hash
//   POST {op:'content-discard', assessment, kind, versionId, revision, editor?} -> { ok, discarded }
//   POST {op:'content-restore', assessment, kind, version, note?, seen?:{version, hash}, editor?}
//        -> { ok, version, diff, warnings } publishes an earlier version again as a new one. Questions added since are
//        retired and options added since are kept. 409 when the live content is no longer `seen`: send `live` from the GET as
//        it is, also when its version is null (the hash is then what counts)
async function main (params) {
  if (params.op === 'question-save' || params.dataset === 'questions') return questionBank(params)
  if (params.op === 'profile-question-save' || params.dataset === 'profile-questions') return profileQuestionBank(params)
  if (params.dataset === 'profile-answers') return profileAnswers(params)
  if (params.dataset === 'ai-analyses' || params.op === 'ai-send') return aiAnalyses(params)
  if (params.dataset === 'answers-export') return answersExport(params)
  if (params.dataset === 'assessment-catalog') return assessmentCatalog(params)
  if (params.dataset === 'llm-log') return llmLog(params)
  if (params.op === 'llm-delete') return llmDelete(params)
  if (params.op === 'llm-rerun') return llmRerun(params)
  if (params.dataset === 'answer-errors') return answerErrorList(params)
  if (params.op === 'answer-error-delete') return answerErrorDelete(params)
  if (content.isContentRequest(params)) return content.contentHistory(params, editorOf(params))
  if (params.dataset === 'mcp-access' || params.op === 'mcp-access-save') return mcpAccess(params)
  if (params.dataset === 'settings' || ['settings-save', 'prompt-save', 'prompt-delete', 'skill-save', 'template-save', 'template-preview'].includes(params.op)) return appSettings(params)
  const dataset = params.dataset || 'assessments'
  const ds = typeof dataset === 'string' && Object.hasOwn(DATASETS, dataset) ? DATASETS[dataset] : null
  if (!ds) return reply(400, { ok: false, error: 'invalid dataset' })
  const method = (params.__ow_method || 'get').toLowerCase()
  if (method === 'post') return run(params, ds, (col, client) => remove(col, ds, params, client))
  if (method !== 'get') return reply(405, { ok: false, error: 'method not allowed' })

  const filter = {}
  if (params.status) {
    if (!ds.statuses.includes(params.status)) return reply(400, { ok: false, error: 'invalid status' })
    filter.status = params.status
  }
  if (params.assessment) {
    if (!mayExist(params.assessment)) return invalidAssessment()
    filter.assessment = params.assessment
  }
  const limit = Math.min(Math.max(parseInt(params.limit, 10) || 200, 1), MAX_LIMIT)
  const skip = Math.max(parseInt(params.skip, 10) || 0, 0)

  return run(params, ds, async (col, client) => {
    const gone = missing(params.assessment)
    if (gone) return gone
    const total = await col.countDocuments(filter)
    const items = total
      ? await col.find(filter).sort('createdAt', -1).skip(skip).limit(limit).toArray()
      : []
    if (ds === RESPONSES) await attachProfiles(client, items)
    if (ds === DATASETS.assessments) await attachRuns(client, items)
    return reply(200, { ok: true, dataset, total, count: items.length, items })
  })
}

// Responses only reference the profile (submissionId, captured by the assessment's initial form);
// attach it so the viewer can show whose answers they are.
async function attachProfiles (client, items) {
  const ids = [...new Set(items.map((i) => i.submissionId).filter(Boolean))]
  if (!ids.length) return
  const profiles = await client.collection(assessments.COLLECTION)
    .find({ submissionId: { $in: ids } }).limit(ids.length).toArray()
  const byId = new Map(profiles.map((l) => [l.submissionId, l.profile]))
  items.forEach((i) => {
    if (byId.has(i.submissionId)) i.profile = byId.get(i.submissionId)
  })
}

// Whether an analysis of this response is queued or running. A list can miss one that was just queued, so that is asked
// for as well: first without old ones, because one that got stuck counts as failed and could be found instead. The
// second time is for a database that can't compare times.
async function isRunning (col, responseId) {
  const listed = await col.find({ responseId, status: { $in: ['queued', 'running'] } }).limit(10).toArray()
  const running = (d) => Boolean(d) && ['queued', 'running'].includes(ai.publicAnalysis(d).status)
  for (const d of listed.filter(running)) if (running(await findOneOrNull(col, { analysisId: d.analysisId }))) return true
  const recent = { createdAt: { $gte: new Date(Date.now() - ai.STALE_MS).toISOString() } }
  for (const status of ['queued', 'running']) {
    const found = await findOneOrNull(col, { responseId, status, ...recent }).catch((e) => {
      console.error('could not look for recent analyses only:', e.name, e.httpStatusCode, e.message)
      return null
    })
    if (running(found) || running(await findOneOrNull(col, { responseId, status }))) return true
  }
  return false
}

// AI analyses of one response: list them, or queue a new one and start the ai-analysis action.
async function aiAnalyses (params) {
  const method = (params.__ow_method || 'get').toLowerCase()
  const responseId = String(params.responseId || '')
  if (!UUID_RE.test(responseId)) return reply(400, { ok: false, error: 'invalid responseId' })
  try {
    return await withAll(params, async (client) => {
      const col = client.collection(ai.ANALYSES_COLLECTION)
      await ensureIndexes(col, ai.ANALYSES_INDEXES)
      if (method === 'get') {
        const list = await col.find({ responseId }).limit(100).toArray()
        list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        return reply(200, { ok: true, responseId, analyses: list.map((d) => ai.publicAnalysis(d)) })
      }
      if (method !== 'post') return reply(405, { ok: false, error: 'method not allowed' })

      const response = await findOneOrNull(client.collection(responses.COLLECTION), { responseId })
      if (!response) return reply(404, { ok: false, error: 'not found' })
      if (response.status !== 'completed') return reply(400, { ok: false, error: 'only completed assessments can be sent to AI' })
      const saved = await findOneOrNull(client.collection(settings.SETTINGS_COLLECTION), { key: settings.AI_KEY })
      if (!settings.hasKey(saved)) return reply(400, { ok: false, error: 'no API key is saved; add one on the Settings page' })
      const configuration = await guide.loadConfiguration(client, response.assessment)
      if (!configuration.skill || !configuration.skill.text) return reply(400, { ok: false, error: `no wrap-up skill is configured for ${response.assessment || 'this assessment'}` })
      if (await isRunning(col, responseId)) return reply(409, { ok: false, error: 'an analysis of this assessment is already running' })

      const profile = response.submissionId
        ? await findOneOrNull(client.collection(assessments.COLLECTION), { submissionId: response.submissionId })
        : null
      const request = guide.prepare({
        assessment: response.assessment,
        response,
        profile: profile && profile.profile,
        sections: await askedSectionsOf(client, response),
        ...configuration
      })
      const now = new Date().toISOString()
      const doc = {
        analysisId: crypto.randomUUID(),
        responseId,
        submissionId: response.submissionId || null,
        assessment: response.assessment,
        trigger: 'manual',
        model: ai.MODEL,
        ...request,
        status: 'queued',
        createdAt: now,
        createdBy: editorOf(params)
      }
      await col.insertOne(doc)
      try {
        await require('openwhisk')().actions.invoke({ name: 'marketingprototype/ai-analysis', blocking: false, params: { analysisId: doc.analysisId } })
      } catch (e) {
        console.error('assessments-admin could not start ai-analysis:', e.name, e.message)
        await col.updateOne({ analysisId: doc.analysisId }, { $set: { status: 'failed', error: 'The analysis could not be started.', finishedAt: new Date().toISOString() } })
        return reply(500, { ok: false, error: 'the analysis could not be started' })
      }
      console.log('assessments-admin queued AI analysis', doc.analysisId, 'for', responseId)
      return reply(201, { ok: true, analysis: ai.publicAnalysis(doc) })
    })
  } catch (e) {
    console.error('assessments-admin ai-analyses failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Sends an earlier LLM query again as a new entry: the same assessment text, and for a wrap-up the wrap-up skill
// as it is saved now (so an edited skill can be tried on the same answers); an admin query repeats its saved
// prompt text. The old entry is kept. A new finished wrap-up is what the user's page receives next.
//   POST {op:'llm-rerun', analysisId, editor?} -> 201 { ok, analysis }
async function llmRerun (params) {
  if ((params.__ow_method || 'get').toLowerCase() !== 'post') return reply(405, { ok: false, error: 'method not allowed' })
  const analysisId = String(params.analysisId || '')
  if (!UUID_RE.test(analysisId)) return reply(400, { ok: false, error: 'invalid analysisId' })
  try {
    return await withAll(params, async (client) => {
      const col = client.collection(ai.ANALYSES_COLLECTION)
      await ensureIndexes(col, ai.ANALYSES_INDEXES)
      const old = await findOneOrNull(col, { analysisId })
      if (!old) return reply(404, { ok: false, error: 'not found' })
      if (!old.input || !old.promptText) return reply(400, { ok: false, error: 'this query has nothing to send again' })
      const store = client.collection(settings.SETTINGS_COLLECTION)
      if (!settings.hasKey(await findOneOrNull(store, { key: settings.AI_KEY }))) return reply(400, { ok: false, error: 'no API key is saved; add one on the Settings page' })
      if (await isRunning(col, old.responseId)) return reply(409, { ok: false, error: 'a query for this assessment is already running' })

      let systemText = old.systemText
      let templateText = old.templateText || null
      let skillName = old.skillName || ''
      let promptId = old.promptId
      let promptName = old.promptName
      let promptText = old.promptText
      if (old.trigger === 'wrapup') {
        const configuration = await guide.loadConfiguration(client, old.assessment)
        if (!configuration.skill || !configuration.skill.text) return reply(400, { ok: false, error: `no wrap-up skill is configured for ${old.assessment || 'this assessment'}` })
        systemText = settings.skillSystemText(configuration.skill) +
          (configuration.template && configuration.template.text ? require('../lib/template').outputInstructions(configuration.template.text, { scored: !catalog.partsOf(old.assessment) }) : '')
        skillName = configuration.skill.name || ''
        templateText = configuration.template && configuration.template.text ? configuration.template.text : null
        promptId = configuration.prompt && configuration.prompt.promptId
        promptName = configuration.prompt && configuration.prompt.name ? configuration.prompt.name : 'Wrap-up guide'
        promptText = configuration.prompt && configuration.prompt.text ? configuration.prompt.text : guide.defaultPrompt(old.assessment)
      }
      // A template is filled with facts computed again from the stored response and profile, so a run made before
      // a new fact existed (e.g. the contact name) still gets it. Without the response, the old facts are kept.
      let computed = old.computed || {}
      if (templateText) {
        const response = await findOneOrNull(client.collection(responses.COLLECTION), { responseId: old.responseId })
        if (response) {
          const submissionId = response.submissionId || old.submissionId
          const profile = submissionId ? await findOneOrNull(client.collection(assessments.COLLECTION), { submissionId }) : null
          computed = ai.computedFacts({ assessment: response.assessment, response, profile: profile && profile.profile })
        }
      }
      const doc = {
        analysisId: crypto.randomUUID(),
        responseId: old.responseId,
        submissionId: old.submissionId || null,
        assessment: old.assessment,
        trigger: old.trigger || 'manual',
        ...(promptId ? { promptId } : {}),
        promptName,
        promptText,
        ...(systemText ? { systemText } : {}),
        skillName,
        rerunOf: old.analysisId,
        ...(templateText ? { templateText, computed } : {}),
        model: ai.MODEL,
        input: old.input,
        status: 'queued',
        createdAt: new Date().toISOString(),
        createdBy: editorOf(params)
      }
      await col.insertOne(doc)
      try {
        await require('openwhisk')().actions.invoke({ name: 'marketingprototype/ai-analysis', blocking: false, params: { analysisId: doc.analysisId } })
      } catch (e) {
        console.error('assessments-admin could not start ai-analysis:', e.name, e.message)
        await col.updateOne({ analysisId: doc.analysisId }, { $set: { status: 'failed', error: 'The analysis could not be started.', finishedAt: new Date().toISOString() } })
        return reply(500, { ok: false, error: 'the analysis could not be started' })
      }
      console.log('assessments-admin re-ran LLM query', old.analysisId, 'as', doc.analysisId)
      return reply(201, { ok: true, analysis: ai.publicAnalysis(doc) })
    })
  } catch (e) {
    console.error('assessments-admin llm-rerun failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Facts shown in a template preview (a real wrap-up computes them from the scoring rules)
const SAMPLE_COMPUTED = {
  company: 'XYZ Company', contactName: 'Jordan Lee', email: 'jordan.lee@xyzcompany.com',
  contactLine: 'Jordan Lee | jordan.lee@xyzcompany.com', date: 'January 1, 2027', readinessPct: 62, band: 'Building your case',
  engagement: { label: 'Standard', title: 'Standard engagement', duration: '6 weeks' },
  capabilities: [{ label: 'Connected Data', description: 'Sample description' }, { label: 'Journey Mapping', description: 'Sample description' }],
  capabilityCount: 2,
  attendees: ['Jordan Lee, Director of Analytics', 'Sam Patel, Analytics engineer', 'Ana Diaz, Marketing operations']
}
const { readinessPct, band, engagement, capabilities, capabilityCount, ...WITHOUT_SCORE } = SAMPLE_COMPUTED

// Deletes one LLM log entry (e.g. a wrap-up) by its explicit analysisId. Never by filter. A query that is
// still queued or running is refused so its result is not written to a missing record.
//   POST {op:'llm-delete', analysisId} -> { ok, deleted:1 }
async function llmDelete (params) {
  if ((params.__ow_method || 'get').toLowerCase() !== 'post') return reply(405, { ok: false, error: 'method not allowed' })
  const analysisId = String(params.analysisId || '')
  if (!UUID_RE.test(analysisId)) return reply(400, { ok: false, error: 'invalid analysisId' })
  try {
    return await withDb(params, async (client) => {
      const col = client.collection(ai.ANALYSES_COLLECTION)
      const doc = await findOneOrNull(col, { analysisId })
      if (!doc) return reply(404, { ok: false, error: 'not found' })
      const status = ai.publicAnalysis(doc).status
      if (status === 'queued' || status === 'running') return reply(409, { ok: false, error: 'this query is still running' })
      const res = await col.deleteOne({ analysisId })
      if (!res || !res.deletedCount) return reply(404, { ok: false, error: 'not found' })
      console.log('assessments-admin deleted LLM log entry', analysisId, doc.trigger || '')
      return reply(200, { ok: true, deleted: 1 })
    })
  } catch (e) {
    console.error('assessments-admin llm-delete failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// LLM log: every query sent to the model (admin "Send to AI" and the wrap-up on the public page),
// newest first. The list leaves out the long input and output; ?analysisId=... returns one in full.
async function llmLog (params) {
  if ((params.__ow_method || 'get').toLowerCase() !== 'get') return reply(405, { ok: false, error: 'method not allowed' })
  const filter = {}
  if (params.analysisId) {
    if (!UUID_RE.test(String(params.analysisId))) return reply(400, { ok: false, error: 'invalid analysisId' })
    filter.analysisId = params.analysisId
  }
  if (params.status) {
    if (!ai.STATUSES.includes(params.status)) return reply(400, { ok: false, error: 'invalid status' })
    filter.status = params.status
  }
  if (params.trigger) {
    if (!ai.TRIGGERS.includes(params.trigger)) return reply(400, { ok: false, error: 'invalid trigger' })
    filter.trigger = params.trigger
  }
  const limit = Math.min(Math.max(parseInt(params.limit, 10) || 100, 1), 200)
  const skip = Math.max(parseInt(params.skip, 10) || 0, 0)
  try {
    return await withDb(params, async (client) => {
      const col = client.collection(ai.ANALYSES_COLLECTION)
      await ensureIndexes(col, ai.ANALYSES_INDEXES)
      if (params.analysisId) {
        const d = await findOneOrNull(col, filter)
        if (!d) return reply(404, { ok: false, error: 'not found' })
        return reply(200, { ok: true, entry: { ...ai.publicAnalysis(d), systemText: d.systemText || '', promptText: d.promptText || '', rawOutput: d.rawOutput || '' } })
      }
      const total = await col.countDocuments(filter)
      const docs = total ? await col.find(filter).sort('createdAt', -1).skip(skip).limit(limit).toArray() : []
      const items = docs.map((d) => {
        const { input, output, ...rest } = ai.publicAnalysis(d)
        return { ...rest, inputChars: (input || '').length, outputChars: (output || '').length, submissionId: d.submissionId || null }
      })
      return reply(200, { ok: true, dataset: 'llm-log', total, count: items.length, items })
    })
  } catch (e) {
    console.error('assessments-admin llm-log failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Answers the public API rejected (see lib/answer-errors.js), newest first.
async function answerErrorList (params) {
  if ((params.__ow_method || 'get').toLowerCase() !== 'get') return reply(405, { ok: false, error: 'method not allowed' })
  const filter = {}
  if (params.assessment) filter.assessment = String(params.assessment).slice(0, 64)
  if (params.op) {
    if (!answerErrors.OPS.includes(params.op)) return reply(400, { ok: false, error: 'invalid op' })
    filter.op = params.op
  }
  if (params.responseId) {
    if (!UUID_RE.test(String(params.responseId))) return reply(400, { ok: false, error: 'invalid responseId' })
    filter.responseId = params.responseId
  }
  const limit = Math.min(Math.max(parseInt(params.limit, 10) || 100, 1), 200)
  const skip = Math.max(parseInt(params.skip, 10) || 0, 0)
  try {
    return await withDb(params, async (client) => {
      const col = client.collection(answerErrors.COLLECTION)
      await ensureIndexes(col, answerErrors.INDEXES)
      const total = await col.countDocuments(filter)
      const docs = total ? await col.find(filter).sort('createdAt', -1).skip(skip).limit(limit).toArray() : []
      const items = docs.map(({ _id, ...d }) => d)
      return reply(200, { ok: true, dataset: 'answer-errors', total, count: items.length, items })
    })
  } catch (e) {
    console.error('assessments-admin answer-errors failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Deletes one recorded rejection by its explicit errorId. Never by filter.
//   POST {op:'answer-error-delete', errorId} -> { ok, deleted:1 }
async function answerErrorDelete (params) {
  if ((params.__ow_method || 'get').toLowerCase() !== 'post') return reply(405, { ok: false, error: 'method not allowed' })
  const errorId = String(params.errorId || '')
  if (!UUID_RE.test(errorId)) return reply(400, { ok: false, error: 'invalid errorId' })
  try {
    return await withDb(params, async (client) => {
      const res = await client.collection(answerErrors.COLLECTION).deleteOne({ errorId })
      if (!res || !res.deletedCount) return reply(404, { ok: false, error: 'not found' })
      return reply(200, { ok: true, deleted: 1 })
    })
  } catch (e) {
    if (isNotFound(e)) return reply(404, { ok: false, error: 'not found' })
    console.error('assessments-admin answer-error-delete failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Each profile's latest linked response (by last save), so the viewer can show who is still in
// the middle of the assessment.
async function attachRuns (client, items) {
  const ids = items.map((i) => i.submissionId).filter(Boolean)
  if (!ids.length) return
  const runs = await client.collection(responses.COLLECTION).find({ submissionId: { $in: ids } }).limit(5000).toArray()
  const latest = new Map()
  for (const r of runs) {
    const prev = latest.get(r.submissionId)
    if (!prev || String(r.updatedAt || r.createdAt) > String(prev.updatedAt || prev.createdAt)) latest.set(r.submissionId, r)
  }
  for (const i of items) {
    const r = latest.get(i.submissionId)
    if (!r) { i.run = null; continue }
    const bank = await askedSectionsOf(client, r)
    let answered = 0
    let totalQuestions = 0
    let totalSections = 0
    const completed = (r.progress || {}).completed || []
    for (const [sectionId, { data }] of bank) {
      const given = ((r.sections || {})[sectionId] || {}).answers || {}
      const isAnswered = (q) => (given[q.id] || []).length > 0
      // a retired question counts only for someone who answered it before
      const asked = data.questions.filter((q) => !q.retired || isAnswered(q))
      if (asked.length || completed.includes(sectionId)) totalSections += 1
      totalQuestions += asked.length
      answered += asked.filter(isAnswered).length
    }
    i.run = {
      responseId: r.responseId,
      status: r.status,
      answered,
      totalQuestions,
      completedSections: completed.length,
      totalSections,
      updatedAt: r.updatedAt || r.createdAt
    }
  }
}

// The question bank: list in page order, or create/update one question.
async function questionBank (params) {
  const key = params.assessment || assessments.DEFAULT_ASSESSMENT
  if (!mayExist(key)) return invalidAssessment()
  const assessment = questionSetOf(key)
  const method = (params.__ow_method || 'get').toLowerCase()
  try {
    return await withAll(params, async (client) => {
      const gone = missing(key)
      if (gone) return gone
      const col = client.collection(questions.COLLECTION)
      await ensureIndexes(col, questions.INDEXES)
      if (method === 'get') {
        // the form saves what this shows, so after a publish or a restore it must not be a moment old
        const items = content.enabled()
          ? await shownQuestions(client, assessment)
          : await col.find({ assessment }).limit(1000).toArray()
        items.sort((a, b) => (a.sectionOrder - b.sectionOrder) || (a.order - b.order))
        const audiences = audiencesOf(assessment)
        return reply(200, { ok: true, dataset: 'questions', total: items.length, count: items.length, items, ...(audiences.length > 1 && { audiences }) })
      }
      if (method !== 'post' || params.op !== 'question-save') return reply(400, { ok: false, error: 'op must be question-save' })
      if (content.enabled()) return content.saveQuestion(client, assessment, params.question || {}, editorOf(params))
      return saveQuestion(col, assessment, params)
    })
  } catch (e) {
    console.error('assessments-admin questions failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// The RFI intake definitions are stored for admin reference and editing only; the public form
// remains its own static copy.
async function profileQuestionBank (params) {
  const method = (params.__ow_method || 'get').toLowerCase()
  if (method !== 'get' && method !== 'post') return reply(405, { ok: false, error: 'method not allowed' })
  if (method === 'post' && params.op !== 'profile-question-save') {
    return reply(400, { ok: false, error: 'op must be profile-question-save' })
  }
  try {
    return await withDb(params, async (client) => {
      const col = client.collection(profileQuestions.COLLECTION)
      await ensureIndexes(col, profileQuestions.INDEXES)
      await profileQuestions.seedMissing(col)
      if (method === 'get') {
        // a list can be a moment old, and the form saves what this shows; there are only a few, with fixed ids
        const list = await col.find({}).limit(100).toArray()
        const ids = [...new Set([...profileQuestions.defaults(), ...list].map((q) => q.questionId))]
        const items = (await Promise.all(ids.map((questionId) => findOneOrNull(col, { questionId })))).filter(Boolean)
        items.sort((a, b) => a.order - b.order)
        return reply(200, {
          ok: true,
          dataset: 'profile-questions',
          total: items.length,
          count: items.length,
          items: items.map(profileQuestions.publicQuestion)
        })
      }
      return saveProfileQuestion(col, params)
    })
  } catch (e) {
    console.error('assessments-admin profile questions failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

async function saveProfileQuestion (col, params) {
  const input = params.question || {}
  const key = String(input.questionId || '').trim()
  const existing = key ? await findOneOrNull(col, { questionId: key }) : null
  if (input.update !== true || !existing) {
    return reply(input.update === true ? 404 : 400, {
      ok: false,
      errors: { questionId: input.update === true ? 'not found' : 'RFI fields cannot be added here' }
    })
  }
  const now = new Date().toISOString()
  const { doc, errors } = profileQuestions.validateEdit(input, existing, now, editorOf(params))
  if (Object.keys(errors).length) return reply(400, { ok: false, errors })
  await col.updateOne({ questionId: key }, { $set: doc })
  const saved = await findOneOrNull(col, { questionId: key })
  console.log('assessments-admin updated RFI question', key)
  return reply(200, { ok: true, created: false, question: profileQuestions.publicQuestion(saved) })
}

// The answers behind one profile: its linked responses, each as a full question-by-question sheet.
async function profileAnswers (params) {
  if (!UUID_RE.test(params.submissionId || '')) return reply(400, { ok: false, error: 'invalid submissionId' })
  try {
    return await withAll(params, async (client) => {
      const runs = await client.collection(responses.COLLECTION)
        .find({ submissionId: params.submissionId }).limit(50).toArray()
      runs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      const banks = new Map()
      const out = []
      for (const r of runs) {
        if (!banks.has(r.assessment)) banks.set(r.assessment, await questions.sectionsOf(client, r.assessment))
        out.push({
          responseId: r.responseId,
          assessment: r.assessment,
          ...(r.view ? { view: r.view } : {}),
          status: r.status,
          progress: r.progress || { completed: [] },
          ...(catalog.partsOf(r.assessment) ? {} : { result: labelResult(r.assessment, r.result, banks.get(r.assessment)) }),
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          completedAt: r.completedAt || null,
          ...(Array.isArray(r.attendees) && r.attendees.length ? { attendees: r.attendees } : {}),
          sections: questions.answerSheet(await askedSectionsOf(client, r), r.sections)
        })
      }
      // the initial form (profile, consent, source) as stored, without internal fields
      const doc = await findOneOrNull(client.collection(assessments.COLLECTION), { submissionId: params.submissionId })
      const submission = doc ? (({ _id, client: ua, ...rest }) => rest)(doc) : null
      return reply(200, { ok: true, submissionId: params.submissionId, submission, count: out.length, runs: out })
    })
  } catch (e) {
    console.error('assessments-admin profile-answers failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Answers for the profile list's CSV export: one entry per profile, from its latest linked run.
async function answersExport (params) {
  const assessment = params.assessment || assessments.DEFAULT_ASSESSMENT
  if (!mayExist(assessment)) return invalidAssessment()
  try {
    return await withAll(params, async (client) => {
      const gone = missing(assessment)
      if (gone) return gone
      const hasScore = !catalog.partsOf(assessment)
      const bank = await questions.sectionsOf(client, assessment)
      const columns = [...bank.values()].flatMap(({ data }) => data.questions.map((q) => ({
        key: `${data.sectionId}.${q.id}`, section: data.sectionId, sectionTitle: data.eyebrow || data.sectionId, question: q.id, text: q.title || q.id
      })))
      // capability names: options that stand for a capability (e.g. the AI-readiness picks) carry them
      const capabilityNames = {}
      for (const { data } of bank.values()) {
        for (const q of data.questions) {
          for (const o of q.options || []) {
            if (Array.isArray(o.capabilities) && o.capabilities.length === 1 && o.capabilities[0] === o.id) capabilityNames[o.id] = o.label
          }
        }
      }
      const runs = await client.collection(responses.COLLECTION)
        .find({ assessment, submissionId: { $ne: null } }).limit(5000).toArray()
      runs.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      const rows = {}
      for (const r of runs) {
        if (!r.submissionId) continue
        if (rows[r.submissionId]) { rows[r.submissionId].runs += 1; continue }
        const answers = {}
        for (const s of questions.answerSheet(bank, r.sections)) {
          for (const q of s.questions) {
            const key = `${s.section}.${q.question}`
            if (q.values.length) answers[key] = q.values.map(questions.valueText).join('; ')
            // an answer from the time an audience had its own questions, to one that isn't in the shared set
            if (s.unknown && q.values.length && sharesQuestions() && !columns.some((c) => c.key === key)) {
              columns.push({ key, section: s.section, sectionTitle: s.title, question: q.question, text: `${q.question} (not in the current questions)` })
            }
          }
        }
        const res = r.result || {}
        rows[r.submissionId] = {
          runs: 1,
          status: r.status,
          startedAt: r.createdAt,
          updatedAt: r.updatedAt,
          completedAt: r.completedAt || null,
          completedSections: ((r.progress || {}).completed || []).length,
          ...(hasScore && {
            readinessPct: typeof res.readinessPct === 'number' ? res.readinessPct : null,
            headline: res.headline || null,
            engagement: res.engagement || null,
            capabilities: (res.matchedCapabilities || []).map((c) => capabilityNames[c.id] || c.id)
          }),
          answers
        }
      }
      return reply(200, { ok: true, assessment, columns, rows })
    })
  } catch (e) {
    console.error('assessments-admin answers-export failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Every assessment, for the viewer's tabs and choices.
async function assessmentCatalog (params) {
  if (!catalog.enabled()) return reply(404, { ok: false, error: 'added assessments are not available in this environment' })
  if ((params.__ow_method || 'get').toLowerCase() !== 'get') return reply(405, { ok: false, error: 'method not allowed' })
  try {
    return await withAll(params, async () => {
      const list = catalog.all().map(({ id, name, fullName, questions: set, audiences, added = false, published = true, offline = false, guideOutput }) =>
        ({ id, name, fullName, questions: set, audiences, added, published, offline, ...(guideOutput && { guideOutput }) }))
      return reply(200, { ok: true, dataset: 'assessment-catalog', assessments: list, ...(catalog.unreadable() && { unreadable: true }) })
    })
  } catch (e) {
    console.error('assessments-admin assessment-catalog failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Who may manage content through the MCP server: the list, or one person added or removed.
async function mcpAccess (params) {
  if (!features.enabled(features.CONTENT_MCP)) return reply(404, { ok: false, error: 'Copilot access is not available in this environment' })
  const method = (params.__ow_method || 'get').toLowerCase()
  if (method !== 'get' && method !== 'post') return reply(405, { ok: false, error: 'method not allowed' })
  if (method === 'post') {
    if (params.op !== 'mcp-access-save') return reply(400, { ok: false, error: 'op must be mcp-access-save' })
    if (Boolean(params.add) === Boolean(params.remove)) return reply(400, { ok: false, error: 'send either add or remove' })
  }
  try {
    return await withDb(params, async (client) => {
      if (method === 'post') {
        const editorId = tokenUserId(params)
        const { error } = params.add
          ? await access.add(client, params.add.email, editorOf(params), editorId)
          : await access.remove(client, params.remove.email)
        if (error) return reply(400, { ok: false, errors: { email: error } })
        console.log('assessments-admin', params.add ? 'added a person to' : 'removed a person from', 'the MCP access list, by', editorId || 'unknown')
      }
      return reply(200, { ok: true, ...await access.list(client) })
    })
  } catch (e) {
    console.error('assessments-admin mcp-access failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Settings page: the AI service's API key (stored encrypted, write-only) and the stored prompts.
async function appSettings (params) {
  const method = (params.__ow_method || 'get').toLowerCase()
  // the wrap-up skill and template are per assessment; without one, the shared (CJA) documents
  const assessment = params.assessment ? String(params.assessment) : ''
  if (assessment && !mayExist(assessment)) return invalidAssessment()
  const skillKey = settings.settingKey(settings.SKILL_KEY, assessment)
  const templateKey = settings.settingKey(settings.TEMPLATE_KEY, assessment)
  try {
    return await withAll(params, async (client) => {
      const gone = missing(assessment)
      if (gone) return gone
      const store = client.collection(settings.SETTINGS_COLLECTION)
      const prompts = client.collection(settings.PROMPTS_COLLECTION)
      await ensureIndexes(store, settings.SETTINGS_INDEXES)
      await ensureIndexes(prompts, settings.PROMPT_INDEXES)
      const now = new Date().toISOString()
      const editor = editorOf(params)

      if (method === 'get') {
        const ai = await findOneOrNull(store, { key: settings.AI_KEY })
        const list = await guide.currentPrompts(client, [], { lenient: true })
        list.sort(guide.comparePrompts)
        const skill = await findOneOrNull(store, { key: skillKey })
        const template = await findOneOrNull(store, { key: templateKey })
        // which documents a wrap-up of this assessment uses now (its own, the shared one, or none)
        const inUse = async (base) => { const d = await guide.findSetting(store, base, assessment); return d ? d.key : null }
        return reply(200, {
          ok: true,
          ai: settings.publicAi(ai),
          prompts: list.map(settings.publicPrompt),
          assessment: assessment || null,
          skill: settings.publicSkill(skill),
          template: settings.publicTemplate(template),
          inUse: { skill: await inUse(settings.SKILL_KEY), template: await inUse(settings.TEMPLATE_KEY) }
        })
      }
      if (method !== 'post') return reply(405, { ok: false, error: 'method not allowed' })

      if (params.op === 'template-preview') {
        // fills the template with placeholder text (or sample data) so it can be seen without calling Claude
        const { text, errors } = settings.validateTemplate(params.template)
        if (Object.keys(errors).length) return reply(400, { ok: false, errors })
        const tpl = require('../lib/template')
        const shape = tpl.skeleton(text)
        const fill = (v, key) => (Array.isArray(v) ? [0, 1].map(() => fill(v[0], key)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, k)])) : `Sample ${String(key || 'text').replace(/_/g, ' ')}`)
        const html = tpl.render(text, fill(shape), catalog.partsOf(assessment) ? WITHOUT_SCORE : SAMPLE_COMPUTED)
        return reply(200, { ok: true, html, fields: shape })
      }

      if (params.op === 'template-save') {
        if (params.clear === true) {
          if (content.enabled()) {
            const refused = await content.saveSetting(client, assessment, 'template', null, editor)
            if (refused) return refused
          } else {
            await store.deleteOne({ key: templateKey })
          }
          return reply(200, { ok: true, assessment: assessment || null, template: null })
        }
        const { text, errors } = settings.validateTemplate(params.template)
        if (Object.keys(errors).length) return reply(400, { ok: false, errors })
        if (content.enabled()) {
          const refused = await content.saveSetting(client, assessment, 'template', { text }, editor)
          if (refused) return refused
        } else {
          const existing = await findOneOrNull(store, { key: templateKey })
          const fields = { text, updatedAt: now, updatedBy: editor }
          if (existing) await store.updateOne({ key: templateKey }, { $set: fields })
          else await store.insertOne({ key: templateKey, ...fields, createdAt: now })
        }
        console.log('assessments-admin saved the wrap-up template', templateKey + ',', text.length, 'characters')
        return reply(200, { ok: true, assessment: assessment || null, template: settings.publicTemplate(await findOneOrNull(store, { key: templateKey })) })
      }

      if (params.op === 'skill-save') {
        const { name, text, files, errors } = settings.validateSkill(params.skill)
        if (Object.keys(errors).length) return reply(400, { ok: false, errors })
        if (content.enabled()) {
          const refused = await content.saveSetting(client, assessment, 'skill', { name, text, files }, editor)
          if (refused) return refused
        } else {
          const existing = await findOneOrNull(store, { key: skillKey })
          const fields = { name, text, files, updatedAt: now, updatedBy: editor }
          if (existing) await store.updateOne({ key: skillKey }, { $set: fields })
          else await store.insertOne({ key: skillKey, ...fields, createdAt: now })
        }
        console.log('assessments-admin saved the wrap-up skill', skillKey, name)
        return reply(200, { ok: true, assessment: assessment || null, skill: settings.publicSkill(await findOneOrNull(store, { key: skillKey })) })
      }

      if (params.op === 'settings-save') {
        const { set, unset, errors } = settings.validateAi(params.ai, params.aiKeyPublic)
        if (Object.keys(errors).length) return reply(400, { ok: false, errors })
        const existing = await findOneOrNull(store, { key: settings.AI_KEY })
        const fields = { ...set, updatedAt: now, updatedBy: editor }
        if (existing) {
          await store.updateOne({ key: settings.AI_KEY }, { $set: fields, ...(Object.keys(unset).length ? { $unset: unset } : {}) })
        } else {
          await store.insertOne({ key: settings.AI_KEY, ...fields, createdAt: now })
        }
        console.log('assessments-admin', set.apiKey ? 'saved a new AI API key' : 'removed the AI API key')
        return reply(200, { ok: true, ai: settings.publicAi(await findOneOrNull(store, { key: settings.AI_KEY })) })
      }

      if (params.op === 'prompt-save') {
        const { promptId, name, text, errors } = settings.validatePrompt(params.prompt)
        if (Object.keys(errors).length) return reply(400, { ok: false, errors })
        if (content.enabled()) return content.savePrompt(client, { promptId, name, text }, editor)
        if (promptId) {
          const existing = await findOneOrNull(prompts, { promptId })
          if (!existing) return reply(404, { ok: false, errors: { promptId: 'not found' } })
          await prompts.updateOne({ promptId }, { $set: { name, text, updatedAt: now, updatedBy: editor } })
          return reply(200, { ok: true, created: false, prompt: settings.publicPrompt(await findOneOrNull(prompts, { promptId })) })
        }
        const doc = { promptId: crypto.randomUUID(), name, text, createdAt: now, updatedAt: now, updatedBy: editor }
        await prompts.insertOne(doc)
        return reply(201, { ok: true, created: true, prompt: settings.publicPrompt(doc) })
      }

      // prompt-delete
      if (!settings.PROMPT_ID_RE.test(String(params.promptId || ''))) return reply(400, { ok: false, error: 'invalid promptId' })
      if (content.enabled()) return content.deletePrompt(client, params.promptId, editor)
      const res = await prompts.deleteOne({ promptId: params.promptId })
      if (!res || !res.deletedCount) return reply(404, { ok: false, error: 'not found' })
      return reply(200, { ok: true, deleted: 1 })
    })
  } catch (e) {
    if (isNotFound(e)) return reply(404, { ok: false, error: 'not found' })
    console.error('assessments-admin settings failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Who saved it, for the record: the editor's email from the Shell profile, else the token's user id.
function editorOf (params) {
  const email = String(params.editor || '').trim().slice(0, 200)
  return email || tokenUserId(params)
}

// The user id in the caller's token, which the gateway has validated; '' when there is none. Never from the parameters.
function tokenUserId (params) {
  try {
    const auth = String(((params.__ow_headers || {}).authorization) || '')
    const payload = JSON.parse(Buffer.from(auth.split('.')[1] || '', 'base64url').toString('utf8'))
    return String(payload.user_id || '')
  } catch (e) {
    return ''
  }
}

async function saveQuestion (col, assessment, params) {
  const input = params.question || {}
  const key = String(input.questionId || '').trim()
  const existing = key ? await findOneOrNull(col, { assessment, questionId: key }) : null
  // updates must name a saved question, and a new question can't reuse a saved key
  if (input.update === true && !existing) return reply(404, { ok: false, errors: { questionId: 'not found' } })
  if (input.update !== true && existing) return reply(400, { ok: false, errors: { questionId: 'this key is already used' } })
  const now = new Date().toISOString()
  const { doc, errors } = questions.validateEdit(input, existing, now, editorOf(params))

  // a new question goes last in its section; a new section goes after the others
  let placement = {}
  if (!existing && !Object.keys(errors).length) {
    const all = await col.find({ assessment }).limit(1000).toArray()
    const inSection = all.filter((q) => q.section === doc.section)
    if (inSection.length) {
      placement = {
        sectionOrder: inSection[0].sectionOrder,
        sectionTitle: doc.sectionTitle || inSection[0].sectionTitle,
        order: Math.max(...inSection.map((q) => q.order)) + 1
      }
    } else {
      if (!doc.sectionTitle) errors.sectionTitle = 'required for a new section'
      placement = { sectionOrder: all.length ? Math.max(...all.map((q) => q.sectionOrder)) + 1 : 0, order: 0 }
    }
  }
  if (Object.keys(errors).length) return reply(400, { ok: false, errors })

  if (existing) {
    await col.updateOne({ assessment, questionId: key }, { $set: doc })
  } else {
    await col.insertOne({ assessment, ...doc, ...placement })
  }
  questions.forget(assessment)
  const saved = await findOneOrNull(col, { assessment, questionId: doc.questionId })
  console.log('assessments-admin', existing ? 'updated' : 'created', 'question', assessment, doc.questionId)
  return reply(existing ? 200 : 201, { ok: true, created: !existing, question: saved })
}

const MAX_DELETE = 100

async function remove (col, ds, params, client) {
  if (params.op !== 'delete') return reply(400, { ok: false, error: 'op must be delete' })
  if (params.ids !== undefined) return removeMany(col, ds, params.ids, client)
  const id = params.id || params[ds.idField]
  if (!UUID_RE.test(id || '')) return reply(400, { ok: false, error: 'invalid id' })
  const res = await col.deleteOne({ [ds.idField]: id })
  if (!res || !res.deletedCount) return reply(404, { ok: false, error: 'not found' })
  console.log('assessments-admin deleted', ds.collection, id)
  const analyses = await removeProfileAnalyses(client, ds, [id])
  return reply(200, { ok: true, deleted: res.deletedCount, ...analyses })
}

// Deletes each listed record; ids that are already gone are reported, not treated as errors.
async function removeMany (col, ds, input, client) {
  const ids = Array.isArray(input) ? [...new Set(input)] : []
  if (!ids.length || ids.length > MAX_DELETE) return reply(400, { ok: false, error: `ids must list 1 to ${MAX_DELETE} records` })
  if (!ids.every((id) => UUID_RE.test(String(id)))) return reply(400, { ok: false, error: 'invalid id' })
  let deleted = 0
  const notFound = []
  const gone = []
  for (const id of ids) {
    let res = null
    try { res = await col.deleteOne({ [ds.idField]: id }) } catch (e) { if (!isNotFound(e)) throw e }
    if (res && res.deletedCount) { deleted += res.deletedCount; gone.push(id) } else notFound.push(id)
  }
  console.log('assessments-admin deleted', ds.collection, deleted, 'of', ids.length)
  const analyses = await removeProfileAnalyses(client, ds, gone)
  return reply(200, { ok: true, deleted, notFound, ...analyses })
}

// A deleted profile's LLM log entries go with it: their input and template facts hold a copy of the profile
// (name, company, contact), and a wrap-up deck stays public to anyone with its link. Matched by the profile's
// submissionId or its linked responses' ids, deleted one by one by analysisId. Queries still queued or running
// are left alone (and reported) so the AI action doesn't write to a missing record; delete them from the LLM log
// once they finish. Responses themselves are kept, as before.
async function removeProfileAnalyses (client, ds, submissionIds) {
  if (!client || ds.collection !== assessments.COLLECTION || !submissionIds.length) return {}
  const responseIds = (await client.collection(responses.COLLECTION)
    .find({ submissionId: { $in: submissionIds } }).limit(5000).toArray()).map((r) => r.responseId).filter(Boolean)
  const col = client.collection(ai.ANALYSES_COLLECTION)
  const found = new Map()
  const add = (docs) => docs.forEach((d) => { if (d.analysisId) found.set(d.analysisId, d) })
  add(await col.find({ submissionId: { $in: submissionIds } }).limit(5000).toArray())
  if (responseIds.length) add(await col.find({ responseId: { $in: responseIds } }).limit(5000).toArray())
  let analysesDeleted = 0
  const analysesRunning = []
  for (const d of found.values()) {
    const status = ai.publicAnalysis(d).status
    if (status === 'queued' || status === 'running') { analysesRunning.push(d.analysisId); continue }
    try {
      const res = await col.deleteOne({ analysisId: d.analysisId })
      if (res && res.deletedCount) analysesDeleted += res.deletedCount
    } catch (e) { if (!isNotFound(e)) throw e }
  }
  if (found.size) console.log('assessments-admin deleted', analysesDeleted, 'LLM log entries of deleted profiles;', analysesRunning.length, 'still running')
  return { analysesDeleted, ...(analysesRunning.length ? { analysesRunning } : {}) }
}

async function run (params, ds, fn) {
  try {
    return await withAll(params, (client) => fn(client.collection(ds.collection), client))
  } catch (e) {
    if (isNotFound(e)) return reply(404, { ok: false, error: 'not found' })
    console.error('assessments-admin failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

exports.main = main
