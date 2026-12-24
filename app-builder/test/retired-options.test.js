// An option that people already picked and that is then taken out of the question bank: what they saved stays valid,
// so the rest of its section can still be saved, and nobody can pick it any more.
jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const { withDb } = require('../actions/lib/db')
const gd = require('../actions/guided-discovery')
const bank = require('../actions/lib/questions')
const ai = require('../actions/lib/ai')
const { environments, hasFeature } = require('../environments')
const { fakeDb } = require('./fixtures/versions-db')
const { contentData } = require('./fixtures/content-db')

const SG = 'self-guided'
const USER = '11111111-1111-4111-8111-111111111111'
const RUN = '22222222-2222-4222-8222-222222222222'
const PAIN = 'data-is-siloed-across-channels'
const namespace = process.env.__OW_NAMESPACE
let db

beforeEach(() => {
  // the old org: none of this depends on a feature
  process.env.__OW_NAMESPACE = environments().find((e) => !hasFeature(e.org, 'content-mcp')).namespace
  const data = contentData('ada@example.com')
  data.assessment_responses = [{ responseId: RUN, userId: USER, assessment: SG, status: 'started', sections: {}, progress: { completed: [] } }]
  db = fakeDb(data)
  withDb.mockReset().mockImplementation((params, fn) => fn(db.client))
  bank.forget(SG)
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  jest.restoreAllMocks()
  if (namespace === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = namespace
})

const post = async (op, params) => (await gd.main({ __ow_method: 'post', __ow_headers: {}, op, responseId: RUN, ...params }))
const answer = (section, answers) => post('answer', { answers: Object.entries(answers).map(([question, value]) => ({ section, question, value })) })
const saved = (section) => db.list('assessment_responses')[0].sections[section].answers
const ok = async (reply) => expect((await reply).body).toMatchObject({ ok: true })
const refused = async (reply, key, message) => expect(await reply).toMatchObject({ statusCode: 400, body: { errors: { [key]: message } } })
function takeOut (question, option, list = 'options') {
  const q = db.data.get('assessment_questions').find((x) => x.assessment === SG && x.questionId === question)
  expect(q[list].some((o) => o.id === option)).toBe(true)
  q[list] = q[list].filter((o) => o.id !== option)
  bank.forget(SG)
}

test('another answer of the section is still saved, and the old one is kept', async () => {
  await ok(answer('discovery', { pain: [PAIN] }))
  takeOut('pain', PAIN)
  await ok(answer('discovery', { success: ['faster-decisions'] }))
  expect(saved('discovery')).toEqual({ pain: [PAIN], success: ['faster-decisions'] })
})

// [section, question, what was saved, option taken out, the same answer changed, a new pick of the same option]
test.each([
  ['one choice', 'discovery', 'fix-one-thing', ['identity-stitching'], 'identity-stitching', ['data-quality-and-trust']],
  ['a slider', 'identity', 'identity-current', ['deterministic-login'], 'deterministic-login', ['none']],
  ['several choices', 'discovery', 'pain', [PAIN, 'reports-arent-trusted'], PAIN, ['reports-arent-trusted', 'cant-see-cross-device-behavior']],
  ['tiles', 'data-foundations', 'tracked', ['evar-product', 'evar-order'], 'evar-product', ['evar-order']],
  ['swipe cards', 'discovery', 'needs', ['personalization', 'messaging'], 'personalization', ['messaging']],
  ['sorting', 'governance', 'status', ['data-labels:gap', 'access-groups:gap'], 'data-labels', ['access-groups:in-place']],
  ['owners', 'roles', 'owners', ['analyst=Pat Lee', 'analyst:follow-up', 'marketer=Kim'], 'analyst', ['marketer=Kim Roy']]
])('%s: sent again it is kept, sent without it is dropped, and then it can\'t be picked', async (type, section, question, value, option, without) => {
  await ok(answer(section, { [question]: value }))
  takeOut(question, option)
  await ok(answer(section, { [question]: value }))
  await ok(post('save', { section, rev: 9, data: { answers: { [question]: value } } }))
  expect(saved(section)[question]).toEqual(value)
  await ok(answer(section, { [question]: without }))
  expect(saved(section)[question]).toEqual(without)
  const error = [`${section}.answers.${question}`, expect.stringMatching(new RegExp(`(unknown option|invalid (sort|owner) answer) ${option}`))]
  await refused(answer(section, { [question]: value }), ...error)
  await refused(post('save', { section, rev: 20, data: { answers: { [question]: value } } }), ...error)
  expect(saved(section)[question]).toEqual(without)
})

test('what was saved gives no room for anything else', async () => {
  await ok(answer('discovery', { 'fix-one-thing': 'identity-stitching', pain: [PAIN] }))
  await ok(answer('governance', { status: ['data-labels:gap'] }))
  takeOut('fix-one-thing', 'identity-stitching')
  takeOut('pain', PAIN)
  takeOut('status', 'data-labels')
  await refused(answer('discovery', { 'fix-one-thing': ['identity-stitching', 'speed-of-access'] }), 'discovery.answers.fix-one-thing', 'at most 1')
  await refused(answer('discovery', { pain: [PAIN, 'made-up'] }), 'discovery.answers.pain', 'unknown option made-up')
  await refused(answer('discovery', { success: [PAIN] }), 'discovery.answers.success', `unknown option ${PAIN}`) // saved for another question
  await refused(answer('governance', { status: ['data-labels:in-place'] }), 'governance.answers.status', 'invalid sort answer data-labels:in-place')
})

test('an item picked before can still get its own answer, until it is no longer picked', async () => {
  await ok(answer('data-foundations', { tracked: ['evar-product', 'evar-order'], quantity: ['evar-product:one'] }))
  takeOut('tracked', 'evar-product')
  await ok(answer('data-foundations', { quantity: ['evar-product:one', 'evar-order:one'] }))
  await ok(answer('data-foundations', { quantity: ['evar-product:multiple', 'evar-order:one'] }))
  await refused(answer('data-foundations', { quantity: ['evar-product:lots'] }), 'data-foundations.answers.quantity', 'invalid item answer evar-product:lots')
  // the page sends both questions when an item is removed
  await ok(answer('data-foundations', { tracked: ['evar-order'], quantity: ['evar-order:one'] }))
  await refused(answer('data-foundations', { quantity: ['evar-product:one'] }), 'data-foundations.answers.quantity', 'invalid item answer evar-product:one')
})

test('a choice about an item that is taken out stays too', async () => {
  await ok(answer('data-foundations', { tracked: ['evar-order'], quantity: ['evar-order:unsure'] }))
  takeOut('quantity', 'unsure', 'choices')
  await ok(answer('data-foundations', { tracked: ['evar-order', 'evar-campaign'] }))
  expect(saved('data-foundations').quantity).toEqual(['evar-order:unsure'])
})

test('a person who comes back finishes with only that answer to a required question; score and guide use what is left', async () => {
  await ok(answer('discovery', { focus: 'activation', needs: ['messaging'], pain: [PAIN] }))
  await ok(answer('data-foundations', { tracked: ['evar-product', 'evar-order'] }))
  takeOut('focus', 'activation')
  takeOut('pain', PAIN)
  takeOut('tracked', 'evar-product')
  const back = await gd.main({ __ow_method: 'get', __ow_headers: {}, responseId: RUN })
  const { discovery, 'data-foundations': data } = back.body.response.sections
  // the page sends everything it has, one batch over all sections
  const all = [['discovery', discovery], ['data-foundations', data]].flatMap(([section, { answers }]) => Object.entries(answers).map(([question, value]) => ({ section, question, value })))
  await ok(post('answer', { answers: [...all, { section: 'identity', question: 'identity-current', value: 'none' }] }))
  const { result } = (await post('complete', {})).body
  const items = db.list('assessment_questions').find((q) => q.assessment === SG && q.questionId === 'tracked').options.length
  expect(result.readinessPct).toBeCloseTo(1 / items, 3)
  expect(result.matchedCapabilities.map((c) => c.reasons.map((r) => r.option)).flat()).toContain('messaging')
  // after finishing, an edit still scores
  await ok(answer('discovery', { success: ['faster-decisions'] }))

  const response = db.list('assessment_responses')[0]
  const text = ai.buildInput({ assessment: SG, response, sections: await bank.sectionsOf(db.client, SG) })
  expect(text).toContain('Answer: Data is siloed across channels\n')
  expect(text).toContain('Answer: Activation\n')
  expect(text).not.toContain(PAIN)
  const shown = (await gd.main({ __ow_method: 'get', __ow_headers: {}, op: 'answers', userId: USER, responseId: RUN })).body
  const pain = shown.responses[0].sections.find((s) => s.section === 'discovery').answers.find((a) => a.question === 'pain')
  expect(pain.values).toEqual([{ value: PAIN, label: 'Data is siloed across channels' }])
})
