// The browser for page checks never lets a page reach a deployed environment.
const { localBrowser } = require('./fixtures/local-browser')

async function open (options) {
  let handler
  const chromium = { launch: jest.fn(async () => ({ newContext: async () => ({ route: async (pattern, fn) => { handler = fn } }) })) }
  const browser = await localBrowser(chromium, options)
  await browser.newContext()
  const request = async (url, method = 'POST', data = '{"op":"start"}') => {
    const route = { request: () => ({ url: () => url, method: () => method, postData: () => data }), continue: jest.fn(), abort: jest.fn(), fulfill: jest.fn() }
    await handler(route)
    return ['continue', 'abort', 'fulfill'].filter((name) => route[name].mock.calls.length).join()
  }
  return { browser, chromium, request }
}
const API = 'https://some-stage.adobeio-static.net/api/v1/web/app/guided-discovery'

test('only localhost is reached', async () => {
  const { browser, chromium, request } = await open()
  expect(chromium.launch.mock.calls[0][0].args).toEqual(['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'])
  expect(await request('http://localhost:9123/page', 'GET')).toBe('continue')
  for (const url of [API, 'https://landing.adobe.com/x.svg', 'https://localhost.example.com/']) expect(await request(url)).toBe('abort')
  expect(browser.refused[0]).toBe('POST some-stage.adobeio-static.net/api/v1/web/app/guided-discovery')
})

test('App Builder calls are answered here, never passed on', async () => {
  const api = jest.fn(async () => ({ body: {} }))
  const { request } = await open({ api })
  expect(await request(API)).toBe('fulfill')
  expect(api.mock.calls[0][0]).toMatchObject({ method: 'POST', path: '/api/v1/web/app/guided-discovery', body: { op: 'start' } })
  expect(await request('https://landing.adobe.com/x.svg')).toBe('abort')
})
