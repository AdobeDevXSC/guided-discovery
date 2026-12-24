const crypto = require('crypto')
const { computeSummary } = require('../lib/scoring')
const {
  COLLECTION, SCHEMA_VERSION, INDEXES,
  leadRefId, cleanSource, validateProgress, sectionIdOf, validateStructured, validateView, validateAttendees
} = require('./schema')
const features = require('../lib/features')
const assessments = require('../assessments/schema')
const { withCors } = require('../lib/cors')
const { findOneOrNull, ensureIndexes } = require('../lib/db')
const catalog = require('../lib/assessment-catalog')
const questions = require('../lib/questions')
const { askedSectionsOf } = require('../lib/asked-questions')
const { labelResult } = require('../lib/result')
const settings = require('../lib/settings')
const ai = require('../lib/ai')
const guide = require('../lib/guide')
const answerErrors = require('../lib/answer-errors')

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
const reply = (statusCode, body) => ({ statusCode, headers, body })
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const hasErrors = (errors) => Object.keys(errors).length > 0

// Questions come from the question bank (collection assessment_questions, edited in the admin
// viewer). Each assessment's scoring rules (readiness bands, engagement sizes, capabilities) are in
// lib/scoring-rules.js (scoring-config.json); an assessment exists when it has rules there.
const SCORING = require('../lib/scoring-rules')
const isAssessment = (id) => typeof id === 'string' && Object.hasOwn(SCORING, id)

// A guide is text from Claude in a template people edit, so it runs in a sandbox with an origin of its own and can't call
// any API. The template's own script, printing and links in a new tab keep working. Never add allow-same-origin.
const GUIDE_CSP = "sandbox allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; base-uri 'none'; form-action 'none'"

// The recommendation, scored from the assessment's rules and the bank's questions.
async function scoredResult (client, assessment, sections) {
  const rules = SCORING[assessment]
  if (!rules) return null
  const bank = await questions.sectionsOf(client, assessment)
  const docs = Object.fromEntries(rules.sections.map((id) => [id, bank.has(id) ? bank.get(id).data : {}]))
  return computeSummary(rules, docs, sections || {})
}

// The bank's version of one section, or { missing: true } if it has no questions.
async function sectionContent (client, assessment, sectionId) {
  const bank = await questions.sectionsOf(client, assessment)
  return bank.get(sectionId) || { missing: true }
}

// The browser's tab-close save is sent as text/plain (a CORS-safelisted type, so no preflight);
// the web action then receives the raw body in __ow_body instead of merged params. Values from the
// platform (__*) and the deployment (the action's inputs, and the database region) never come from the body.
const DEPLOYMENT_INPUTS = ['clientId', 'clientSecret', 'orgId', 'scopes', 'region']
function readBody (params) {
  if (params.op || typeof params.__ow_body !== 'string') return params
  for (const decode of [(b) => b, (b) => Buffer.from(b, 'base64').toString('utf8')]) {
    try {
      const parsed = JSON.parse(decode(params.__ow_body))
      if (parsed && typeof parsed === 'object') {
        const sent = Object.entries(parsed).filter(([k]) => !k.startsWith('__') && !DEPLOYMENT_INPUTS.includes(k))
        return { ...params, ...Object.fromEntries(sent) }
      }
    } catch (e) { /* try next decoding */ }
  }
  return params
}

