// Without a database the live questions are left out (they are tested in assessment-page.test.js).
jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn(async () => { throw new Error('no database') }) }))
const { SHARED } = require('./fixtures/features')
const { main } = require('../actions/assessment-download')
const { environments, hasFeature } = require('../environments')

const ENVS = environments()
const PROD = ENVS.find((e) => e.primary && e.target === 'production').namespace
const STAGE = ENVS.find((e) => e.primary && e.target === 'stage').namespace

describe('assessment download action', () => {
  const savedNamespace = process.env.__OW_NAMESPACE
  const savedFetch = global.fetch
  let consoleError

  beforeEach(() => { consoleError = jest.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => {
    if (savedNamespace === undefined) delete process.env.__OW_NAMESPACE
    else process.env.__OW_NAMESPACE = savedNamespace
    global.fetch = savedFetch
    consoleError.mockRestore()
  })

  test.each([
    ['self-guided', 'self-guided.html', 'aa-to-cja-self-guided.html'],
    ['facilitator', 'facilitator.html', 'aa-to-cja-facilitator.html'],
    ['aem-facilitator', 'aem-facilitator.html', 'aem-sites-facilitator.html']
  ])('serves the %s form as an environment-specific attachment', async (form, file, name) => {
    process.env.__OW_NAMESPACE = PROD
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => `<!doctype html><script>const API_HOST_OUTSIDE_APP_BUILDER = 'https://stage.example';</script>`
    })

    const result = await main({ form })

    expect(global.fetch).toHaveBeenCalledWith(`https://${PROD}.adobeio-static.net/${file}`, expect.anything())
    expect(result.statusCode).toBe(200)
    expect(result.headers['Content-Disposition']).toBe(`attachment; filename="${name}"`)
    expect(result.body).toContain(`const API_HOST_OUTSIDE_APP_BUILDER='https://${PROD}.adobeio-static.net';`)
  })

  test('rejects unknown forms without requesting a page', async () => {
    global.fetch = jest.fn()

    const result = await main({ form: 'unknown' })
    const prototypeKeyResult = await main({ form: '__proto__' })

    expect(result.statusCode).toBe(400)
    expect(prototypeKeyResult.statusCode).toBe(400)
    expect((await main({ form: ['self-guided'] })).statusCode).toBe(400)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  test('returns an error when the environment cannot be determined', async () => {
    delete process.env.__OW_NAMESPACE
    const result = await main({ form: 'self-guided' })

    expect(result.statusCode).toBe(500)
  })

  test.each(ENVS.filter((e) => !e.primary).map((e) => [e.name, e.namespace]))('in %s serves the page with its own host', async (name, ns) => {
    process.env.__OW_NAMESPACE = ns
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => `<script>const API_HOST_OUTSIDE_APP_BUILDER = 'https://stage.example';</script>`
    })
    const result = await main({ form: 'self-guided' })
    expect(global.fetch).toHaveBeenCalledWith(`https://${ns}.adobeio-static.net/${SHARED ? 'self-guided-shared' : 'self-guided'}.html`, expect.anything())
    expect(result.body).toContain(`const API_HOST_OUTSIDE_APP_BUILDER='https://${ns}.adobeio-static.net';`)
  })

  test.each(ENVS.map((e) => [e.name, e.namespace, hasFeature(e.org, 'facilitator-attendees')]))('in %s the facilitator-attendees form follows the org feature', async (name, ns, on) => {
    process.env.__OW_NAMESPACE = ns
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => `<script>const API_HOST_OUTSIDE_APP_BUILDER = 'https://stage.example';</script>`
    })
    const result = await main({ form: 'facilitator-attendees' })
    if (on) {
      expect(global.fetch).toHaveBeenCalledWith(`https://${ns}.adobeio-static.net/facilitator-attendees.html`, expect.anything())
      expect(result.statusCode).toBe(200)
      expect(result.headers['Content-Disposition']).toBe('attachment; filename="aa-to-cja-facilitator-attendees.html"')
    } else {
      expect(result.statusCode).toBe(404)
      expect(global.fetch).not.toHaveBeenCalled()
    }
  })

  test('the facilitator-attendees form is on in at least one org and off in another', () => {
    const orgs = [...new Set(ENVS.map((e) => e.org))]
    expect(orgs.some((o) => hasFeature(o, 'facilitator-attendees'))).toBe(true)
    expect(orgs.some((o) => !hasFeature(o, 'facilitator-attendees'))).toBe(true)
  })

  test('returns an error when the generated page cannot be fetched', async () => {
    process.env.__OW_NAMESPACE = STAGE
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404 })
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    const result = await main({ form: 'facilitator' })

    expect(result.statusCode).toBe(502)
  })
})
