// Bringing published content from Stage to Production: two databases, connected through a fetch that hands Production's request to
// the same mcp action running as Stage.
jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const { withDb } = require('../actions/lib/db')
const bank = require('../actions/lib/questions')
const { ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')
const { main } = require('../actions/mcp')
const { environments, environmentOf, stageFor, hasFeature } = require('../environments')
const { fakeDb } = require('./fixtures/versions-db')
const { SECRET, contentData } = require('./fixtures/content-db')
const { SHARED: sharing } = require('./fixtures/features')

const [ADA, BEN] = ['ada@example.com', 'ben@example.com']
const TOKEN = 'very-secret-token'
const SECRETS = {} // each deployment has a client secret of its own
const spaces = environments().filter((e) => hasFeature(e.org, 'content-mcp'))
const STAGE = spaces.find((e) => e.target === 'stage').namespace
const PROD = spaces.find((e) => e.target === 'production').namespace
Object.assign(SECRETS, { [STAGE]: 'stage-client-secret', [PROD]: 'client-secret' })
const OLD = environments().filter((e) => !hasFeature(e.org, 'content-mcp')).map((e) => e.namespace)
const HOST = environmentOf(STAGE).host
const SG = sharing ? 'cja' : 'self-guided' // as people name it
const SET = sharing ? 'facilitator-led' : 'self-guided' // as it is stored
const SKILL = sharing ? 'skill_self_guided' : 'skill'
const LEFTOVER = 'stage-test-is-there-anything-else-you-want-to-tell'
const saved = { ns: process.env.__OW_NAMESPACE, fetch: global.fetch }

let dbs
let email
let asked // the requests to Stage
let onStage // replaces Stage's reply when set
let turn

beforeEach(() => {
  dbs = {}
  for (const [ns, prompt] of [[STAGE, '11111111-1111-4111-8111-111111111111'], [PROD, '22222222-2222-4222-8222-222222222222']]) {
    const data = contentData(ADA)
    data.app_settings[0].people.push({ email: BEN })
    data.ai_prompts[1].promptId = prompt
    dbs[ns] = fakeDb(data)
  }
  email = ADA
  asked = []
  onStage = null
  turn = Promise.resolve()
  ADMIN_ASSESSMENT_IDS.forEach((id) => bank.forget(id))
  process.env.__OW_NAMESPACE = PROD
  withDb.mockReset().mockImplementation((params, fn) => fn(dbs[process.env.__OW_NAMESPACE].client))
  global.fetch = jest.fn(async (url, options) => {
    if (String(url).includes('userinfo')) return { ok: true, status: 200, json: async () => ({ sub: email, name: email, email }) }
    asked.push({ url, options })
    if (onStage) {
      const reply = await onStage(url, options)
      if (reply) return reply
    }
    return stageReply(options)
  })
  ;['log', 'warn', 'error'].forEach((m) => jest.spyOn(console, m).mockImplementation(() => {}))
})
afterEach(() => {
  const logged = JSON.stringify(['log', 'warn', 'error'].map((m) => console[m].mock.calls))
  expect(logged).not.toContain(TOKEN)
  for (const db of Object.values(dbs)) expect(JSON.stringify([...db.data.keys()].map((c) => db.list(c)))).not.toContain(TOKEN)
  jest.restoreAllMocks()
  if (saved.ns === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = saved.ns
  global.fetch = saved.fetch
})

/* ---- helpers ---- */

/** Runs fn as another deployment, one at a time: the namespace is the process's. */
const as = (ns, fn) => {
  const run = turn.then(async () => {
    const before = process.env.__OW_NAMESPACE
    process.env.__OW_NAMESPACE = ns
    try { return await fn() } finally { process.env.__OW_NAMESPACE = before }
  })
  turn = run.catch(() => {})
  return run
}
const headers = () => ({ authorization: `Bearer ${TOKEN}` })
const post = (path, body, more = {}) => main({ clientSecret: SECRETS[process.env.__OW_NAMESPACE] || 'other', __ow_method: 'post', __ow_path: path, __ow_headers: headers(), __ow_body: Buffer.from(JSON.stringify(body)).toString('base64'), ...more })
const partsOf = (r) => { const { statusCode, body, headers: h } = r.error || r; return { status: statusCode, body, headers: h } }
const response = (body, { status = 200, type = 'application/json' } = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } })
const stageReply = async (options) => {
  const r = partsOf(await as(STAGE, () => main({ clientSecret: SECRETS[STAGE], __ow_method: 'post', __ow_path: '/export', __ow_headers: options.headers, __ow_body: Buffer.from(options.body).toString('base64') })))
  return response(r.body, { status: r.status })
}
const rpc = async (method, params) => (await post('', { jsonrpc: '2.0', id: 1, method, params })).body.result
/** A Stage copy code for whoever is signed in, as Stage's tool gives it. */
const CODE = /stagecopy\.[\w-]+\.\d+\.[\w-]+/
const newCode = async () => CODE.exec(await as(STAGE, () => ok('prepare_stage_copy')))[0]
const call = async (name, given = {}) => {
  const needsCode = ['show_stage_comparison', 'copy_from_stage'].includes(name) && process.env.__OW_NAMESPACE === PROD
  const args = needsCode && !('stage_code' in given) ? { ...given, stage_code: await newCode() } : given
  const { content, isError } = await rpc('tools/call', { name, arguments: args })
  const { text } = content[0]
  for (const bad of [TOKEN, SECRET, 'undefined', '[object', 'NaN']) expect(text).not.toContain(bad)
  return { text, isError: Boolean(isError) }
}
const ok = async (name, args) => {
  const r = await call(name, args)
  expect({ ...r, isError: r.isError && r.text }).toMatchObject({ isError: false })
  return r.text
}
const no = async (name, args) => {
  const r = await call(name, args)
  expect(r).toMatchObject({ isError: true })
  return r.text
}
const onStageDo = (name, args) => as(STAGE, () => ok(name, args))
const draftIn = (text) => /draft\.[\w-]+\.[0-9a-f]{8}/.exec(text)[0]
const codeIn = (text) => /stage\.[\w-]+\.[0-9a-f]{8}/.exec(text)[0]
const compare = async (assessment = SG) => {
  const text = await ok('show_stage_comparison', { assessment })
  return { text, code: (/stage\.[\w-]+\.[0-9a-f]{8}/.exec(text) || [])[0] }
}
const copy = (args) => ok('copy_from_stage', { assessment: SG, ...args })
const wrong = (args) => no('copy_from_stage', { assessment: SG, ...args })

