// What the public guided-discovery action gives to whom, and what it accepts: op=answers, the guide as a page, odd
// assessment names, and the save a browser sends while its tab closes.
jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const fs = require('fs')
const path = require('path')
const { withDb } = require('../actions/lib/db')
const gd = require('../actions/guided-discovery')
const admin = require('../actions/assessments-admin')
const bank = require('../actions/lib/questions')
const { fakeDb } = require('./fixtures/versions-db')
const { contentData } = require('./fixtures/content-db')

const id = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const USER = id(1)
const [SUBMISSION, OTHER_SUBMISSION] = [id(11), id(12)]
const [RUN, SAME, OTHER, UNLINKED] = [id(21), id(22), id(23), id(24)]
const ANALYSIS = id(31)
const DECK = '<!doctype html><html><body>Guide</body></html>'

let db
beforeEach(() => {
  const data = contentData('ada@example.com')
  const run = (responseId, submissionId, assessment, day) => ({
    responseId, userId: USER, submissionId, assessment, status: 'in_progress', sections: {}, progress: { completed: [] }, createdAt: `2026-01-0${day}T00:00:00.000Z`
  })
  data.assessment_responses = [run(RUN, SUBMISSION, 'self-guided', 1), run(SAME, SUBMISSION, 'aem-sites', 2), run(OTHER, OTHER_SUBMISSION, 'self-guided', 3), run(UNLINKED, null, 'self-guided', 4)]
  data.ai_analyses = [{ analysisId: ANALYSIS, responseId: RUN, trigger: 'wrapup', status: 'done', output: DECK }]
  db = fakeDb(data)
  withDb.mockReset().mockImplementation((params, fn) => fn(db.client))
  bank.forget('self-guided')
  bank.forget('aem-sites')
  for (const how of ['warn', 'error']) jest.spyOn(console, how).mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

const get = (params) => gd.main({ __ow_method: 'get', __ow_headers: {}, ...params })
const post = (params) => gd.main({ __ow_method: 'post', __ow_headers: {}, ...params })
const responses = () => db.list('assessment_responses')

describe('op=answers', () => {
  const runs = async (responseId, more) => {
    const { statusCode, body } = await get({ op: 'answers', userId: USER, responseId, ...more })
    expect(statusCode).toBe(200)
    expect(body.count).toBe(body.responses.length)
    return body.responses.map((r) => [r.assessment, r.submissionId, r.responseId])
  }
  test('returns the runs of the same submission, newest first, and only the given responseId', async () => {
    expect(await runs(RUN)).toEqual([['aem-sites', SUBMISSION, undefined], ['self-guided', SUBMISSION, RUN]])
    expect(await runs(RUN, { assessment: 'self-guided' })).toEqual([['self-guided', SUBMISSION, RUN]])
    expect(await runs(OTHER)).toEqual([['self-guided', OTHER_SUBMISSION, OTHER]])
  })
  test('returns only the response itself when it has no submission', async () => {
    expect(await runs(UNLINKED)).toEqual([['self-guided', null, UNLINKED]])
    expect(await runs(UNLINKED, { assessment: 'aem-sites' })).toEqual([])
  })
})

test('the guide as a page runs in a sandbox without the origin of the app, and cannot call an API', async () => {
  const res = await get({ op: 'wrapup-status', responseId: RUN, analysisId: ANALYSIS, format: 'html' })
  expect(res).toMatchObject({ statusCode: 200, body: DECK })
  const csp = Object.fromEntries(res.headers['Content-Security-Policy'].split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1)]))
  expect(csp.sandbox).toEqual(['allow-scripts', 'allow-modals', 'allow-popups', 'allow-popups-to-escape-sandbox'])
  expect(csp['default-src']).toEqual(["'none'"])
  expect(csp['script-src']).toEqual(["'unsafe-inline'"])
  expect(csp['form-action']).toEqual(["'none'"])
  expect(csp['base-uri']).toEqual(["'none'"])
  expect(csp['connect-src']).toBeUndefined()
})

test.each([['constructor'], ['__proto__'], ['toString'], [['self-guided']], [{ a: 1 }]])('the assessment name %j is refused everywhere', async (assessment) => {
  const before = responses().length
  expect(await post({ op: 'start', assessment })).toMatchObject({ statusCode: 400, body: { errors: { assessment: 'unknown assessment' } } })
  expect(await get({ op: 'questions', assessment })).toMatchObject({ statusCode: 400, body: { error: 'unknown assessment' } })
  expect(await get({ op: 'answers', userId: USER, responseId: RUN, assessment })).toMatchObject({ statusCode: 400, body: { error: 'unknown assessment' } })
  expect(await admin.main({ dataset: assessment })).toMatchObject({ statusCode: 400, body: { error: 'invalid dataset' } })
  expect(responses()).toHaveLength(before)
})

describe('a body sent as text', () => {
  const config = fs.readFileSync(path.join(__dirname, '../app.config.yaml'), 'utf8')
  const inputs = config.match(/function: actions\/guided-discovery\/index\.js\n[\s\S]*?\n +inputs:\n((?: +\w+: \$\w+\n)+)/)[1]
  const deployed = inputs.trim().split('\n').map((line) => line.trim().split(':')[0])
  test('the inputs are found in app.config.yaml', () => expect(deployed).toContain('clientSecret'))

  const save = { op: 'save', responseId: RUN, progress: { completed: ['discovery'] } }

  test.each([['plain', (s) => s], ['base64', (s) => Buffer.from(s).toString('base64')]])('is saved (%s), without replacing what the deployment and the platform set', async (name, encode) => {
    const own = { ...Object.fromEntries(deployed.map((k) => [k, `own ${k}`])), __ow_method: 'post', __ow_headers: { 'user-agent': 'own' }, __ow_path: '' }
    const theirs = Object.fromEntries([...Object.keys(own), 'region', '__ims_env', '__ims_oauth_s2s'].map((k) => [k, 'theirs']))
    const res = await gd.main({ ...own, __ow_body: encode(JSON.stringify({ ...save, ...theirs })) })
    expect(res).toMatchObject({ statusCode: 200, body: { ok: true } })
    expect(responses().find((r) => r.responseId === RUN).progress).toEqual({ completed: ['discovery'] })
    const used = withDb.mock.calls[0][0]
    expect(used).toMatchObject({ ...own, ...save })
    expect(Object.values(used)).not.toContain('theirs')
  })
})
