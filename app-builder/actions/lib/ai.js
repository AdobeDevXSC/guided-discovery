// Sending a completed assessment to AI (Claude on Amazon Bedrock, bedrock-runtime in us-east-2),
// server to server, authenticated with the saved Bedrock API key.
//
// The admin action builds the input (every question's full text and help text with the answer labels, plus the
// scored result) and stores it on an analysis record in ai_analyses; the ai-analysis action then
// sends it with the chosen prompt and stores Claude's reply on the same record. Contact details
// (name, email, phone) are never part of the input.
const questions = require('./questions')
const catalog = require('./assessment-catalog')
const SCORING = require('./scoring-rules')

const ANALYSES_COLLECTION = 'ai_analyses'
const ANALYSES_INDEXES = [
  { spec: { analysisId: 1 }, options: { unique: true } },
  { spec: { responseId: 1, createdAt: -1 }, options: {} },
  { spec: { createdAt: -1 }, options: {} }
]
// What started an analysis: an admin from the viewer, or a user finishing the assessment.
const TRIGGERS = ['manual', 'wrapup']
// Prompt sent with the assessment when the wrap-up skill is the system prompt.
const WRAPUP_PROMPT = 'Using the skill instructions, write the personalized Analytics Modernization Guide for this assessment.'

/** Profile details worth sending (company, role, etc.); contact details are never included. */
function profileLines (profile) {
  const skip = /name|e-?mail|phone|mobile|tel|address|linkedin/i
  const lines = []
  for (const [k, v] of Object.entries(profile || {})) {
    if (skip.test(k) || v === null || v === undefined || typeof v === 'object' || v === '') continue
    lines.push(`${words(k.replace(/([A-Z])/g, ' $1').toLowerCase())}: ${String(v).slice(0, 200)}`)
  }
  return lines
}
/**
 * Facts for the wrap-up template, straight from the scoring rules and the profile (Claude is not asked for
 * these): company, date, readiness %, band, recommended engagement and matched capabilities.
 */
function computedFacts ({ assessment, response, profile }) {
  const rules = SCORING[assessment] || {}
  const r = response.result || {}
  const size = (rules.sizes || []).find((x) => x.id === r.engagement)
  const caps = (r.matchedCapabilities || []).map((c) => {
    const cap = (rules.capabilities || []).find((x) => x.id === c.id)
    return { label: cap ? cap.label : words(c.id), description: cap ? cap.description : '' }
  })
  const p = profile || {}
  const when = new Date(response.completedAt || Date.now())
  // Contact details fill the template server side; they are never part of what is sent to Claude.
  const contactName = [p.firstName, p.lastName].filter(Boolean).join(' ').slice(0, 200)
  const email = String(p.email || '').slice(0, 200)
  return {
    company: String(p.organization || p.company || p.companyName || '').slice(0, 200),
    contactName,
    email,
    contactLine: [contactName, email].filter(Boolean).join(' | '),
    date: when.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
    // assessments that people added have no score, so these don't exist for them (SCORE_FIELDS)
    ...(catalog.partsOf(assessment)
      ? { assessmentName: (catalog.addedOf(assessment) || {}).name || '' }
      : {
          readinessPct: typeof r.readinessPct === 'number' ? Math.round(r.readinessPct * 100) : null,
          band: r.headline ? labelOf(rules.headlines, r.headline) : '',
          engagement: size ? { label: size.label, title: size.title, duration: size.duration } : (r.engagement ? { label: words(r.engagement), title: '', duration: '' } : null),
          capabilities: caps,
          capabilityCount: caps.length
        }),
    attendees: attendeeLines(response, p)
  }
}

// The self-guided audience of an assessment that people added has no attendees.
const attendeeList = (response) => (Array.isArray(response && response.attendees) && (catalog.partsOf(response.assessment) || {}).type !== 'self-guided' ? response.attendees : [])
  .filter((a) => a && typeof a === 'object')

/**
 * The session's attendees for the template, the person who started it first: "First Last, Job title" (or
 * "First Last, Role" for the others; no role, no comma). Empty when nobody else attended. Never emails.
 */