const question = (ns, id, assessment = SET) => dbs[ns].live(id, assessment)
const change = (ns, id, set, assessment = SET) => dbs[ns].client.collection('assessment_questions').updateOne({ assessment, questionId: id }, { $set: { ...set, updatedBy: BEN, updatedAt: '2026-06-01T10:00:00.000Z' } })
const insert = (ns, doc) => dbs[ns].client.collection('assessment_questions').insertOne({ ...question(ns, 'needs'), _id: undefined, options: [], help: '', required: false, display: 'text', order: 90, updatedBy: BEN, updatedAt: '2026-06-01T10:00:00.000Z', ...doc })
const setSetting = (ns, key, set) => {
  const col = dbs[ns].client.collection('app_settings')
  const doc = { key, ...set, updatedBy: BEN, updatedAt: '2026-06-01T10:00:00.000Z' }
  return dbs[ns].setting(key) ? col.updateOne({ key }, { $set: doc }) : col.insertOne(doc)
}
const LIVE = ['assessment_questions', 'app_settings', 'ai_prompts']
const live = (ns) => JSON.stringify(LIVE.map((c) => dbs[ns].list(c).filter((d) => d.key !== 'mcp-access')))
const drafts = (ns = PROD) => (dbs[ns].data.has('content_versions') ? dbs[ns].list('content_versions') : []).filter((v) => v.record === 'draft' && v.status === 'draft')
const everything = (ns) => JSON.stringify([...dbs[ns].data.keys()].map((c) => dbs[ns].list(c)).map((l) => l.filter((d) => d.key !== 'mcp-access')))
const contentOf = (d) => (typeof d.content === 'string' ? JSON.parse(d.content) : d.content)
const draftQuestion = (id) => contentOf(drafts().find((d) => d.kind === 'questions')).questions.find((q) => q.questionId === id)

/* ---- where it exists, and who may use it ---- */

test('only Production of an org with the features has the tools, and only its Stage gives codes and has the export', async () => {
  const names = async (ns) => { process.env.__OW_NAMESPACE = ns; return (await rpc('tools/list')).tools }
  const tools = ['show_stage_comparison', 'copy_from_stage']
  const [prod, stage] = [await names(PROD), await names(STAGE)]
  const only = (a, b) => a.filter((t) => !b.some((x) => x.name === t.name)).map((t) => t.name)
  expect(only(prod, stage)).toEqual(tools)
  expect(only(stage, prod)).toEqual(['prepare_stage_copy'])
  expect(stage.find((t) => t.name === 'prepare_stage_copy')).toMatchObject({ annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: { additionalProperties: false } })
  // each side's words lead to the other
  for (const name of tools) expect(prod.find((t) => t.name === name).description).toContain('prepare_stage_copy')
  for (const name of tools) expect(stage.find((t) => t.name === 'prepare_stage_copy').description).toContain(name)

  const instructions = async (ns) => { process.env.__OW_NAMESPACE = ns; return (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).instructions }
  for (const ns of [PROD, STAGE]) for (const name of [...tools, 'prepare_stage_copy']) expect(await instructions(ns)).toContain(name)

  const code = await newCode()
  process.env.__OW_NAMESPACE = STAGE
  expect(await rpc('tools/call', { name: 'copy_from_stage', arguments: {} }) || {}).not.toMatchObject({ isError: false })
  process.env.__OW_NAMESPACE = PROD
  expect(await rpc('tools/call', { name: 'prepare_stage_copy', arguments: {} }) || {}).not.toMatchObject({ isError: false })
  for (const ns of [PROD, ...OLD]) {
    process.env.__OW_NAMESPACE = ns
    expect(partsOf(await post('/export', { format: 2, code })).status).toBe(404)
    if (ns !== PROD) expect(stageFor(ns) && hasFeature(stageFor(ns).org, 'content-mcp')).toBeFalsy()
  }
  process.env.__OW_NAMESPACE = STAGE
  for (const method of ['get', 'put', 'delete']) expect(partsOf(await post('/export', { format: 2, code }, { __ow_method: method })).status).toBeGreaterThanOrEqual(400)
  expect(partsOf(await post('/export', { format: 2, code })).status).toBe(200)
})

test('the export takes only a code, refuses bad requests and other formats, and never gives private data', async () => {
  const code = await newCode()
  process.env.__OW_NAMESPACE = STAGE
  const ask = async (body, more) => partsOf(await post('/export', body, more))
  global.fetch.mockClear()
  // a sign-in opens nothing and isn't even looked at
  expect(await ask({ format: 2 })).toMatchObject({ status: 400, body: { error: 'invalid_code' } })
  expect(await ask({ format: 2, code: TOKEN })).toMatchObject({ status: 400, body: { error: 'invalid_code' } })
  expect((await ask({ format: 2, code }, { __ow_headers: {} })).status).toBe(200)
  expect((await ask({ format: 2 }, { __ow_headers: { authorization: `Bearer ${TOKEN}` }, __ow_query: `code=${code}`, code })).status).toBe(400)
  expect(global.fetch).not.toHaveBeenCalled()

  expect(await ask({ format: 99, code })).toMatchObject({ status: 400, body: { error: 'format', format: 2 } })
  for (const body of [[], 'x', { format: 2, code, item: 'skill' }, { format: 2, code, item: { kind: 'ai', key: '' } }, { format: 2, code, item: { kind: 'skill', key: '../x' } }]) {
    expect((await ask(body)).status).toBe(400)
  }
  expect((await ask({ format: 2, code }, { clientSecret: undefined })).status).toBe(502)
  const replies = [await ask({ format: 2, code })]
  for (const { kind, key } of replies[0].body.items) replies.push(await ask({ format: 2, code, item: { kind, key } }))
  expect(replies.length).toBeGreaterThan(5)
  replies.forEach((x) => {
    expect(x.status).toBe(200)
    expect(JSON.stringify(x.body)).not.toContain(SECRET)
  })
})

