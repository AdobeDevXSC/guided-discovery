jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const { withDb } = require('../actions/lib/db')
const access = require('../actions/lib/access')
const admin = require('../actions/assessments-admin')
const { environments, hasFeature, initialMcpAccess } = require('../environments')
const { fakeClient } = require('./fixtures/fake-settings-db')

const namespaceWith = (on) => environments().find((e) => hasFeature(e.org, 'content-mcp') === on).namespace
const NS = namespaceWith(true)
const [FIRST] = initialMcpAccess(NS)

const savedNs = process.env.__OW_NAMESPACE
let data
let client
beforeEach(() => {
  process.env.__OW_NAMESPACE = NS
  data = {}
  client = fakeClient(data)
  withDb.mockReset().mockImplementation((params, fn) => fn(client))
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  if (savedNs === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = savedNs
  jest.restoreAllMocks()
})

const saved = () => data.app_settings.find((d) => d.key === 'mcp-access')
const listed = (...emails) => { data.app_settings = [{ key: 'mcp-access', revision: 'r1', people: emails.map((email) => ({ email, userId: null })) }] }

describe('who has access', () => {
  test('someone on the first list has access, and their Adobe account is recorded', async () => {
    expect(await access.check(client, { sub: 'u1', email: ` ${FIRST.toUpperCase()} ` })).toEqual({ allowed: true })
    expect(saved().people[0]).toMatchObject({ email: FIRST, userId: 'u1' })
    expect(await access.check(client, { sub: 'u2', email: FIRST })).toEqual({ allowed: false, reason: 'other-account' })
    expect(await access.check(client, { sub: 'u1', email: FIRST })).toEqual({ allowed: true })
  })

  test('the first list no longer counts once a list is saved', async () => {
    await access.add(client, 'ada@example.com', 'sam')
    await access.remove(client, FIRST)
    expect(await access.check(client, { sub: 'u1', email: FIRST })).toEqual({ allowed: false, reason: 'not-listed' })
    data.app_settings = [{ key: 'mcp-access' }]
    expect((await access.check(client, { sub: 'u1', email: FIRST })).allowed).toBe(false)
  })

  test.each([
    [{ sub: 'u1', email: 'eve@example.com' }, 'not-listed'],
    [{ sub: 'u1' }, 'no-email'],
    [{ sub: 'u1', email: FIRST, email_verified: false }, 'unverified'],
    [{ sub: 'u1', email: FIRST, email_verified: 'false' }, 'unverified']
  ])('%j is refused', async (user, reason) => {
    expect(await access.check(client, user)).toEqual({ allowed: false, reason })
    expect(data.app_settings || []).toHaveLength(0)
  })

  test('removing and adding a person again accepts a different Adobe account', async () => {
    listed('ada@example.com', 'sam@example.com')
    await access.check(client, { sub: 'u1', email: 'ada@example.com' })
    await access.remove(client, 'ada@example.com')
    await access.add(client, 'Ada@Example.com')
    expect(await access.check(client, { sub: 'u2', email: 'ada@example.com' })).toEqual({ allowed: true })
  })

  // a client on which `meanwhile` happens between the first read and the write that follows it
  const racingClient = (meanwhile, updates) => {
    const store = fakeClient(data, updates).collection('app_settings')
    let first = true
    return {
      collection: () => ({
        ...store,
        updateOne: async (...args) => {
          if (first) { first = false; await meanwhile() }
          return store.updateOne(...args)
        }
      })
    }
  }

  test.each(['count', 'silent', 'throws'])('someone removed during their first use is refused and stays removed (updateOne: %s)', async (updates) => {
    listed('ada@example.com', 'sam@example.com')
    const racing = racingClient(() => access.remove(client, 'ada@example.com'), updates)
    expect(await access.check(racing, { sub: 'u1', email: 'ada@example.com' })).toEqual({ allowed: false, reason: 'not-listed' })
    expect(saved().people.map((p) => p.email)).toEqual(['sam@example.com'])
    // an update that does match is recognised as saved
    expect(await access.check(fakeClient(data, updates), { sub: 'u2', email: 'sam@example.com' })).toEqual({ allowed: true })
    expect(saved().people[0].userId).toBe('u2')
  })

  test('a change made by someone else at the same moment is kept', async () => {
    listed('ada@example.com')
    const racing = racingClient(() => access.add(client, 'sam@example.com'))
    expect(await access.add(racing, 'eve@example.com')).toEqual({})
    expect(saved().people.map((p) => p.email)).toEqual(['ada@example.com', 'sam@example.com', 'eve@example.com'])
  })

  test('two first saves at the same moment are both kept', async () => {
    await Promise.all([access.add(client, 'ada@example.com'), access.add(client, 'sam@example.com')])
    expect(saved().people.map((p) => p.email).sort()).toEqual([FIRST, 'ada@example.com', 'sam@example.com'].sort())
  })

  test('a database failure is an error, not access', async () => {
    client = { collection: () => ({ findOne: async () => { throw new Error('down') } }) }
    await expect(access.check(client, { sub: 'u1', email: FIRST })).rejects.toThrow('down')
  })
})

describe('the admin API', () => {
  const get = () => admin.main({ dataset: 'mcp-access' })
  const save = (body) => admin.main({ __ow_method: 'post', op: 'mcp-access-save', editor: 'sam', ...body })

  test('shows, adds and removes people without exposing Adobe user ids', async () => {
    expect((await get()).body).toMatchObject({ ok: true, source: 'initial', people: [{ email: FIRST, hasSignedIn: false }] })
    const added = await save({ add: { email: ' Ada@Example.com ' } })
    expect(added.body).toMatchObject({ source: 'saved', people: [{ email: FIRST }, { email: 'ada@example.com', addedBy: 'sam' }] })
    await access.check(client, { sub: 'u1', email: 'ada@example.com' })
    const r = await save({ remove: { email: FIRST } })
    expect(r.body.people).toEqual([{ email: 'ada@example.com', addedAt: expect.any(String), addedBy: 'sam', hasSignedIn: true }])
  })

  test('the editor\'s id comes from their token, is saved and logged, but not returned', async () => {
    const token = `x.${Buffer.from(JSON.stringify({ user_id: 'EDITOR@AdobeID' })).toString('base64url')}.y`
    const headers = { __ow_headers: { authorization: `Bearer ${token}` } }
    const forged = { user_id: 'forged', editorId: 'forged', addedById: 'forged' }
    const r = await save({ ...headers, ...forged, add: { email: 'ada@example.com', addedById: 'forged' } })
    expect(saved().people[1]).toMatchObject({ addedBy: 'sam', addedById: 'EDITOR@AdobeID' })
    expect(JSON.stringify(r.body)).not.toContain('EDITOR')
    await save({ ...headers, remove: { email: 'ada@example.com' } })
    const lines = console.log.mock.calls.map((c) => c.join(' '))
    expect(lines).toEqual([expect.stringMatching(/added.*EDITOR@AdobeID$/), expect.stringMatching(/removed.*EDITOR@AdobeID$/)])
    expect(lines.join()).not.toContain('ada@example.com')
  })

  test.each([
    [{ add: { email: 'not an email' } }],
    [{ add: { email: `${'a'.repeat(200)}@example.com` } }],
    [{ add: { email: 'ADA@example.com' } }],
    [{ remove: { email: 'ada@example.com' } }],
    [{ remove: { email: 'eve@example.com' } }]
  ])('%j is refused with a readable error', async (body) => {
    listed('ada@example.com')
    const r = await save(body)
    expect(r.statusCode).toBe(400)
    expect(r.body.errors.email).toMatch(/\.$/)
    expect(saved().people).toHaveLength(1)
  })

  test('takes exactly one change per call, and at most 200 people', async () => {
    expect((await save({})).statusCode).toBe(400)
    expect((await save({ add: { email: 'a@example.com' }, remove: { email: FIRST } })).statusCode).toBe(400)
    listed(...Array.from({ length: 200 }, (_, i) => `p${i}@example.com`))
    expect((await save({ add: { email: 'ada@example.com' } })).body.errors.email).toMatch(/full/)
  })

  test('is a 404 for an org without the feature', async () => {
    process.env.__OW_NAMESPACE = namespaceWith(false)
    expect((await get()).statusCode).toBe(404)
    expect((await save({ add: { email: 'ada@example.com' } })).statusCode).toBe(404)
    expect(withDb).not.toHaveBeenCalled()
  })
})