function attendeeLines (response, profile) {
  const people = attendeeList(response)
  if (!people.length) return []
  const line = (first, last, role) => {
    const name = [first, last].map((v) => String(v || '').trim()).filter(Boolean).join(' ')
    const r = String(role || '').trim()
    return (r && name ? `${name}, ${r}` : name || r).slice(0, 240)
  }
  const p = profile || {}
  return [line(p.firstName, p.lastName, p.jobTitle), ...people.map((a) => line(a.firstName, a.lastName, a.role))].filter(Boolean)
}

/** One line for Claude about who else attended: how many and their roles, never names or emails. */
function attendeeSummary (response) {
  const people = attendeeList(response)
  if (!people.length) return null
  const roles = [...new Set(people.map((a) => String(a.role || '').trim().slice(0, 120)).filter(Boolean))]
  return `Attendees: ${people.length} ${people.length === 1 ? 'person' : 'people'} besides the lead${roles.length ? `; roles: ${roles.join(', ')}` : ''}`
}

/** A reply that is one HTML document inside a ```html fence (and maybe notes after it) as just the document. */
function unfenceHtml (text) {
  const m = String(text || '').match(/^\s*```(?:html)?[ \t]*\n([\s\S]*?)\n```/i)
  return m && /^\s*(<!doctype html|<html[\s>])/i.test(m[1]) ? m[1].trim() : text
}

/** A finished reply that is an HTML document (e.g. a deck) as a clean standalone page, otherwise null. */
function deckDocument (output) {
  const text = String(output || '').replace(/^\s*```(?:html)?[ \t]*\n/i, '') // a reply saved before fences were removed
  if (!/^\s*(<!doctype html|<html[\s>])/i.test(text)) return null
  return text.replace(/(<\/html>)[\s\S]*$/i, '$1') // drop any commentary after the document
}

const STATUSES = ['queued', 'running', 'done', 'failed']
const MODEL = 'us.anthropic.claude-sonnet-5-5' // Bedrock inference profile (cross-region, us)
const REGION = 'us-east-2' // https://bedrock-runtime.us-east-2.amazonaws.com
const MAX_TOKENS = 64000
// A queued or running analysis older than this is reported as failed (the action timed out or died).
const STALE_MS = 15 * 60 * 1000

const ASSESSMENT_LABELS = {
  'self-guided': 'Adobe Analytics to Customer Journey Analytics self-guided assessment',
  'facilitator-led': 'Adobe Analytics to Customer Journey Analytics facilitator-led assessment',
  'aem-sites': 'Adobe Experience Manager Sites modernization assessment'
}
const assessmentLabel = (key) => {
  if (ASSESSMENT_LABELS[key]) return ASSESSMENT_LABELS[key]
  const [added, parts] = [catalog.addedOf(key), catalog.partsOf(key)]
  return added && parts ? `${added.fullName} (${parts.type})` : key
}
const VIEW_LABELS = { executive: 'executive session', practitioner: 'practitioner session' }
const words = (id) => String(id || '').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())
const labelOf = (list, id) => ((list || []).find((x) => x.id === id) || {}).label || words(id)

/** The scored result as text lines, with labels from the scoring rules. */
function resultLines (assessment, result) {
  if (!result) return ['Not scored.']
  const rules = SCORING[assessment] || {}
  const lines = []
  if (typeof result.readinessPct === 'number') lines.push(`Readiness: ${Math.round(result.readinessPct * 100)}%`)
  if (result.headline) lines.push(`${rules.headlineName || 'Readiness band'}: ${labelOf(rules.headlines, result.headline)}`)
  if (result.engagement) {
    const size = (rules.sizes || []).find((x) => x.id === result.engagement)
    const detail = size ? [size.title, size.duration].filter(Boolean).join(', ') : ''
    lines.push(`Recommended engagement: ${size ? `${size.label}${detail ? ` (${detail})` : ''}` : words(result.engagement)}`)
  }
  const caps = result.matchedCapabilities || []
  lines.push(`${rules.capabilitiesName || 'Matched capabilities'} (${caps.length}):`)
  for (const c of caps) {
    const cap = (rules.capabilities || []).find((x) => x.id === c.id)
    lines.push(`- ${cap ? `${cap.label}: ${cap.description}` : words(c.id)}`)
  }
  if (rules.model === 'signals') {
    const signal = (id) => (rules.capabilities || []).find((x) => x.id === id)
    const rows = [['Motions', result.motions, (s) => s.motion], ['Adjustments', result.adjustments, (s) => `${s.indicates}: ${s.motion}`], ['Check', result.checks, (s) => s.motion]]
    for (const [name, ids, text] of rows) {
      const found = (ids || []).map(signal).filter(Boolean)
      if (found.length) lines.push(`${name}:`, ...found.map((s) => `- ${text(s)}`))
    }
  }
  return lines
}

/**
 * The assessment as plain text for the model: every section and question in page order with its
 * full text, its help text when it has one, and the answer labels ("Not answered" when empty), then the scored result, if it has one.
 */
function buildInput ({ assessment, response, sections }) {
  const sheet = questions.answerSheet(sections, response.sections)
  const out = [
    `Assessment: ${assessmentLabel(assessment)}${response.view ? ` (${VIEW_LABELS[response.view] || response.view})` : ''}`,
    `Status: ${response.status}${response.completedAt ? `, completed ${response.completedAt}` : ''}`,
    ...[attendeeSummary(response)].filter(Boolean),
    ''
  ]
  for (const s of sheet) {
    if (s.unknown) continue // answers to questions no longer in the bank
    const asked = s.questions.filter((q) => !q.retired || q.values.length) // nobody is asked a retired question
    if (!asked.length) continue
    out.push(`## ${s.title}`, '')
    for (const q of asked) {
      out.push(`Question: ${q.text || q.question}`)
      if (q.help) out.push(`Help text: ${q.help}`)
      if (!q.values.length) out.push('Answer: Not answered')
      else if (q.values.length === 1) out.push(`Answer: ${questions.valueText(q.values[0])}`)
      else out.push('Answer:', ...q.values.map((v) => `- ${questions.valueText(v)}`))
      if (q.notSelected && q.notSelected.length) out.push('Not selected:', ...q.notSelected.map((o) => `- ${o.label}`))
      out.push('')
    }
  }
  if (catalog.partsOf(assessment)) out.pop() // no score, so no result
  else out.push('## Result', '', ...resultLines(assessment, response.result))
  return out.join('\n')
}

