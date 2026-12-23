// Runs one AI analysis in the background: invoked (non-blocking) by assessments-admin and guided-discovery with
// { analysisId } after they stored the input and prompt on the record. Decrypts the Amazon Bedrock API
// key with the private key (this is the only action that has it), calls Claude on Bedrock and
// stores the reply, or a short failure message, on the record. Not a web action.
// The content MCP server invokes it with { analysisId, test: true } for a test guide, which has its own records
// (lib/guide-tests.js) and never touches the real ones. Only where the content-mcp feature is on.
const { withDb, findOneOrNull } = require('../lib/db')
const settings = require('../lib/settings')
const ai = require('../lib/ai')
const features = require('../lib/features')
const guideTests = require('../lib/guide-tests')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// A real analysis: { doc, sending, save } or { refused }.
async function openAnalysis (client, analysisId) {
  const col = client.collection(ai.ANALYSES_COLLECTION)
  const doc = await findOneOrNull(col, { analysisId })
  if (!doc) return { refused: 'not found' }
  if (doc.status !== 'queued') return { refused: `already ${doc.status}` }
  await col.updateOne({ analysisId }, { $set: { status: 'running', startedAt: new Date().toISOString() } })
  return {
    doc,
    sending: async () => {},
    save: (fields) => col.updateOne({ analysisId }, { $set: fields })
  }
}

const MAX_TEST_OUTPUT = 2000000 // characters; far more than a preview link can show

// The same for a test guide. It says why it failed as a word, not as text that names settings, and whether the request
// was sent to Claude, because only then it counts for the person's daily limit.
async function openTest (client, id) {
  const doc = await guideTests.claim(client, id)
  if (!doc) return { refused: 'no test to run' }
  return {
    doc,
    sending: () => guideTests.update(client, id, { reached: true }),
    save: ({ error, rawOutput, ...fields }, { reason, reached } = {}) => {
      const tooLarge = String(fields.output || '').length > MAX_TEST_OUTPUT
      if (tooLarge) delete fields.output
      return guideTests.update(client, id, {
        ...fields,
        ...(tooLarge ? { status: 'failed', reason: 'too-large' } : reason ? { reason } : {}),
        ...(reached === false ? { reached } : {})
      })
    }
  }
}

// Refused by Amazon before Claude did anything, so without usage.
const isRefusal = (e) => typeof e.status === 'number' && e.status >= 400 && e.status < 500

async function main (params) {
  const isTest = params.test === true
  if (isTest && !features.enabled(features.CONTENT_MCP)) return { ok: false, error: 'not found' }
  const analysisId = String(params.analysisId || '')
  if (!UUID_RE.test(analysisId)) return { ok: false, error: 'invalid analysisId' }
  return withDb(params, async (client) => {
    const { doc, sending, save, refused } = await (isTest ? openTest : openAnalysis)(client, analysisId)
    if (refused) return { ok: false, error: refused }

    const started = Date.now()
    const finish = async (fields, test) => {
      await save({ ...fields, latencyMs: Date.now() - started, finishedAt: new Date().toISOString() }, test)
      return { ok: fields.status === 'done', analysisId, status: fields.status }
    }

    const saved = await findOneOrNull(client.collection(settings.SETTINGS_COLLECTION), { key: settings.AI_KEY })
    if (!settings.hasKey(saved)) return finish({ status: 'failed', error: 'No API key is saved. Add one on the Settings page.' }, { reason: 'key' })
    let apiKey
    try {
      apiKey = settings.decrypt(saved.apiKey, params.aiKeyPrivate)
    } catch (e) {
      console.error('ai-analysis could not decrypt the API key:', e.message)
      return finish({ status: 'failed', error: 'The saved API key could not be decrypted. Save it again on the Settings page.' }, { reason: 'key' })
    }

    await sending()
    try {
      const res = await ai.analyzeWithRetry({ apiKey, input: doc.input, promptText: doc.promptText, systemText: doc.systemText })
      console.log('ai-analysis', analysisId, res.model, res.stopReason, JSON.stringify(res.usage), `attempts ${res.attempts}`)
      if (res.stopReason === 'refusal') return finish({ status: 'failed', error: 'Claude declined this request.', model: res.model, stopReason: res.stopReason, usage: res.usage }, { reason: 'declined' })
      let output = ai.unfenceHtml(res.text)
      let rawOutput = output !== res.text ? res.text : undefined
      if (doc.templateText) {
        // the reply is JSON; the document is the template filled with it
        rawOutput = res.text
        try {
          output = require('../lib/template').render(doc.templateText, require('../lib/template').extractJson(res.text), doc.computed)
        } catch (e) {
          console.error('ai-analysis could not fill the template:', e.message)
          return finish({ status: 'failed', error: `Claude's reply could not be placed in the template: ${e.message}.`, rawOutput, model: res.model, stopReason: res.stopReason, usage: res.usage }, { reason: 'template' })
        }
      }
      return finish({
        status: 'done',
        output,
        ...(rawOutput !== undefined ? { rawOutput } : {}),
        model: res.model,
        stopReason: res.stopReason,
        usage: res.usage,
        ...(res.stopReason === 'max_tokens' ? { error: 'The reply hit the length limit and may be cut off.' } : {})
      })
    } catch (e) {
      console.error('ai-analysis failed:', e.name, e.status, e.message)
      return finish({ status: 'failed', error: ai.failureText(e) }, isRefusal(e) ? { reason: e.status === 429 ? 'busy' : 'refused', reached: false } : { reason: 'service' })
    }
  })
}

exports.main = main