test('Production sends its own Stage the code and nothing of the sign-in, whatever address is pasted with it', async () => {
  const code = await newCode()
  for (const pasted of [code, `https://evil.example.com/export?code=${code}`, `The code: ${code}\nhost: https://evil.example.com ${TOKEN}`]) {
    await ok('show_stage_comparison', { assessment: SG, stage_code: pasted })
  }
  expect(HOST).toMatch(/^https:\/\//)
  expect(asked.length).toBeGreaterThan(3)
  asked.forEach(({ url, options }) => {
    expect(url).toBe(`${HOST}/api/v1/web/marketingprototype/mcp/export`)
    expect(options).toMatchObject({ method: 'POST', redirect: 'manual' })
    expect(Object.keys(options.headers).sort()).toEqual(['accept', 'content-type'])
    expect(options.signal).toBeInstanceOf(AbortSignal)
    const { item, ...rest } = JSON.parse(options.body)
    expect(rest).toEqual({ format: 2, code })
    expect(JSON.stringify([url, options])).not.toMatch(/authorization|bearer|very-secret-token|evil/i)
  })
})

test('a missing, mistyped, foreign or expired code is explained with what to do next', async () => {
  const code = await newCode()
  const refused = async (stage_code, words, requests = 0) => {
    asked = []
    const text = await no('show_stage_comparison', { stage_code })
    expect(text).toContain(words)
    expect(text).toContain('prepare_stage_copy')
    expect(asked).toHaveLength(requests)
  }
  asked = []
  expect((await rpc('tools/call', { name: 'show_stage_comparison', arguments: {} })).content[0].text).toMatch(/needs a Stage copy code first[^]*prepare_stage_copy/)
  await refused('  ', 'needs a Stage copy code first')
  await refused(code.slice(0, -1), 'isn\'t complete')
  await refused(`${code.slice(0, -5)}AAAAA`, 'isn\'t complete', 1)
  const parts = code.split('.')
  await refused([parts[0], parts[1], Number(parts[2]) + 600, parts[3]].join('.'), 'isn\'t complete', 1)
  email = BEN
  const bens = await newCode()
  email = ADA
  await refused(bens, 'another person')

  await change(STAGE, 'needs', { title: 'New?' })
  const { code: comparison } = await compare()
  const now = Date.now()
  const clock = jest.spyOn(Date, 'now')
  clock.mockReturnValue(now + 14 * 60 * 1000)
  await ok('show_stage_comparison', { stage_code: code })
  clock.mockReturnValue(now + 15 * 60 * 1000 + 1000)
  await refused(code, 'has expired', 1)
  expect(await wrong({ parts: ['questions'], comparison, stage_code: code })).toContain('has expired')
  expect(drafts()).toEqual([])
  // a new one goes on with the comparison there was
  await copy({ parts: ['questions'], comparison })
  expect(drafts()).toHaveLength(1)
})

test('codes and signed links can\'t be used for each other, or on another deployment', async () => {
  const code = await newCode()
  const [, owner, expires, signature] = code.split('.')
  const params = { clientSecret: SECRETS[STAGE] }
  const upload = await onStageDo('get_question_upload_link', { assessment: SG })
  const download = await onStageDo('list_question_downloads')
  await onStageDo('add_questions', { assessment: SG, questions: [{ title: 'A draft?', type: 'text', section: question(STAGE, 'needs').section }] })
  const page = await onStageDo('show_page_preview', { assessment: SG })
  await onStageDo('update_template', { assessment: SG, applies_to: 'shared', text: '<p>{{headline}}</p>' })
  const template = await onStageDo('show_template_preview', { assessment: 'self-guided' })
  const links = [upload, download, page, template].flatMap((t) => t.match(/https:\/\/[^\s)"'<>]+\/mcp\/[^\s)"'<>]+/g) || [])
  expect(new Set(links.map((l) => new URL(l).pathname.split('/mcp/')[1].match(/^(previews\/\w+|\w+)/)[0])).size).toBe(4)
  process.env.__OW_NAMESPACE = STAGE
  for (const link of links) {
    const path = new URL(link).pathname.split('/mcp')[1]
    const get = async (p) => partsOf(await main({ ...params, __ow_method: 'get', __ow_path: p, __ow_headers: {} })).status
    expect([400, 404]).not.toContain(await get(path)) // the page preview gets no further here, as it has no page to fetch
    const theirs = path.split('/').pop()
    expect(theirs).toMatch(/^[\w-]{43}$/)
    // their signature in a code, and the code's in their place
    expect(partsOf(await post('/export', { format: 2, code: `stagecopy.${owner}.${expires}.${theirs}` }))).toMatchObject({ status: 400, body: { error: 'invalid_code' } })
    expect([400, 404]).toContain(await get(path.replace(theirs, signature)))
  }
  // a code that Production's secret made is no good on Stage
  const other = require('../actions/mcp/stage/code').newCode({ clientSecret: SECRETS[PROD] }, { sub: ADA }, STAGE)
  expect(partsOf(await post('/export', { format: 2, code: other })).body).toEqual({ error: 'invalid_code' })
  const elsewhere = require('../actions/mcp/stage/code').newCode(params, { sub: ADA }, PROD)
  expect(partsOf(await post('/export', { format: 2, code: elsewhere })).body).toEqual({ error: 'invalid_code' })
})

test('someone who is on the list of only one of the two is told which one is missing', async () => {
  const setPeople = async (ns, change) => {
    const row = dbs[ns].list('app_settings').find((d) => d.key === 'mcp-access')
    await dbs[ns].client.collection('app_settings').updateOne({ key: 'mcp-access' }, { $set: { people: change(row.people) } })
  }
  // on Stage only
  email = 'carl@example.com'
  await setPeople(STAGE, (people) => [...people, { email }])
  const code = await newCode()
  asked = []
  for (const text of [await no('show_stage_comparison', { stage_code: code }), await no('copy_from_stage', { stage_code: code, assessment: SG, parts: ['questions'], comparison: 'x' })]) {
    expect(text).toContain('don\'t have access')
    expect(text).toContain('This is about Marketing Production')
    expect(text).toContain('on both')
  }
  expect(asked).toEqual([])

  // on Production only: no code, and a code made before no longer works
  email = BEN
  const bens = await newCode()
  await setPeople(STAGE, (people) => people.filter((p) => p.email !== BEN))
  expect(await as(STAGE, () => no('prepare_stage_copy'))).toContain('This is about Marketing Stage')
  const text = await no('show_stage_comparison', { stage_code: bens })
  expect(text).toContain('don\'t have access on Marketing Stage any more')
  expect(drafts()).toEqual([])
})

/* ---- comparing ---- */

test('the list says for every assessment what is the same and what isn\'t, and changes nothing', async () => {
  let text = await ok('show_stage_comparison')
  expect(text).not.toContain('not identical')
  await change(STAGE, 'needs', { title: 'What do you need most?' })
  await setSetting(PROD, 'skill:self-guided', { name: 'Own', text: 'Only here', files: [] })
  await as(STAGE, () => ok('update_prompt', { name: 'A draft' }))
  const before = [everything(STAGE), everything(PROD)]
  text = await ok('show_stage_comparison')
  expect(text).toContain('Questions: not identical')
  expect(text).toMatch(/Skill[^\n]*: only on Marketing Production/)
  expect(text).toMatch(/Open draft on Marketing Stage, not included: last changed by/)
  expect([everything(STAGE), everything(PROD)]).toEqual(before)
})

test('the details show the texts of both, who changed what, and that a Stage draft isn\'t included', async () => {
  const { title } = question(PROD, 'needs')
  await change(STAGE, 'needs', { title: 'What do you need most?' })
  await onStageDo('update_questions', { assessment: SG, changes: [{ question: 'success', title: 'Draft words only' }] })
  const before = [everything(STAGE), everything(PROD)]
  const { text, code } = await compare()
  expect(text).toContain(title)
  expect(text).toContain('What do you need most?')
  expect(text).toContain(BEN)
  expect(text).toContain('NOT INCLUDED')
  expect(text).not.toContain('Draft words only')
  expect(code).toBeTruthy()
  expect([everything(STAGE), everything(PROD)]).toEqual(before)
})

test('a long comparison comes in pages that belong together', async () => {
  await setSetting(STAGE, 'skill', { name: 'Long', text: Array.from({ length: 1400 }, (x, i) => `Line ${i} of the new skill.\n`).join(''), files: [] })
  const args = { assessment: 'shared_content' }
  const first = await ok('show_stage_comparison', args)
  expect(first).toMatch(/[Pp]age 1 of/)
  const comparison = codeIn(first)
  expect(first + await ok('show_stage_comparison', { ...args, page: 2, comparison })).toContain('Line 1399 of the new skill.') // nothing is left out
  expect(await no('show_stage_comparison', { ...args, page: 2 })).toContain('comparison code')
  expect(await ok('show_stage_comparison', { ...args, page: 2, comparison })).toContain(comparison)
  await setSetting(STAGE, 'skill', { text: 'Short' })
  expect(await no('show_stage_comparison', { ...args, page: 2, comparison })).toContain('changed since')
})

test('an unknown assessment or part is refused with what there is', async () => {
  expect(await no('show_stage_comparison', { assessment: 'nothing-like-it' })).toContain('shared_content')
  await change(STAGE, 'needs', { title: 'New?' })
  const { code } = await compare()
  expect(await wrong({ parts: ['prompt'], comparison: code })).toContain('no such part')
  expect(await no('copy_from_stage', { assessment: 'shared_content', parts: ['prompt'], comparison: code })).toContain('another assessment')
  expect(await wrong({ parts: ['questions'], comparison: 'stage.abc.12345678' })).toContain('show_stage_comparison')
  expect(drafts()).toEqual([])
})

/* ---- copying questions ---- */

test('questions are saved as a draft, published only as usual, and are then the same', async () => {
  await change(STAGE, 'needs', { title: 'What do you need most?' })
  await insert(STAGE, { questionId: 'brand-new', title: 'Anything new?', help: 'Tell us', required: true })
  const { code } = await compare()
  const stage = everything(STAGE)
  const before = live(PROD)
  const text = await copy({ parts: ['questions'], comparison: code })
  expect(text).toContain('Marketing Stage wasn\'t changed, and nothing is live on Marketing Production yet')
  expect(live(PROD)).toBe(before)
  expect(everything(STAGE)).toBe(stage)
  expect(drafts()).toHaveLength(1)
  expect(drafts()[0].editor || drafts()[0].updatedBy).toBeTruthy()
  expect(draftQuestion('brand-new')).toMatchObject({ title: 'Anything new?', required: true, display: 'text' })

  // the same again saves nothing twice
  const again = await copy({ parts: ['questions'], comparison: code })
  expect(again).toContain('already')
  expect(drafts()).toHaveLength(1)

  await ok('publish_draft', { draft: draftIn(await ok('show_draft', { what: 'questions', assessment: SG })) })
  expect(question(PROD, 'needs').title).toBe('What do you need most?')
  expect(question(PROD, 'brand-new').title).toBe('Anything new?')
  expect((await compare()).text).toContain('There is nothing to copy')
})

test('nothing is deleted: what only Production has stays and is listed, also single answers', async () => {
  await insert(PROD, { questionId: 'only-here', title: 'Only on Production?' })
  const withOptions = dbs[PROD].list('assessment_questions').find((q) => q.assessment === SET && (q.options || []).length > 2 && !q.itemsFrom && !q.retired)
  const id = withOptions.questionId
  const [first, ...rest] = question(STAGE, id).options
  await change(STAGE, id, { options: [...rest.map((o, i) => (i ? o : { ...o, label: 'Better words' })), { id: 'fresh-answer', label: 'Fresh answer' }] })
  const { text, code } = await compare()
  expect(text).toContain('ONLY ON PRODUCTION (kept as they are)')
  expect(text).toContain('only-here')
  expect(text).toContain('ANSWERS TO CHOOSE FROM THAT ONLY PRODUCTION HAS')
  await copy({ parts: ['questions'], comparison: code })
  expect(draftQuestion('only-here')).toMatchObject({ title: 'Only on Production?' })
  const options = draftQuestion(id).options
  expect(options.map((o) => o.id).sort()).toEqual([...withOptions.options.map((o) => o.id), 'fresh-answer'].sort())
  expect(options.find((o) => o.id === first.id).label).toBe(first.label)
  expect(options.find((o) => o.id === rest[0].id).label).toBe('Better words')
})

test('a test question that is retired on Stage and never was on Production is left out and mentioned', async () => {
  await insert(STAGE, { questionId: LEFTOVER, title: 'Stage test: is there anything else?', retired: true })
  await change(STAGE, 'needs', { title: 'New?' })
  const { text, code } = await compare()
  expect(text).toContain('RETIRED ON STAGE AND NEVER ON PRODUCTION (left out)')
  expect(text).toContain(LEFTOVER)
  await copy({ parts: ['questions'], comparison: code })
  expect(draftQuestion(LEFTOVER)).toBeUndefined()
  expect(await wrong({ parts: ['questions'], comparison: code, apply_retired: [LEFTOVER] })).toContain(LEFTOVER)
})

test('retired differences are shown, and applied only for the questions that are named', async () => {
  await change(STAGE, 'needs', { retired: true })
  await change(PROD, 'success', { retired: true })
  const { text, code } = await compare()
  expect(text).toContain('retired on Stage, still asked on Production')
  expect(text).toContain('asked on Stage, retired on Production')
  expect(await copy({ parts: ['questions'], comparison: code })).toContain('nothing to copy')
  expect(drafts()).toEqual([])
  await copy({ parts: ['questions'], comparison: code, apply_retired: ['needs'] })
  expect(draftQuestion('needs').retired).toBe(true)
  expect(draftQuestion('success').retired).toBe(true)
})

test('a key that is another question on Production stays Production\'s, and the rest is copied', async () => {
  await insert(STAGE, { questionId: 'clash', title: 'Stage\'s own', display: 'chips-single', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] })
  await insert(PROD, { questionId: 'clash', title: 'Production\'s own' })
  await change(STAGE, 'needs', { title: 'New?' })
  const { text, code } = await compare()
  expect(text).toContain('CAN\'T BE COPIED')
  await copy({ parts: ['questions'], comparison: code })
  expect(draftQuestion('clash')).toMatchObject({ title: 'Production\'s own', display: 'text' })
  expect(draftQuestion('needs').title).toBe('New?')
})

test('a copied draft can be thrown away, corrected on Stage and copied again under the same keys', async () => {
  await insert(STAGE, { questionId: 'brand-new', title: 'With a tpyo?' })
  await copy({ parts: ['questions'], comparison: (await compare()).code })
  await ok('discard_draft', { draft: draftIn(await ok('show_draft', { what: 'questions', assessment: SG })) })
  await change(STAGE, 'brand-new', { title: 'Without a typo?' })
  await copy({ parts: ['questions'], comparison: (await compare()).code })
  expect(draftQuestion('brand-new').title).toBe('Without a typo?')
  const draft = draftIn(await ok('show_draft', { what: 'questions', assessment: SG }))
  const edited = await ok('update_questions', { assessment: SG, draft, changes: [{ question: 'needs', title: 'Also this?' }] })
  await ok('publish_draft', { draft: draftIn(edited) })
  expect(question(PROD, 'brand-new').title).toBe('Without a typo?')
})

test('two answers that would read the same are refused, and the rest is copied', async () => {
  const q = dbs[PROD].list('assessment_questions').find((x) => x.assessment === SET && (x.options || []).length > 2 && !x.itemsFrom && !x.retired)
  const [first, ...rest] = q.options
  // Production keeps the first answer, and Stage has its words under another key
  await change(STAGE, q.questionId, { options: [...rest, { id: 'same-words', label: ` ${first.label.toUpperCase()}` }] })
  await insert(STAGE, { questionId: 'twice', title: 'Twice?', display: 'chips-single', options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'yes' }] })
  await change(STAGE, 'success', { title: 'New?' })
  const { text, code } = await compare()
  const said = await copy({ parts: ['questions'], comparison: code })
  for (const reply of [text, said]) expect(reply.match(/There would be more than one option that reads/g)).toHaveLength(2)
  expect(draftQuestion(q.questionId).options).toEqual(q.options)
  expect(draftQuestion('twice')).toBeUndefined()
  expect(draftQuestion('success').title).toBe('New?')
})