// Public endpoint for assessment responses (collection assessment_responses). A response is
// token-gated by its random responseId, which the browser keeps to autosave and resume.
//   POST {op:'start', assessment?, view?, leadRef?, source, contentVersion} -> 201 {responseId, linked}
//        assessment is self-guided (default), facilitator-led or aem-sites; the last two also need view
//        (executive or practitioner), the version of the page that ran. Assessments people added
//        (lib/assessment-catalog.js) have no views, take new responses while they are online, and have no score:
//        `result` is left out of every reply about them
//   POST {op:'link', responseId, leadRef}                    -> 200 {linked} (only if not yet linked)
//   POST {op:'save', responseId, section, rev, data, progress?} -> 200 {rev, savedAt}; 409 if rev is stale
//   POST {op:'save', responseId, progress}                   -> 200 (progress only)
//   POST {op:'save', responseId, attendees:[{firstName, lastName, email?, role?}, ...]} -> 200; replaces the
//        response's attendees (up to 11; alone or with section/progress, also after completion). Only in orgs
//        with the facilitator-attendees feature (environments.json), else 400
//   POST {op:'answer', responseId, userId?, section, question, value}
//        -> 200 {userId, saved, revs, savedAt}; 400 if the response isn't linked to a user
//   POST {op:'answer', responseId, userId?, answers:[{section, question, value}, ...]} (up to 50, all or nothing)
//        Each answer replaces that one question; the section's other answers are kept. value is a
//        string or an array of strings; null or [] clears the question. Only responses with a userId
//        (started with leadRef, or linked) take answers; userId, if sent, must be theirs (else 404)
//   POST {op:'complete', responseId}                         -> 200 {result}
//   POST {op:'wrapup-send', responseId, retry?}              -> 202 {analysisId, status}; completes the response and sends
//        the answers to Claude with the wrap-up skill (Settings) in the background; 200 with existing:true if one
//        is already queued/running/done; 400 if no skill or API key is configured; 429 after 5 attempts
//   GET  ?op=wrapup-status&responseId=...&analysisId=...     -> 200 {status: queued|running|done|failed, output, error}
//   GET  ?responseId=...                                     -> 200 {response}
//   GET  ?op=questions&assessment=self-guided                -> 200 {sections:[{section, title, questions}]}
//   GET  ?op=answers&userId=...&responseId=...&assessment=?  -> 200 {userId, responses:[...]} the runs with
//        the same profile submission as responseId (only that run when it has none), answers labelled with the
//        question text; responseId must be one of the person's own responses (the secret), otherwise 404
// Clients from before the rename send sessionId (and read sessionId / session back); both are
// accepted and answered, and "sc-<sectionId>" section keys are accepted as <sectionId>.
async function handle (raw) {
  const params = readBody(raw)
  const method = (params.__ow_method || 'get').toLowerCase()
  // honeypot: real users never fill this hidden field
  if (params.website) return reply(200, { ok: true })
  if (method !== 'get' && method !== 'post') return reply(405, { ok: false, error: 'method not allowed' })
  if (method === 'post' && !['start', 'save', 'answer', 'complete', 'link', 'wrapup-send'].includes(params.op)) {
    return reply(400, { ok: false, error: 'op must be start, save, answer, link, complete or wrapup-send' })
  }
  if (method === 'get' && params.op === 'wrapup-status') return wrapupStatus(params)
  if (method === 'get' && params.op === 'questions') return listQuestions(params)
  if (method === 'get' && params.op === 'answers') return listAnswers(params)
  const responseId = params.responseId || params.sessionId
  if ((method === 'get' || params.op !== 'start') && !UUID_RE.test(responseId || '')) {
    return reply(400, { ok: false, error: 'invalid responseId' })
  }

  try {
    return await catalog.withAssessments(params, async (client) => {
      const col = client.collection(COLLECTION)
      await ensureIndexes(col, INDEXES)
      if (method === 'get') return resume(col, responseId)
      if (answerErrors.OPS.includes(params.op)) {
        const run = params.op === 'start' ? start(client, col, params)
          : params.op === 'save' ? save(client, col, responseId, params)
            : answer(client, col, responseId, params)
        const res = await run
        if (res.statusCode === 400) await recordRejection(client, col, params, responseId, res.body)
        return res
      }
      if (params.op === 'link') return link(client, col, responseId, params)
      if (params.op === 'wrapup-send') return wrapupSend(client, col, responseId, params)
      return complete(client, col, responseId, params)
    })
  } catch (e) {
    console.error('guided-discovery failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// Keeps a 400 from start, save or answer for the viewer's Errors page (see lib/answer-errors.js).
async function recordRejection (client, col, params, responseId, body) {
  let { assessment, view } = params
  if (params.op !== 'start' && UUID_RE.test(responseId || '')) {
    const doc = await findOneOrNull(col, { responseId }).catch(() => null)
    if (doc) ({ assessment, view } = doc)
  }
  const errors = (body && body.errors) || { request: (body && body.error) || 'rejected' }
  const id = params.op === 'start' ? null : responseId
  console.warn('guided-discovery rejected', params.op, assessment || '-', id || '-', JSON.stringify(Object.keys(errors)))
  await answerErrors.record(client, {
    op: params.op,
    responseId: id,
    assessment: typeof assessment === 'string' ? assessment.slice(0, 64) : null,
    view: typeof view === 'string' ? view.slice(0, 32) : null,
    errors,
    headers: params.__ow_headers
  })
}

// Every question of an assessment: text, keys, answer type and options, for front ends that show
// the questions themselves. Public: the bank holds no personal data.
async function listQuestions (params) {
  const assessment = params.assessment || assessments.DEFAULT_ASSESSMENT
  if (!isAssessment(assessment) && !catalog.partsOf(assessment)) return reply(400, { ok: false, error: 'unknown assessment' })
  try {
    return await catalog.withAssessments(params, async (client) => {
      if (!isAssessment(assessment) && !await catalog.isPublic(client, assessment)) return reply(400, { ok: false, error: 'unknown assessment' })
      const bank = await questions.sectionsOf(client, assessment)
      return reply(200, { ok: true, assessment, ...(catalog.partsOf(assessment) && { closed: catalog.isClosed(assessment, bank) }), sections: questions.publicSections(bank) })
    })
  } catch (e) {
    console.error('guided-discovery questions failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// The responses started from one profile submission, with each answer labelled from the question bank.
// The caller must hold one of their responseIds (the resume token kept by the browser that answered);
// a userId is not secret. A responseId opens only the runs that share its submissionId, or only its
// own when it has none, never the person's other submissions. Other runs' responseIds are not
// returned: they are write tokens.
async function listAnswers (params) {
  const { userId, responseId } = params
  if (!UUID_RE.test(userId || '') || !UUID_RE.test(responseId || '')) {
    return reply(400, { ok: false, error: 'userId and responseId are required' })
  }
  if (params.assessment && !isAssessment(params.assessment) && !catalog.partsOf(params.assessment)) return reply(400, { ok: false, error: 'unknown assessment' })
  try {
    return await catalog.withAssessments(params, async (client) => {
      if (params.assessment && !isAssessment(params.assessment) && !await catalog.isPublic(client, params.assessment)) return reply(400, { ok: false, error: 'unknown assessment' })
      const col = client.collection(COLLECTION)
      const proof = await findOneOrNull(col, { responseId })
      if (!proof || proof.userId !== userId) return reply(404, { ok: false, error: 'not found' })
      const filter = {
        ...(proof.submissionId ? { userId, submissionId: proof.submissionId } : { responseId }),
        ...(params.assessment ? { assessment: params.assessment } : {})
      }
      const docs = await col.find(filter).limit(100).toArray()
      docs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      const banks = new Map()
      const responses = []
      for (const d of docs) {
        if (!banks.has(d.assessment)) banks.set(d.assessment, await questions.sectionsOf(client, d.assessment))
        const bank = banks.get(d.assessment)
        const sections = Object.entries(d.sections || {}).map(([sectionId, entry]) => {
          const qs = bank.has(sectionId) ? bank.get(sectionId).data.questions : []
          return {
            section: sectionId,
            title: bank.has(sectionId) ? bank.get(sectionId).data.eyebrow || sectionId : sectionId,
            savedAt: entry.savedAt,
            answers: Object.entries(entry.answers || {}).map(([qid, values]) => {
              const q = qs.find((x) => x.id === qid)
              return {
                question: qid,
                text: q ? q.title || '' : '',
                help: q ? q.help || '' : '',
                values: (values || []).map((v) => questions.labelValue(q, v, qs)),
                notSelected: questions.notSelected(q, values, qs, entry.answers)
              }
            })
          }
        })
        responses.push({
          ...(d.responseId === responseId ? { responseId } : {}),
          assessment: d.assessment,
          ...(d.view ? { view: d.view } : {}),
          submissionId: d.submissionId || null,
          status: d.status,
          progress: d.progress || { completed: [] },
          sections,
          ...(catalog.partsOf(d.assessment) ? {} : { result: labelResult(d.assessment, d.result, bank) }),
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
          completedAt: d.completedAt || null
        })
      }
      return reply(200, { ok: true, userId, count: responses.length, responses })
    })
  } catch (e) {
    console.error('guided-discovery answers failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// The profile behind a ?lead= hand-off, only if that submission exists (and for this assessment).
async function verifiedLead (client, input, assessment) {
  const submissionId = leadRefId(input)
  if (!submissionId) return null
  const found = await findOneOrNull(client.collection(assessments.COLLECTION), { submissionId })
  if (!found || (found.assessment && found.assessment !== assessment)) return null
  return { submissionId, userId: found.userId || null }
}

// When the person behind a ?lead= hand-off handed in the form of exactly this assessment, or null. Also null when they
// already started with it: they can go on with that one, and don't need a second.
async function formSentAt (client, col, input, assessment) {
  const submissionId = catalog.partsOf(assessment) ? leadRefId(input) : null
  const found = submissionId && await findOneOrNull(client.collection(assessments.COLLECTION), { submissionId })
  if (!found || found.assessment !== assessment || typeof found.createdAt !== 'string') return null
  return await findOneOrNull(col, { submissionId, assessment }) ? null : found.createdAt
}

async function start (client, col, params) {
  const assessment = params.assessment || assessments.DEFAULT_ASSESSMENT
  const refused = isAssessment(assessment) ? '' : await catalog.startError(client, assessment, await formSentAt(client, col, params.leadRef, assessment))
  if (refused) return reply(400, { ok: false, errors: { assessment: refused } })
  const { view, error } = validateView(assessment, params.view)
  if (error) return reply(400, { ok: false, errors: { view: error } })
  const lead = await verifiedLead(client, params.leadRef, assessment)
  const now = new Date().toISOString()
  const responseId = crypto.randomUUID()
  // Offline, one form gives one session, also when it is sent several times at once: only one insert can have this _id.
  const { offline } = isAssessment(assessment) ? {} : catalog.addedOf(assessment)
  const once = offline ? { _id: `offline-start:${assessment}:${lead.submissionId}` } : null
  const session = {
    ...once,
    responseId,
    schemaVersion: SCHEMA_VERSION,
    assessment,
    ...(view ? { view } : {}),
    userId: lead ? lead.userId : null,
    submissionId: lead ? lead.submissionId : null,
    status: 'started',
    contentVersion: String(params.contentVersion || '').slice(0, 40),
    source: cleanSource(params.source),
    sections: {},
    progress: { completed: [] },
    ...(catalog.partsOf(assessment) ? {} : { result: null }), // added assessments have no score
    client: { userAgent: String((params.__ow_headers || {})['user-agent'] || '').slice(0, 300) },
    createdAt: now,
    updatedAt: now,
    completedAt: null
  }
  try {
    await col.insertOne(session)
  } catch (error) {
    const stored = once && await findOneOrNull(col, once)
    if (!stored) throw error
    if (stored.responseId !== responseId) return reply(400, { ok: false, errors: { assessment: catalog.CLOSED } })
  }
  return reply(201, { ok: true, responseId, sessionId: responseId, linked: Boolean(lead) })
}

async function link (client, col, responseId, params) {
  const doc = await findOneOrNull(col, { responseId })
  if (!doc) return reply(404, { ok: false, error: 'not found' })
  if (doc.submissionId) return reply(200, { ok: true, linked: true, changed: false })
  const lead = await verifiedLead(client, params.leadRef, doc.assessment)
  if (!lead) return reply(200, { ok: true, linked: false })
  await col.updateOne({ responseId }, { $set: { ...lead, updatedAt: new Date().toISOString() } })
  return reply(200, { ok: true, linked: true, changed: true })
}

async function save (client, col, responseId, params) {
  const hasSection = params.section !== undefined
  const hasAttendees = params.attendees !== undefined
  if (!hasSection && params.progress === undefined && !hasAttendees) {
    return reply(400, { ok: false, error: 'section, progress or attendees required' })
  }
  if (hasAttendees && !features.enabled(features.ATTENDEES)) {
    return reply(400, { ok: false, error: 'attendees are not available in this environment' })
  }
  const sectionId = hasSection ? sectionIdOf(params.section) : null
  if (hasSection && !sectionId) return reply(400, { ok: false, errors: { section: 'unknown section' } })
  const rev = Number(params.rev)
  if (hasSection && !(Number.isInteger(rev) && rev >= 1)) {
    return reply(400, { ok: false, error: 'rev must be a positive integer' })
  }
  const doc = await findOneOrNull(col, { responseId })
  if (!doc) return reply(404, { ok: false, error: 'not found' })
  if (hasAttendees && (catalog.partsOf(doc.assessment) || {}).type === 'self-guided') {
    return reply(400, { ok: false, error: 'attendees are not available in the self-guided assessment' })
  }

  const errors = {}
  let entry
  if (hasSection) {
    const content = await sectionContent(client, doc.assessment, sectionId)
    if (content.missing) return reply(400, { ok: false, errors: { section: 'unknown section' } })
    const v = validateStructured(sectionId, params.data, content.data, ((doc.sections || {})[sectionId] || {}).answers)
    Object.assign(errors, v.errors)
    entry = { answers: v.data.answers, rev, contentHash: content.hash }
  }
  const p = validateProgress(params.progress)
  Object.assign(errors, p.errors)
  const a = hasAttendees ? validateAttendees(params.attendees) : { errors: {} }
  Object.assign(errors, a.errors)
  if (hasErrors(errors)) return reply(400, { ok: false, errors })

  const now = new Date().toISOString()
  const set = { updatedAt: now }
  if (hasSection) {
    const stored = ((doc.sections || {})[sectionId] || {}).rev || 0
    if (rev <= stored) return reply(409, { ok: false, error: 'stale revision', rev: stored })
    entry.savedAt = now
    set[`sections.${sectionId}`] = entry
  }
  if (p.progress) set.progress = { ...(doc.progress || {}), ...p.progress }
  if (a.attendees) set.attendees = a.attendees
  const attendeesOnly = hasAttendees && !hasSection && params.progress === undefined
  if (doc.status === 'completed') {
    // edits after completion keep the server-side recommendation current (attendees don't change it)
    const sections = hasSection ? { ...(doc.sections || {}), [sectionId]: entry } : doc.sections
    const result = attendeesOnly ? null : await scoredResult(client, doc.assessment, sections)
    if (result) set.result = { ...result, computedAt: now }
  } else {
    set.status = 'in_progress'
  }
  await col.updateOne({ responseId }, { $set: set })
  return reply(200, { ok: true, ...(hasSection ? { rev } : {}), savedAt: now })
}

const MAX_ANSWERS = 50
const QUESTION_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

// answer only stores answers it can attribute to a person: the response must carry a userId (it
// was started with leadRef, or linked). An optional userId must be that person's; a different one
// reads as not found, so it doesn't reveal whose response it is. Returns null when allowed.
function answerOwnerError (doc, params) {
  const given = params.userId !== undefined && params.userId !== null
  if (given && !UUID_RE.test(String(params.userId))) return reply(400, { ok: false, error: 'invalid userId' })
  if (!doc.userId) {
    // 400 rather than 403: the CDN in front of web actions turns a 403 into an HTML 503 page
    return reply(400, {
      ok: false,
      error: 'response is not linked to a user',
      hint: 'start the response with leadRef, or link it with op "link", first'
    })
  }
  if (given && params.userId !== doc.userId) return reply(404, { ok: false, error: 'not found' })
  return null
}

// Answers to individual questions, for callers that post as they go (one question or a batch)
// instead of saving whole sections. Every answer is checked first; nothing is stored on error.
async function answer (client, col, responseId, params) {
  const list = params.answers !== undefined
    ? params.answers
    : [{ section: params.section, question: params.question, value: params.value }]
  if (!Array.isArray(list) || !list.length || list.length > MAX_ANSWERS) {
    return reply(400, { ok: false, error: `answers must list 1 to ${MAX_ANSWERS} answers` })
  }
  const errors = {}
  const bySection = new Map() // sectionId -> { questionId: [values] }
  list.forEach((a, i) => {
    const sectionId = a && sectionIdOf(a.section)
    if (!sectionId) { errors[`answers.${i}.section`] = 'unknown section'; return }
    if (!QUESTION_ID_RE.test((a && a.question) || '')) { errors[`answers.${i}.question`] = 'invalid question id'; return }
    const v = a.value
    const values = v === null || v === undefined ? [] : (Array.isArray(v) ? v : [v])
    if (!bySection.has(sectionId)) bySection.set(sectionId, {})
    bySection.get(sectionId)[a.question] = values
  })
  if (hasErrors(errors)) return reply(400, { ok: false, errors })

  const doc = await findOneOrNull(col, { responseId })
  if (!doc) return reply(404, { ok: false, error: 'not found' })
  const denied = answerOwnerError(doc, params)
  if (denied) return denied

  const now = new Date().toISOString()
  const set = { updatedAt: now }
  const sections = { ...(doc.sections || {}) }
  const revs = {}
  for (const [sectionId, patch] of bySection) {
    const content = await sectionContent(client, doc.assessment, sectionId)
    if (content.missing) { errors[sectionId] = 'unknown section'; continue }
    const current = (sections[sectionId] || {}).answers || {}
    // validate the section as it will be stored, so per-item answers are checked against their items
    const merged = { ...current }
    Object.entries(patch).forEach(([qid, values]) => {
      if (values.length) merged[qid] = values
      else delete merged[qid]
    })
    const v = validateStructured(sectionId, { answers: merged }, content.data, current)
    if (hasErrors(v.errors)) { Object.assign(errors, v.errors); continue }
    const rev = ((sections[sectionId] || {}).rev || 0) + 1
    const entry = { answers: v.data.answers, rev, savedAt: now, contentHash: content.hash }
    sections[sectionId] = entry
    set[`sections.${sectionId}`] = entry
    revs[sectionId] = rev
  }
  if (hasErrors(errors)) return reply(400, { ok: false, errors })

  if (doc.status === 'completed') {
    const result = await scoredResult(client, doc.assessment, sections)
    if (result) set.result = { ...result, computedAt: now }
  } else {
    set.status = 'in_progress'
  }
  await col.updateOne({ responseId }, { $set: set })
  const saved = [...bySection].flatMap(([section, patch]) => Object.keys(patch).map((question) => ({ section, question })))
  return reply(200, { ok: true, userId: doc.userId, saved, revs, savedAt: now })
}

async function complete (client, col, responseId, params) {
  const doc = await findOneOrNull(col, { responseId })
  if (!doc) return reply(404, { ok: false, error: 'not found' })
  const now = new Date().toISOString()
  if (catalog.partsOf(doc.assessment)) { // these have no score
    await col.updateOne({ responseId }, { $set: { status: 'completed', completedAt: doc.completedAt || now, updatedAt: now } })
    return reply(200, { ok: true })
  }
  const scored = await scoredResult(client, doc.assessment, doc.sections)
  if (!scored) return reply(400, { ok: false, error: 'no scoring rules for this assessment' })
  const result = { ...scored, computedAt: now }
  await col.updateOne(
    { responseId },
    { $set: { status: 'completed', result, completedAt: doc.completedAt || now, updatedAt: now } }
  )
  return reply(200, { ok: true, result })
}

// "Finish & Wrap Up": completes the response, then sends the user's answers (the same profile + answer
// sheet the admin viewer's profile-answers dataset shows, minus contact details) to Claude with the
// wrap-up skill from Settings as the system prompt. Runs in the background (action ai-analysis); the
// page polls wrapup-status. The responseId is the caller's secret. Sending again while one is
// queued or running returns that one; a finished one is not re-sent unless params.retry is true.
async function wrapupSend (client, col, responseId, params) {
  const doc = await findOneOrNull(col, { responseId })
  if (!doc) return reply(404, { ok: false, error: 'not found' })
  const analyses = client.collection(ai.ANALYSES_COLLECTION)
  await ensureIndexes(analyses, ai.ANALYSES_INDEXES)
  const mine = (await analyses.find({ responseId, trigger: 'wrapup' }).limit(50).toArray())
    .map((d) => ai.publicAnalysis(d)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  const latest = mine[0]
  if (latest && (latest.status === 'queued' || latest.status === 'running' || (latest.status === 'done' && params.retry !== true))) {
    return reply(200, { ok: true, analysisId: latest.analysisId, status: latest.status, existing: true })
  }
  if (mine.length >= 5) return reply(429, { ok: false, error: 'too many attempts for this assessment' })

  const configuration = await guide.loadConfiguration(client, doc.assessment)
  if (!configuration.skill || !configuration.skill.text) return reply(400, { ok: false, error: 'no wrap-up skill is configured' })
  const store = client.collection(settings.SETTINGS_COLLECTION)
  if (!settings.hasKey(await findOneOrNull(store, { key: settings.AI_KEY }))) return reply(400, { ok: false, error: 'no API key is configured' })

  // answers must be complete (and scored, where the assessment has a score) before they are sent
  const done = await complete(client, col, responseId, params)
  if (done.statusCode !== 200) return done
  const response = await findOneOrNull(col, { responseId })

  const profile = response.submissionId
    ? await findOneOrNull(client.collection(assessments.COLLECTION), { submissionId: response.submissionId })
    : null
  const sections = await askedSectionsOf(client, response)
  const request = guide.prepare({
    assessment: response.assessment,
    response,
    profile: profile && profile.profile,
    sections,
    ...configuration
  })

  const now = new Date().toISOString()
  const rec = {
    analysisId: crypto.randomUUID(),
    responseId,
    submissionId: response.submissionId || null,
    assessment: response.assessment,
    trigger: 'wrapup',
    ...request,
    model: ai.MODEL,
    status: 'queued',
    createdAt: now,
    createdBy: 'wrapup'
  }
  await analyses.insertOne(rec)
  try {
    await require('openwhisk')().actions.invoke({ name: 'marketingprototype/ai-analysis', blocking: false, params: { analysisId: rec.analysisId } })
  } catch (e) {
    console.error('guided-discovery could not start ai-analysis:', e.name, e.message)
    await analyses.updateOne({ analysisId: rec.analysisId }, { $set: { status: 'failed', error: 'The analysis could not be started.', finishedAt: new Date().toISOString() } })
    return reply(500, { ok: false, error: 'the guide could not be started' })
  }
  console.log('guided-discovery queued wrap-up analysis', rec.analysisId, 'for', responseId)
  return reply(202, { ok: true, analysisId: rec.analysisId, status: 'queued' })
}

// Poll for the wrap-up reply. Needs both ids, so an analysisId alone reads nothing.
async function wrapupStatus (params) {
  const { responseId, analysisId } = params
  if (!UUID_RE.test(responseId || '') || !UUID_RE.test(analysisId || '')) return reply(400, { ok: false, error: 'responseId and analysisId are required' })
  try {
    return await catalog.withAssessments(params, async (client) => {
      const d = await findOneOrNull(client.collection(ai.ANALYSES_COLLECTION), { analysisId })
      if (!d || d.responseId !== responseId || d.trigger !== 'wrapup') return reply(404, { ok: false, error: 'not found' })
      const a = ai.publicAnalysis(d)
      // format=html: a finished HTML deck as a page, so the link can be opened or shared (the two ids are the secret)
      if (params.format === 'html') {
        const deck = a.status === 'done' ? ai.deckDocument(a.output) : null
        if (!deck) return reply(404, { ok: false, error: a.status === 'done' ? 'this reply is not an HTML deck' : 'the deck is not ready' })
        return {
          statusCode: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Robots-Tag': 'noindex, nofollow',
            'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': GUIDE_CSP
          },
          body: deck
        }
      }
      const body = { ok: true, analysisId, status: a.status, output: a.status === 'done' ? a.output : '', error: a.status === 'failed' ? a.error : '' }
      // format=pdf: the reply typeset as a PDF (base64), only once it is done
      if (params.format === 'pdf' && a.status === 'done' && a.output && !/^\s*(```(html)?\s*)?(<!doctype html|<html[\s>])/i.test(a.output)) {
        const added = await catalog.ensure(client, d.assessment)
        const title = catalog.partsOf(d.assessment) ? (added ? added.fullName : 'Assessment guide') : 'Analytics Modernization Guide'
        body.pdf = (await require('../lib/pdf').markdownToPdf(a.output, { title, footer: title })).toString('base64')
      }
      return reply(200, body)
    })
  } catch (e) {
    console.error('guided-discovery wrapup-status failed:', e.name, e.httpStatusCode, e.message)
    return reply(500, { ok: false, error: 'internal error' })
  }
}

// What the browser needs to resume: answers and revisions per section, progress and the result.
// No profile data is returned (the response only references it).
async function resume (col, responseId) {
  const doc = await findOneOrNull(col, { responseId })
  if (!doc) return reply(404, { ok: false, error: 'not found' })
  const sections = Object.fromEntries(Object.entries(doc.sections || {}).map(([id, s]) => [id, { answers: s.answers || {} }]))
  const revs = Object.fromEntries(Object.entries(doc.sections || {}).map(([id, s]) => [id, s.rev || 0]))
  const response = {
    responseId: doc.responseId,
    assessment: doc.assessment,
    ...(doc.view ? { view: doc.view } : {}),
    status: doc.status,
    contentVersion: doc.contentVersion,
    linked: Boolean(doc.submissionId),
    leadSubmissionId: doc.submissionId || null,
    sections,
    revs,
    progress: doc.progress || { completed: [] },
    attendees: Array.isArray(doc.attendees) ? doc.attendees : [],
    ...(catalog.partsOf(doc.assessment) ? {} : { result: doc.result }),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    completedAt: doc.completedAt
  }
  // the pre-rename client reads `session`, keyed by "sc-<sectionId>"
  const legacy = (o) => Object.fromEntries(Object.entries(o).map(([id, v]) => [`sc-${id}`, v]))
  const session = {
    ...response, sessionId: doc.responseId, sections: legacy(sections), revs: legacy(revs)
  }
  return reply(200, { ok: true, response, session })
}

exports.main = withCors(handle)
