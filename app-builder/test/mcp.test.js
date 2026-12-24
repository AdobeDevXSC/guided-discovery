jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
// the real tools plus one that isn't open, to test the check every later tool goes through
jest.mock('../actions/mcp/tools', () => [
  ...jest.requireActual('../actions/mcp/tools'),
  {
    name: 'rename',
    title: 'Rename',
    description: 'Test tool',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string', maxLength: 5 }, kind: { type: 'string', enum: ['a', 'b'] } },
      required: ['title'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false },
    handler: jest.fn()
  }
])
const { SHARED } = require('./fixtures/features')
const { withDb } = require('../actions/lib/db')
const tools = require('../actions/mcp/tools')
const { createRegistry } = require('../actions/mcp/registry')
const { main } = require('../actions/mcp')
const { fakeClient } = require('./fixtures/fake-settings-db')
const { environments, hasFeature, hostOf } = require('../environments')

const namespaceWith = (on) => environments().find((e) => hasFeature(e.org, 'content-mcp') === on).namespace
const NS = namespaceWith(true)
const METADATA = '/.well-known/oauth-protected-resource'

describe('MCP sign-in check', () => {
  const saved = { ns: process.env.__OW_NAMESPACE, fetch: global.fetch }
  const renameTool = tools.find((t) => t.name === 'rename')
  const rename = renameTool.handler
  let data
  const listed = (...people) => { data.app_settings = [{ key: 'mcp-access', people, revision: 'r1' }] }

  beforeEach(() => {
    data = {}
    withDb.mockReset().mockImplementation((params, fn) => fn(fakeClient(data)))
    rename.mockReset().mockResolvedValue('Renamed.')
    process.env.__OW_NAMESPACE = NS
    global.fetch = jest.fn(async (url, { headers }) => /^Bearer (good|x\.)/.test(headers.Authorization)
      ? { ok: true, status: 200, json: async () => ({ sub: 'u1', name: 'Ada', email: 'ada@example.com' }) }
      : { ok: false, status: 401 })
  })
  afterEach(() => {
    if (saved.ns === undefined) delete process.env.__OW_NAMESPACE
    else process.env.__OW_NAMESPACE = saved.ns
    global.fetch = saved.fetch
    jest.restoreAllMocks()
  })

  const post = (message, token = 'good') => main({
    __ow_method: 'post',
    __ow_path: '',
    __ow_headers: token ? { authorization: `Bearer ${token}` } : {},
    __ow_body: Buffer.from(typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message })).toString('base64')
  })

  test.each([[null], ['bad']])('token %s gets a 401 that points to readable metadata', async (token) => {
    const r = await post({ id: 1, method: 'tools/list' }, token)
    expect(r.statusCode).toBe(401)
    const url = /resource_metadata="([^"]+)"/.exec(r.headers['WWW-Authenticate'])[1]
    expect(url.endsWith(METADATA)).toBe(true)

    const meta = await main({ __ow_method: 'get', __ow_path: METADATA })
    expect(meta.statusCode).toBe(200)
    expect(meta.body.resource).toBe(url.slice(0, -METADATA.length))
    expect(meta.body.resource.startsWith(hostOf(NS))).toBe(true)
  })

  test('an Adobe outage is not reported as a bad sign-in', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500 })
    expect((await post({ id: 1, method: 'tools/list' })).statusCode).toBe(502)
  })

  test('a signed-in client can connect, list the tool and see its own identity', async () => {
    const init = await post({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    expect(init.body).toMatchObject({ id: 0, result: { protocolVersion: '2025-06-18' } })
    expect(init.body.result.instructions).toMatch(/Do not look up or mention GitHub/)
    if (!SHARED) {
      expect(init.body.result.instructions).toMatch(/If the person says only "CJA", ask which of the two they mean, or both/)
      expect(init.body.result.instructions).toMatch(/"AEM" means that one, and there is no self-guided one/)
    }
    expect((await post({ method: 'notifications/initialized' })).statusCode).toBe(202)
    const { tools } = (await post({ id: 1, method: 'tools/list' })).body.result
    const r = await post({ id: 2, method: 'tools/call', params: { name: tools[0].name, arguments: {} } })
    expect(r.body.result.content[0].text).toContain('Ada (ada@example.com)')
  })

  const callTool = async (name, args) => (await post({ id: 1, method: 'tools/call', params: { name, arguments: args } })).body.result

  test('who_am_i says whether the person has access, also when that can\'t be checked', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    expect((await callTool('who_am_i')).content[0].text).toMatch(/Ada \(ada@example.com\), but you don't have access/)
    listed({ email: 'ada@example.com' })
    expect((await callTool('who_am_i')).content[0].text).toMatch(/You have access/)
    withDb.mockRejectedValue(new Error('down'))
    const r = await callTool('who_am_i')
    expect(r.isError).toBeUndefined()
    expect(r.content[0].text).toMatch(/Ada \(ada@example.com\).*can't be checked/)
  })

  test('a tool that isn\'t open runs only for someone on the list', async () => {
    const refused = await callTool('rename', { title: 'x' })
    expect(refused).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/Ada.*don't have access.*Settings/) }] })
    expect(rename).not.toHaveBeenCalled()
    listed({ email: 'ada@example.com' })
    expect(await callTool('rename', { title: 'x' })).toEqual({ content: [{ type: 'text', text: 'Renamed.' }] })
    expect(rename.mock.calls[0][0]).toMatchObject({ args: { title: 'x' }, user: { sub: 'u1' }, client: { collection: expect.any(Function) } })
  })

  test('nothing runs when the access list can\'t be read', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    withDb.mockRejectedValueOnce(new Error('down'))
    expect((await callTool('rename', { title: 'x' })).isError).toBe(true)
    withDb.mockImplementationOnce((p, fn) => fn({ collection: () => ({ findOne: async () => { throw new Error('down') } }) }))
    expect((await callTool('rename', { title: 'x' })).isError).toBe(true)
    expect(rename).not.toHaveBeenCalled()
  })

  test.each([
    [undefined, /title is required/],
    [null, /must be an object/],
    [[], /must be an object/],
    [{ title: 5 }, /title must be a string/],
    [{ title: 'too long' }, /at most 5/],
    [{ title: 'x', kind: 'c' }, /kind must be one of: a, b/],
    [{ title: 'x', extra: 1 }, /extra is not a known argument/],
    [JSON.parse('{"title":"x","__proto__":1}'), /__proto__ is not a known argument/]
  ])('arguments %j are refused before the tool runs', async (args, message) => {
    listed({ email: 'ada@example.com' })
    const r = await callTool('rename', args)
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toMatch(message)
    expect(rename).not.toHaveBeenCalled()
  })

  test('a tool\'s unexpected error reaches neither the person nor the log', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    listed({ email: 'ada@example.com' })
    rename.mockRejectedValue(new Error('secret content'))
    const r = await callTool('rename', { title: 'x' })
    expect(r.isError).toBe(true)
    expect(JSON.stringify([r, log.mock.calls])).not.toContain('secret')
    expect(r.content[0].text).toMatch(/may not have been completed/)
  })

  test('a reading tool that fails says that nothing was changed', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const handler = async () => { throw new Error('secret content') }
    const { call } = createRegistry([{ ...renameTool, open: true, annotations: { readOnlyHint: true }, handler }])
    expect(await call('rename', { args: { title: 'x' }, params: {}, user: {} })).toMatchObject({
      isError: true,
      content: [{ text: 'Something went wrong and I couldn\'t read that. Nothing was changed. Try again in a few minutes.' }]
    })
  })

  test('a token that isn\'t an access token gets a 401', async () => {
    const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`
    expect((await post({ id: 1, method: 'ping' }, jwt({ type: 'refresh_token' }))).statusCode).toBe(401)
    expect((await post({ id: 1, method: 'ping' }, jwt({ type: 'access_token' }))).statusCode).toBe(200)
    expect((await post({ id: 1, method: 'ping' }, jwt({}))).statusCode).toBe(200)
  })

  test('a tool whose schema has a rule that isn\'t checked can\'t be registered', () => {
    const tool = { ...renameTool, inputSchema: { type: 'object', properties: { t: { type: 'string', maxLength: 5, pattern: 'x' } }, additionalProperties: false } }
    expect(() => createRegistry([tool])).toThrow(/pattern/)
  })

  test('bad input is refused', async () => {
    expect((await post('{nope')).statusCode).toBe(400)
    expect((await post('null')).statusCode).toBe(400)
    expect((await post({ id: 1, method: 'tools/call', params: { name: 'delete_all' } })).body.error.code).toBe(-32602)
    expect((await main({ __ow_method: 'get', __ow_headers: { authorization: 'Bearer good' } })).statusCode).toBe(405)
  })

  test('is not available to an org without the feature', async () => {
    process.env.__OW_NAMESPACE = namespaceWith(false)
    expect((await post({ id: 1, method: 'tools/list' })).statusCode).toBe(404)
    expect(global.fetch).not.toHaveBeenCalled()
  })
})