test('questions and sections that would read like others are pointed out, and a section can\'t take another one\'s title', async () => {
  const { title } = question(PROD, 'needs')
  await insert(PROD, { questionId: 'here', title: 'Here?', section: 'here', sectionTitle: 'Same title', sectionOrder: 80 })
  await insert(STAGE, { questionId: 'twin', title: title.toUpperCase() })
  await insert(STAGE, { questionId: 'there', title: 'There?', section: 'there', sectionTitle: 'Same title', sectionOrder: 81 })
  const renamed = question(PROD, 'needs')
  for (const q of dbs[STAGE].list('assessment_questions').filter((x) => x.assessment === SET && x.section === renamed.section)) await change(STAGE, q.questionId, { sectionTitle: 'same title' })
  const { text, code } = await compare()
  const said = await copy({ parts: ['questions'], comparison: code })
  for (const reply of [text, said]) {
    expect(reply).toContain('There is already a question that reads')
    expect(reply).toContain('(key: needs)')
    expect(reply).toContain('People would see two sections with this title')
    expect(reply).toContain('can\'t get the title')
  }
  expect(draftQuestion('needs').sectionTitle).toBe(renamed.sectionTitle)
})

test('two sections can swap their titles', async () => {
  const both = [['one', 'First'], ['two', 'Second']]
  for (const [section, sectionTitle] of both) {
    await insert(PROD, { questionId: `in-${section}`, title: `In ${section}?`, section, sectionTitle, sectionOrder: 80 })
    await insert(STAGE, { questionId: `in-${section}`, title: `In ${section}?`, section, sectionTitle: sectionTitle === 'First' ? 'Second' : 'First', sectionOrder: 80 })
  }
  const { text, code } = await compare()
  expect(text).not.toContain('can\'t get the title')
  await copy({ parts: ['questions'], comparison: code })
  expect(both.map(([s]) => draftQuestion(`in-${s}`).sectionTitle)).toEqual(['Second', 'First'])
})