/** The message sent to Claude: the assessment first, then the stored prompt's instructions. */
function userMessage (input, promptText) {
  return `<assessment>\n${input}\n</assessment>\n\n${promptText}`
}

/** Calls Claude and returns { text, model, stopReason, usage }; throws the SDK's typed errors. */
async function analyze ({ apiKey, input, promptText, systemText }) {
  const { AnthropicBedrock } = require('@anthropic-ai/bedrock-sdk')
  const client = new AnthropicBedrock({ apiKey, awsRegion: REGION, maxRetries: 2 })
  // Bedrock has no server-side fallback, so a classifier decline comes back as stop_reason 'refusal'
  const stream = client.messages.stream({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    ...(systemText ? { system: systemText } : {}),
    messages: [{ role: 'user', content: userMessage(input, promptText) }]
  })
  const message = await stream.finalMessage()
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n').trim()
  return {
    text,
    model: message.model || MODEL,
    stopReason: message.stop_reason,
    usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens }
  }
}

// Bedrock limits tokens and requests per minute for the whole AWS account, so when many people finish at
// once a request can be refused for a minute or so. The SDK's own retries wait a few seconds at most;
// these waits are longer and stop early enough to finish within the action's 10 minute timeout.
const RETRY_WAITS_MS = [15000, 30000, 60000, 60000, 60000]
const RETRY_BUDGET_MS = 5 * 60 * 1000
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504, 529])

