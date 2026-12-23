// Attendees of a facilitator session (facilitator-attendees page): saved with the response, only in
// orgs with the facilitator-attendees feature, returned on resume.
jest.mock('../actions/lib/db', () => {
  const actual = jest.requireActual('../actions/lib/db')
  return { ...actual, withDb: jest.fn() }
})
const { withDb } = require('../actions/lib/db')
const gd = require('../actions/guided-discovery')
const { validateAttendees } = require('../actions/guided-discovery/schema')
const { environments, hasFeature } = require('../environments')

const R = '33333333-3333-4333-8333-333333333333'
const ON = environments().find((e) => hasFeature(e.org, 'facilitator-attendees')).namespace
const OFF = environments().find((e) => !hasFeature(e.org, 'facilitator-attendees')).namespace

function fakeClient (data) {
  const match = (doc, filter) => Object.entries(filter).every(([k, v]) => doc[k] === v)
  return {
    collection: (name) => {
      const rows = data[name] || (data[name] = [])
      return {
        name,
        createIndex: async () => {},
        findOne: async (filter) => rows.find((d) => match(d, filter)) || null,
        insertOne: async (doc) => { rows.push(doc) },
        updateOne: async (filter, update) => {
          const doc = rows.find((d) => match(d, filter))
          if (doc) Object.assign(doc, update.$set)
          return { matchedCount: doc ? 1 : 0 }
        },
        find: (filter) => ({ limit: () => ({ toArray: async () => rows.filter((d) => match(d, filter)) }) })
      }
    }
  }
}

const people = [
  { firstName: ' Ana ', lastName: 'Diaz', email: 'ana@example.com', role: 'Analytics lead', extra: 'dropped' },
  { firstName: 'Ben', lastName: 'Ode' }
]