test('only what was copied can have a key from a draft that was thrown away; what people add to the draft gets a new one', async () => {
  const { section } = question(PROD, 'needs')
  const add = (title, draft) => ok('add_questions', { assessment: SG, ...(draft && { draft }), questions: [{ title, type: 'text', section }] })
  await ok('discard_draft', { draft: draftIn(await add('Which color?')) })
  await insert(STAGE, { questionId: 'brand-new', title: 'Anything new?' })
  await copy({ parts: ['questions'], comparison: (await compare()).code })
  const draft = draftIn(await ok('show_draft', { what: 'questions', assessment: SG }))
  await add('Which color!', draft)
  expect(draftQuestion('which-color')).toBeUndefined()
  expect(draftQuestion('which-color-2').title).toBe('Which color!')
  expect(draftQuestion('brand-new').title).toBe('Anything new?')
})

test('whatever the order on both sides, what was published is then the same', () => {
  const { planPart } = require('../actions/mcp/stage/plan')
  const { hashFor } = require('../actions/mcp/stage/format')
  const { toContent } = require('../actions/lib/versions-questions')
  let seed = 7
  const n = (max) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * max) }
  // the numbers of sections and questions are often the same or full of holes, as in old content
  const some = () => {
    const places = [n(5), n(5), n(5), n(5)]
    const ids = [...new Set(Array.from({ length: 2 + n(6) }, () => n(12)))]
    return toContent(ids.map((i) => ({ questionId: `q${i}`, section: `s${i % 4}`, sectionTitle: `S${i % 4}`, sectionOrder: places[i % 4], order: n(6), title: `Q${i}`, help: '', display: 'text', required: false, options: [], ...(n(8) === 0 && { retired: true }) })))
  }
  const plan = (stage, content) => planPart({ part: 'questions', kind: 'questions', key: SET }, { hash: hashFor('questions', stage), content: stage }, { live: { none: false, content } })
  for (let i = 0; i < 400; i += 1) {
    const stage = some()
    const first = plan(stage, some())
    if (first.status === 'copy') expect(plan(stage, first.content)).not.toMatchObject({ status: 'copy' })
  }
})