/** True for throttling, overload and connection errors, which are worth sending again. */
function retryable (e) {
  const Anthropic = require('@anthropic-ai/sdk')
  return e instanceof Anthropic.APIConnectionError || (e instanceof Anthropic.APIError && RETRY_STATUSES.has(e.status))
}

/** analyze(), sent again after a wait when Bedrock is throttling or busy; the result adds attempts. */
async function analyzeWithRetry (args, opts = {}) {
  const { waits = RETRY_WAITS_MS, budgetMs = RETRY_BUDGET_MS, call = analyze } = opts
  const sleep = opts.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const started = Date.now()
  for (let attempt = 0; ; attempt++) {
    try {
      return { ...(await call(args)), attempts: attempt + 1 }
    } catch (e) {
      const wait = waits[attempt]
      if (!retryable(e) || wait === undefined || Date.now() - started + wait > budgetMs) throw e
      const jittered = Math.round(wait * (0.75 + Math.random() * 0.5)) // so waiting runs don't all return together
      console.log(`Bedrock ${e.status || e.name}; sending again in ${jittered} ms (attempt ${attempt + 2})`)
      await sleep(jittered)
    }
  }
}

// Bedrock's own error text, e.g. { Message: "..." }, kept short
const bedrockMessage = (e) => String((e.error && (e.error.Message || e.error.message)) || '').slice(0, 200)

/** A failure as a short message that is safe to store and show (never includes the key). */
function failureText (e) {
  const Anthropic = require('@anthropic-ai/sdk')
  // the Bedrock client throws the base SDK's error classes
  if (e instanceof Anthropic.AuthenticationError) return 'The API key was rejected by Amazon Bedrock. Replace it on the Settings page.'
  // Bedrock answers 403 both for a bad key and for missing model access; tell them apart by its message
  if (e instanceof Anthropic.PermissionDeniedError) {
    const said = bedrockMessage(e)
    if (/api key|security token|authenticat|expired|signature/i.test(said)) return `The API key was rejected by Amazon Bedrock (${said}). Replace it on the Settings page.`
    return `The API key is not allowed to use ${MODEL} in ${REGION}${said ? ` (${said})` : ''}. Check the key's permissions and model access in the AWS console.`
  }
  if (e instanceof Anthropic.RateLimitError) return 'Amazon Bedrock rate limit reached. Try again in a minute.'
  if (e instanceof Anthropic.BadRequestError) return `Amazon Bedrock rejected the request: ${String(e.message).slice(0, 300)}`
  if (e instanceof Anthropic.APIError && e.status) return `Amazon Bedrock error ${e.status}. Try again later.`
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach Amazon Bedrock. Try again later.'
  return 'The analysis failed.'
}

/** An analysis as the viewer sees it; a stuck queued/running record is reported as failed. */
function publicAnalysis (d, now = Date.now()) {
  const stale = (d.status === 'queued' || d.status === 'running') && now - Date.parse(d.createdAt) > STALE_MS
  return {
    analysisId: d.analysisId,
    responseId: d.responseId,
    status: stale ? 'failed' : d.status,
    error: stale ? 'The analysis did not finish. Try again.' : (d.error || ''),
    promptId: d.promptId,
    promptName: d.promptName,
    trigger: d.trigger || 'manual',
    skillName: d.skillName || '',
    latencyMs: typeof d.latencyMs === 'number' ? d.latencyMs : null,
    model: d.model || MODEL,
    output: d.output || '',
    stopReason: d.stopReason || '',
    usage: d.usage || null,
    input: d.input,
    createdAt: d.createdAt,
    createdBy: d.createdBy || '',
    finishedAt: d.finishedAt || null
  }
}

module.exports = {
  STALE_MS,
  ANALYSES_COLLECTION,
  ANALYSES_INDEXES,
  STATUSES,
  TRIGGERS,
  WRAPUP_PROMPT,
  profileLines,
  computedFacts,
  attendeeLines,
  attendeeSummary,
  unfenceHtml,
  deckDocument,
  MODEL,
  REGION,
  buildInput,
  userMessage,
  analyze,
  analyzeWithRetry,
  failureText,
  publicAnalysis
}