let data
const saved = process.env.__OW_NAMESPACE
beforeEach(() => {
  data = {
    assessment_responses: [{ responseId: R, assessment: 'facilitator-led', status: 'in_progress', sections: {}, result: { kept: true } }]
  }
  withDb.mockImplementation((params, fn) => fn(fakeClient(data)))
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  if (saved === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = saved
  jest.restoreAllMocks()
})

const save = (body) => gd.main({ __ow_method: 'post', op: 'save', responseId: R, ...body })

test('validateAttendees trims, drops unknown fields and checks each field', () => {
  expect(validateAttendees(people)).toEqual({
    attendees: [
      { firstName: 'Ana', lastName: 'Diaz', email: 'ana@example.com', role: 'Analytics lead' },
      { firstName: 'Ben', lastName: 'Ode', email: '', role: '' }
    ],
    errors: {}
  })
  expect(validateAttendees([]).attendees).toEqual([])
  expect(validateAttendees('x').errors).toEqual({ attendees: 'must be an array' })
  expect(validateAttendees(Array(12).fill(people[1])).errors).toEqual({ attendees: 'at most 11' })
  expect(validateAttendees([{ firstName: ' ', lastName: 'x'.repeat(101), email: 'nope', role: 'r'.repeat(121) }, 5]).errors).toEqual({
    'attendees.0.firstName': 'required',
    'attendees.0.lastName': 'at most 100 characters',
    'attendees.0.email': 'not a valid email address',
    'attendees.0.role': 'at most 120 characters',
    'attendees.1': 'must be an object'
  })
})

test('save replaces the attendees where the feature is on, and resume returns them', async () => {
  process.env.__OW_NAMESPACE = ON
  const res = await save({ attendees: people })
  expect(res.statusCode).toBe(200)
  expect(data.assessment_responses[0].attendees).toHaveLength(2)
  await save({ attendees: [people[1]] })
  expect(data.assessment_responses[0].attendees).toEqual([{ firstName: 'Ben', lastName: 'Ode', email: '', role: '' }])
  const got = await gd.main({ __ow_method: 'get', responseId: R })
  expect(got.body.response.attendees).toEqual([{ firstName: 'Ben', lastName: 'Ode', email: '', role: '' }])
})

test('resume returns an empty list when nothing was saved', async () => {
  const got = await gd.main({ __ow_method: 'get', responseId: R })
  expect(got.body.response.attendees).toEqual([])
})

test('attendees are refused where the feature is off', async () => {
  process.env.__OW_NAMESPACE = OFF
  const res = await save({ attendees: people })
  expect(res.statusCode).toBe(400)
  expect(res.body).toEqual({ ok: false, error: 'attendees are not available in this environment' })
  expect(data.assessment_responses[0].attendees).toBeUndefined()
})

test('invalid attendees are a 400 and nothing is saved', async () => {
  process.env.__OW_NAMESPACE = ON
  const res = await save({ attendees: [{ firstName: 'A' }], progress: { completed: ['discovery'] } })
  expect(res.statusCode).toBe(400)
  expect(res.body.errors).toEqual({ 'attendees.0.lastName': 'required' })
  expect(data.assessment_responses[0].progress).toBeUndefined()
})

test('a completed response takes attendees without reopening or rescoring', async () => {
  process.env.__OW_NAMESPACE = ON
  data.assessment_responses[0].status = 'completed'
  const res = await save({ attendees: people })
  expect(res.statusCode).toBe(200)
  const doc = data.assessment_responses[0]
  expect(doc.status).toBe('completed')
  expect(doc.result).toEqual({ kept: true })
  expect(doc.attendees.map((a) => a.firstName)).toEqual(['Ana', 'Ben'])
})

test('save still needs something to save', async () => {
  const res = await save({})
  expect(res.statusCode).toBe(400)
  expect(res.body.error).toBe('section, progress or attendees required')
})

describe('the facilitator-attendees feature flag (environments.json)', () => {
  const envs = require('../environments')
  test('is on for marketing only, by org and by namespace', () => {
    expect(envs.featureOrgs('facilitator-attendees')).toEqual(['marketing'])
    expect(envs.orgForNamespace(ON)).toBe('marketing')
    expect(envs.featureEnabledForNamespace(ON, 'facilitator-attendees')).toBe(true)
    expect(envs.featureEnabledForNamespace(OFF, 'facilitator-attendees')).toBe(false)
    expect(envs.featureEnabledForNamespace('unknown-ns', 'facilitator-attendees')).toBe(false)
    expect(envs.featureEnabledForNamespace(ON, 'something-else')).toBe(false)
  })
  test('a features value that is not a list of names is refused', () => {
    const bad = (features) => ({ ...envs.CONFIG, orgs: { ...envs.CONFIG.orgs, old: { ...envs.CONFIG.orgs.old, features } } })
    expect(() => envs.hasFeature('old', 'x', bad('facilitator-attendees'))).toThrow(/features of org "old"/)
    expect(() => envs.hasFeature('old', 'x', bad(['']))).toThrow(/features/)
    expect(envs.hasFeature('old', 'x', bad(['x']))).toBe(true)
  })
})

describe('the workshop feedback questions (scripts/facilitator-feedback-questions.json)', () => {
  const fs = require('fs')
  const { plan } = require('../scripts/seed-questions')
  const bank = require('../scripts/facilitator-feedback-questions.json')
  const docs = plan(bank, '2026-01-01T00:00:00.000Z')
  const page = fs.readFileSync(`${__dirname}/../pages-master/facilitator-attendees.html`, 'utf8')

  test('are valid, optional facilitator-led questions placed after the existing ones', () => {
    expect(bank.assessment).toBe('facilitator-led')
    expect(docs.every((d) => d.required === false && d.order >= 100)).toBe(true)
    expect([...new Set(docs.map((d) => d.section))]).toEqual(['discovery', 'identity', 'governance', 'roles'])
    expect(docs.find((d) => d.questionId === 'metrics-custom').display).toBe('text')
  })

  test('cover every question the page sends, under the section it sends it in', () => {
    const at = (s, k) => docs.find((d) => d.section === s && d.questionId === k)
    for (const [, s, k] of page.matchAll(/soft\('([a-z-]+)','([a-z-]+)'/g)) expect(at(s, k)).toBeTruthy()
    // the prompt lists the page loops over
    const ids = (name) => {
      const m = page.match(new RegExp(`(?:var|const|let) ${name}\\s*=\\s*\\[([\\s\\S]*?)\\n\\];`))
      return m ? [...m[1].matchAll(/\bid:\s*"([a-z-]+)"/g)].map((x) => x[1]) : []
    }
    const start = ids('START_PROMPTS')
    const budget = ids('BUDGET_PROMPTS')
    expect(start.length).toBeGreaterThan(0)
    expect(budget.length).toBeGreaterThan(0)
    for (const id of start) expect(at('discovery', id)).toBeTruthy()
    for (const id of budget) expect(at('roles', id)).toBeTruthy()
  })
})

describe('answers that depend on the CJA stage (facilitator-attendees page)', () => {
  const vm = require('vm')
  const page = require('fs').readFileSync(`${__dirname}/../pages-master/facilitator-attendees.html`, 'utf8')
  const code = (from, to) => { const i = page.indexOf(from); return page.slice(i, page.indexOf(to, i)) }

  // the page's own code, run on a small page state
  const answersFor = (stage, state = {}) => {
    const ctx = {
      cjaStage: () => ({ stage }),
      inventoryKeys: () => ['online', 'video'],
      inventoryContext: { online: 'not-sure', app: 'yes', video: '' },
      textAnswer: (id) => `text ${id}`,
      DISC: { answers: { 'cja-estate': new Set(['Not sure']), 'cja-source-count': new Set(['3 to 5']) } },
      DF_ITEMS: [{ id: 'a' }, { id: 'b' }],
      DF: { selected: new Set(['a']) },
      SEGMENT_PATTERNS: [{ id: 'p' }, { id: 'q' }],
      ...state
    }
    vm.runInNewContext([
      code('var DF_CJA_STATUS', 'var RM_POC'), code('var CJA_STAGE_ANSWERS', 'function cjaFirst'),
      'Object.assign(DF_CJA_STATUS, items); Object.assign(SEG_POC, patterns); out = cjaConditionalAnswers()'
    ].join('\n'), Object.assign(ctx, { items: state.items || {}, patterns: state.patterns || {} }))
    return Object.fromEntries(ctx.out.map((a) => [`${a.section}.${a.question}`, [...a.values]]))
  }
  const filled = (o) => Object.keys(o).filter((k) => o[k].length).sort()

  test('only the ones for the current stage have a value; the rest are sent empty, to clear them', () => {
    expect(filled(answersFor('new'))).toEqual(['data-foundations.inventory-online'])
    expect(filled(answersFor('champion'))).toEqual(['data-foundations.inventory-online', 'roles.sponsor-candidate'])
    expect(filled(answersFor('live'))).toEqual(['data-foundations.inventory-online', 'discovery.cja-estate',
      'identity.cja-source-count', 'roadmap.decommission-date'])
    expect(filled(answersFor('evaluating'))).toEqual(['data-foundations.inventory-online', 'data-foundations.poc-dataview',
      'discovery.poc-covered', 'identity.cja-source-count', 'identity.poc-identity', 'roles.poc-owner'])
    expect(answersFor('new')['roles.poc-owner']).toEqual([])
  })

  test('an inventory question sends "Not sure", and nothing when it is unanswered or not asked', () => {
    const a = answersFor('new')
    expect(a['data-foundations.inventory-online']).toEqual(['not-sure'])
    expect(a['data-foundations.inventory-video']).toEqual([])
    expect(a['data-foundations.inventory-app']).toEqual([])
  })

  test('a proof of concept tick is not reported as live CJA, and older saved ticks still count', () => {
    const state = { items: { a: 'evaluating:yes', b: 'evaluating:yes' }, patterns: { p: 'evaluating:yes', q: 'evaluating:no' } }
    const items = 'data-foundations.items-already-in-cja'
    const patterns = 'segmentation.segment-patterns-in-cja'
    expect(answersFor('evaluating', state)[items]).toEqual(['a:in-proof-of-concept']) // b isn't tracked
    expect(answersFor('evaluating', state)[patterns]).toEqual(['p:tested', 'q:not-tested'])
    expect(answersFor('live', state)[items]).toEqual([])
    expect(answersFor('live', state)[patterns]).toEqual([])
    const old = answersFor('live', { items: { a: true }, patterns: { p: 'no' } })
    expect(old[items]).toEqual(['a:in-cja'])
    expect(old[patterns]).toEqual(['p:not-rebuilt'])
  })
})