/* ---- refusals before saving ---- */

test('an open Production draft is never overwritten, and the refusal says whose it is', async () => {
  await change(STAGE, 'needs', { title: 'New?' })
  const { code } = await compare()
  email = BEN
  await ok('update_questions', { assessment: SG, changes: [{ question: 'success', title: 'Ben\'s work' }] })
  const before = everything(PROD)
  email = ADA
  const text = await wrong({ parts: ['everything'], comparison: code })
  expect(text).toContain(BEN)
  expect(text).toContain('Nothing was copied')
  expect(everything(PROD)).toBe(before)
  expect((await compare()).text).toContain('never overwritten')
})

test.each([['Stage', STAGE], ['Production', PROD]])('it is refused when %s changed after the comparison', async (name, ns) => {
  await change(STAGE, 'needs', { title: 'New?' })
  const { code } = await compare()
  await change(ns, 'success', { title: 'Changed since' })
  expect(await wrong({ parts: ['questions'], comparison: code })).toContain(`Questions on Marketing ${name}`)
  expect(drafts()).toEqual([])
})

test('a change on Production while the copy runs is never lost', async () => {
  const start = async () => {
    dbs[PROD] = fakeDb(contentData(ADA))
    return (await compare()).code
  }
  await change(STAGE, 'needs', { title: 'New?' })
  const said = []
  for (let n = 1, reached = true; reached; n += 1) {
    const comparison = await start()
    const db = dbs[PROD]
    let reads = 0
    reached = false
    db.readHook = () => {
      if (process.env.__OW_NAMESPACE !== PROD || (reads += 1) !== n) return
      reached = true
      db.data.get('assessment_questions').find((q) => q.assessment === SET && q.questionId === 'success').title = 'At this moment'
    }
    const r = await call('copy_from_stage', { assessment: SG, parts: ['questions'], comparison })
    db.readHook = null
    if (r.isError) {
      said.push(r.text)
      expect(drafts()).toEqual([])
    } else if (reached) {
      const kept = draftQuestion('success').title === 'At this moment'
      const published = await call('publish_draft', { draft: draftIn(r.text) })
      expect(kept || published.isError).toBe(true)
    }
  }
  expect(said.some((t) => t.includes('changed since the comparison'))).toBe(true)
  expect(said.some((t) => t.includes('changed at this moment'))).toBe(true)
})

/* ---- skill, prompt, template ---- */

test('shared texts say who they affect, and keep Production\'s own prompt key', async () => {
  await setSetting(STAGE, 'skill', { text: 'Better shared skill' })
  const prompt = dbs[STAGE].list('ai_prompts').find((p) => p.name === 'Main prompt')
  await dbs[STAGE].client.collection('ai_prompts').updateOne({ promptId: prompt.promptId }, { $set: { text: 'Better prompt' } })
  const { text, code } = await compare('shared_content')
  expect(text).toContain('This is the shared skill.')
  expect(text).toContain('affects the wrap-up guide of every assessment')
  const done = await copy({ assessment: 'shared_content', parts: ['skill', 'prompt'], comparison: code })
  expect(done).toContain('2 drafts were saved')
  expect(contentOf(drafts().find((d) => d.kind === 'prompt'))).toMatchObject({ promptId: '22222222-2222-4222-8222-222222222222', text: 'Better prompt' })
  expect(contentOf(drafts().find((d) => d.kind === 'skill')).text).toBe('Better shared skill')
})

test('falling back to the shared skill never becomes an own copy by accident, and an own copy is announced', async () => {
  await setSetting(STAGE, 'skill', { text: 'Better shared skill' })
  await change(STAGE, 'needs', { title: 'New?' })
  let { code, text } = await compare()
  await copy({ parts: ['everything'], comparison: code })
  expect(drafts().map((d) => d.kind)).toEqual(['questions'])

  // Stage has its own, with the words of Production's shared skill
  const shared = dbs[PROD].setting('skill')
  await setSetting(STAGE, 'skill:self-guided', { name: shared.name, text: shared.text, files: shared.files })
  ;({ text } = await compare())
  expect(text).toContain('an own copy would no longer follow the shared skill')

  await setSetting(STAGE, 'skill:self-guided', { text: 'Words of its own' })
  ;({ text, code } = await compare())
  expect(text).toContain('IMPORTANT: Production has no skill of its own here')
  await copy({ parts: [SKILL], comparison: code })
  expect(contentOf(drafts().find((d) => d.kind === 'skill')).text).toBe('Words of its own')
})

test('when Stage follows the shared skill, Production\'s own one stays', async () => {
  await setSetting(PROD, 'skill:self-guided', { name: 'Own', text: 'Only here', files: [] })
  await change(STAGE, 'needs', { title: 'New?' })
  const { text, code } = await compare()
  expect(text).toContain('Only Production has one, and that stays')
  expect(await copy({ parts: [SKILL], comparison: code })).toContain('Nothing was saved')
  expect(drafts()).toEqual([])
})

test('a template is copied without showing its code', async () => {
  await setSetting(STAGE, 'template', { text: '<p>{{headline}}</p>' })
  const { code } = await compare('shared_content')
  await copy({ assessment: 'shared_content', parts: ['template'], comparison: code })
  expect(contentOf(drafts()[0]).text).toBe('<p>{{headline}}</p>')
})

