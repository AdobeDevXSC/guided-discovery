const { main } = require('../actions/mcp')
const { environments, hasFeature, hostOf } = require('../environments')

const namespaceWith = (on) => environments().find((e) => hasFeature(e.org, 'content-mcp') === on).namespace
const NS = namespaceWith(true)
const METADATA = '/.well-known/oauth-protected-resource'

describe('MCP sign-in check', () => {
  const saved = { ns: process.env.__OW_NAMESPACE, fetch: global.fetch }

  beforeEach(() => {
    process.env.__OW_NAMESPACE = NS
    global.fetch = jest.fn(async (url, { headers }) => headers.Authorization === 'Bearer good'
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
    expect((await post({ method: 'notifications/initialized' })).statusCode).toBe(202)
    const { tools } = (await post({ id: 1, method: 'tools/list' })).body.result
    const r = await post({ id: 2, method: 'tools/call', params: { name: tools[0].name, arguments: {} } })
    expect(r.body.result.content[0].text).toContain('Ada (ada@example.com)')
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