test.each([
  ['<p>{{shout name}}</p>', 'uses "shout" as an instruction'],
  ['{{#nosuch a b}}x{{/nosuch}}', 'uses "nosuch" as an instruction']
])('a template that can\'t be filled is refused as update_template does: %s', async (text, words) => {
  await setSetting(STAGE, 'template', { text })
  await setSetting(STAGE, 'skill', { text: 'Better shared skill' })
  const by = await no('update_template', { assessment: SG, applies_to: 'shared', text })
  const { text: shown, code } = await compare('shared_content')
  for (const said of [by, shown, await copy({ assessment: 'shared_content', parts: ['template'], comparison: code })]) expect(said).toContain(words)
  expect(drafts()).toEqual([])
  // also next to parts that can be copied
  const said = await copy({ assessment: 'shared_content', parts: ['everything'], comparison: (await compare('shared_content')).code })
  expect(said).toContain(words)
  expect(drafts().map((d) => d.kind)).toEqual(['skill'])
})

test('a template gets the same warnings as by hand', async () => {
  const text = '<p>{{newfield}} {{computed.nothing}}</p>'
  await setSetting(PROD, 'template', { text: '<p>{{oldfield}}</p>' })
  await setSetting(STAGE, 'template', { text })
  const { text: shown, code } = await compare('shared_content')
  const said = await copy({ assessment: 'shared_content', parts: ['template'], comparison: code })
  await ok('discard_draft', { draft: draftIn(said) })
  const by = await ok('update_template', { assessment: SG, applies_to: 'shared', text })
  for (const words of ['"computed.nothing" doesn\'t exist', 'now also asked to write: newfield', 'no longer asked to write: oldfield']) {
    for (const reply of [by, shown, said]) expect(reply).toContain(words)
  }
})

test.each([
  ['an empty text', { text: ' ' }, /text/i],
  ['a file path that leads elsewhere', { files: [{ path: '../../etc', text: 'x' }] }, /\.\.\/\.\.\/etc/]
])('a shared skill with %s is refused with the reason', async (name, set, reason) => {
  await setSetting(STAGE, 'skill', set)
  await setSetting(STAGE, 'template', { text: '<p>{{other}}</p>' })
  const { text, code } = await compare('shared_content')
  expect(text).toMatch(reason)
  const said = await copy({ assessment: 'shared_content', parts: ['skill'], comparison: code })
  expect(said).toContain('can\'t be copied')
  expect(said.split('can\'t be copied')[1]).toMatch(reason)
  expect(drafts()).toEqual([])
})

/* ---- when something goes wrong ---- */

const whole = async (change) => { const r = await stageReply(asked[asked.length - 1].options); return response(change(await r.json())) }
test.each([
  ['Stage is down', () => { throw new TypeError('fetch failed') }, 'can\'t be reached'],
  ['a timeout', () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }) }, 'didn\'t answer in time'],
  ['an HTML error page', () => response('<html>503</html>', { status: 503, type: 'text/html' }), 'can\'t be reached'],
  ['an HTML page that says 200', () => response('<html>hello</html>', { type: 'text/html' }), 'can\'t be reached'],
  ['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://example.com' } }), 'can\'t be reached'],
  ['an older Stage', () => response({ error: 'not_found' }, { status: 404 }), 'older version'],
  ['a Stage that still asks for a sign-in', () => response({ error: 'invalid_token' }, { status: 401 }), 'older version'],
  ['another format', () => whole((r) => ({ ...r, format: 3 })), 'different versions'],
  ['a format that Stage refuses', () => response({ error: 'format', format: 3 }, { status: 400 }), 'different versions'],
  ['questions kept in another way', () => whole((r) => ({ ...r, sharing: !r.sharing })), 'in different ways'],
  ['a reply that isn\'t JSON', () => response('{"format":2,'), 'none of it was used'],
  ['a reply in another form', () => response({ format: 2, hello: 'there' }), 'none of it was used'],
  ['a reply with a dangerous name in it', () => response('{"format":2,"sharing":false,"__proto__":{"x":1},"assessments":[],"unpublished":[],"items":[]}'), 'none of it was used'],
  ['a reply that is too large', () => response(JSON.stringify({ format: 2, x: 'a'.repeat(1024 * 1024 + 1) })), 'too large']
])('%s: a plain refusal and nothing saved', async (name, reply, words) => {
  await change(STAGE, 'needs', { title: 'New?' })
  const { code } = await compare()
  const before = everything(PROD)
  onStage = reply
  expect(await no('show_stage_comparison')).toContain(words)
  expect(await wrong({ parts: ['questions'], comparison: code })).toContain(words)
  expect(everything(PROD)).toBe(before)
})

test('content that was altered on the way is refused', async () => {
  onStage = async (url, { body }) => (JSON.parse(body).item ? whole((r) => ({ ...r, item: { ...r.item, content: r.item.content && { ...r.item.content, text: 'Something else', questions: [] } } })) : null)
  expect(await no('show_stage_comparison', { assessment: SG })).toContain('none of it was used')
})

test('when saving stops halfway it says what is saved, and the same call saves the rest', async () => {
  await change(STAGE, 'needs', { title: 'New?' })
  await setSetting(STAGE, 'skill:self-guided', { name: 'Own', text: 'Words of its own', files: [] })
  const { code } = await compare()
  let broken = true
  const collection = dbs[PROD].client.collection
  dbs[PROD].client.collection = (name) => {
    const col = collection.call(dbs[PROD].client, name)
    if (name !== 'content_versions') return col
    return new Proxy(col, {
      get: (c, p) => (['insertOne', 'updateOne', 'findOneAndUpdate', 'replaceOne'].includes(p)
        ? (...a) => { if (broken && JSON.stringify(a).includes('Words of its own')) throw Error(`secret detail ${TOKEN}`); return c[p](...a) }
        : typeof c[p] === 'function' ? c[p].bind(c) : c[p])
    })
  }
  const text = await wrong({ parts: ['questions', SKILL], comparison: code })
  expect(text).toContain('Only a part was copied')
  expect(text).toContain('Saved as drafts: Questions')
  expect(text).toMatch(/Not saved: Skill/)
  expect(drafts().map((d) => d.kind)).toEqual(['questions'])
  broken = false
  const rest = await copy({ parts: ['questions', SKILL], comparison: code })
  expect(rest).toContain('left alone: Questions')
  expect(drafts().map((d) => d.kind).sort()).toEqual(['questions', 'skill'])
})

/* ---- added assessments ---- */

const NEW = 'adobe-target'
const inShared = sharing ? test : test.skip
const TEXTS = { name: 'Adobe Target', title: 'How well do you test?', intro: 'A few questions about testing.', guide_output: 'template' }

/** Makes an assessment on Stage, complete and live. */
async function makeOnStage (NEW = 'adobe-target', name = TEXTS.name) {
  await onStageDo('create_assessment', { ...TEXTS, name })
  await onStageDo('add_questions', { assessment: NEW, questions: [{ title: 'How often do you test?', type: 'single', new_section: 'Testing', options: ['Daily', 'Never'] }] })
  await onStageDo('update_skill', { assessment: NEW, name: 'Target', text: 'Write about testing.' })
  await onStageDo('update_template', { assessment: NEW, text: '<p>{{headline}}</p>' })
  const status = await onStageDo('show_assessment_status', { assessment: NEW })
  await onStageDo('publish_assessment', { publish_code: /whole\.[\w-]+\.[0-9a-f]{8}/.exec(status)[0] })
}

inShared('a whole added assessment gets the same key, starts as a draft and is public only after publish_assessment', async () => {
  await onStageDo('create_assessment', TEXTS)
  expect(await ok('show_stage_comparison')).toContain('STILL A DRAFT ON MARKETING STAGE')
  expect(await no('show_stage_comparison', { assessment: NEW })).toContain('has to be published there first')
  dbs[STAGE].data.delete('content_versions')
  dbs[STAGE].data.delete('assessment_catalog')

  await makeOnStage()
  expect(await ok('show_stage_comparison')).toContain('Only on Marketing Stage. It can be copied as a whole.')
  const { text, code } = await compare(NEW)
  expect(text).toContain('isn\'t on Marketing Production yet')
  expect(text).toContain('How often do you test?')
  expect(await no('copy_from_stage', { assessment: NEW, parts: ['questions'], comparison: code })).toContain('name_and_texts')
  const stage = everything(STAGE)
  const before = live(PROD)
  await copy({ assessment: NEW, parts: ['everything'], comparison: code })
  expect(everything(STAGE)).toBe(stage)
  expect(live(PROD)).toBe(before)
  expect(drafts().map((d) => d.kind).sort()).toEqual(['assessment', 'questions', 'skill', 'template'])
  expect(contentOf(drafts().find((d) => d.kind === 'assessment'))).toMatchObject({ name: 'Adobe Target', title: TEXTS.title, intro: TEXTS.intro, guideOutput: TEXTS.guide_output })
  expect(dbs[PROD].data.has('assessment_catalog') ? dbs[PROD].list('assessment_catalog') : []).toEqual([])

  const status = await ok('show_assessment_status', { assessment: NEW })
  await ok('publish_assessment', { publish_code: /whole\.[\w-]+\.[0-9a-f]{8}/.exec(status)[0] })
  const [mine, theirs] = [PROD, STAGE].map((ns) => dbs[ns].list('assessment_questions').filter((q) => q.assessment.startsWith(NEW)).map((q) => [q.assessment, q.questionId, q.options.map((o) => o.id)]))
  expect(mine).toEqual(theirs)
  expect((await compare(NEW)).text).toContain('There is nothing to copy')
})

inShared('an added assessment somebody is making on Production isn\'t overwritten, and can be copied after that is thrown away', async () => {
  await makeOnStage()
  // somebody is making the same one on Production
  const draft = draftIn(await ok('create_assessment', { ...TEXTS, title: 'Another title' }))
  let { text } = await compare(NEW)
  expect(text).not.toContain('CAN\'T BE COPIED. Tell')
  expect(text).toContain('never overwritten')
  await ok('discard_draft', { draft })

  // thrown away under this key and name: it is the same one, so it can be copied
  const { code } = await compare(NEW)
  await copy({ assessment: NEW, parts: ['name_and_texts'], comparison: code })
  expect(drafts().map((d) => d.kind)).toEqual(['assessment'])
  // and saving the rest later works with the same code
  await copy({ assessment: NEW, parts: ['everything'], comparison: code })
  expect(drafts()).toHaveLength(4)
})

inShared('a key that is another assessment on Production, or a name that is almost the same, is explained', async () => {
  await makeOnStage()
  await ok('create_assessment', { ...TEXTS })
  const stored = drafts().find((d) => d.kind === 'assessment')
  const set = (name) => { const c = { ...contentOf(stored), name }; return dbs[PROD].client.collection('content_versions').updateOne({ _id: stored._id }, { $set: { content: typeof stored.content === 'string' ? JSON.stringify(c) : c } }) }
  await set('Something Different')
  let { text, code } = await compare(NEW)
  expect(text).toContain('CAN\'T BE COPIED')
  expect(text).toContain('Something Different')
  expect(code).toBeUndefined()

  await makeOnStage('experiments', 'Experiments')
  await set('EXPERIMENTS!')
  ;({ text } = await compare('experiments'))
  expect(text).toContain('CAN\'T BE COPIED')
  expect(text).toContain('almost the same')
})

inShared('another guide output is pointed out as update_assessment does', async () => {
  await makeOnStage()
  await copy({ assessment: NEW, parts: ['everything'], comparison: (await compare(NEW)).code })
  const status = await ok('show_assessment_status', { assessment: NEW })
  await ok('publish_assessment', { publish_code: /whole\.[\w-]+\.[0-9a-f]{8}/.exec(status)[0] })
  const said = await onStageDo('update_assessment', { assessment: NEW, guide_output: 'plain' })
  await onStageDo('publish_draft', { draft: draftIn(said) })
  const { text, code } = await compare(NEW)
  const copied = await copy({ assessment: NEW, parts: ['name_and_texts'], comparison: code })
  for (const reply of [said, text, copied]) expect(reply).toContain('With plain output Claude lays out every guide itself')
})

/* ---- messages ---- */

test('a reason that is the name of something every object has shows no code', () => {
  const { refusal } = require('../actions/mcp/messages')
  for (const reason of ['constructor', 'toString', '__proto__', undefined, {}]) expect(refusal({ name: 'Ada', email: ADA }, reason)).toContain('can\'t be checked right now')
})
