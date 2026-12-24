// For checking the pages in a real browser without reaching a deployed environment. A page opened on localhost sends its
// answers to API_HOST_OUTSIDE_APP_BUILDER, which is a real host with real people's data. Always start the browser here.
//
//   const browser = await localBrowser(require('playwright-core').chromium, { api, launch: { executablePath } })
//   const page = await (await browser.newContext()).newPage()
//   ...
//   console.log(browser.refused) // what the page wanted from elsewhere
//
// `api({ method, path, query, body })` answers the App Builder calls and returns { status, body }. Without it they are refused.
const LOCAL = ['localhost', '127.0.0.1']
const RULES = `MAP * ~NOTFOUND, ${LOCAL.map((host) => `EXCLUDE ${host}`).join(', ')}`
const ANY = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

async function answer (route, api, refused) {
  const request = route.request()
  const { hostname, host, pathname, searchParams } = new URL(request.url())
  if (LOCAL.includes(hostname)) return route.continue()
  if (!api || !hostname.endsWith('.adobeio-static.net')) {
    refused.push(`${request.method()} ${host}${pathname}`)
    return route.abort()
  }
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: ANY })
  const { status = 200, body } = await api({ method: request.method(), path: pathname, query: Object.fromEntries(searchParams), body: request.postData() ? JSON.parse(request.postData()) : undefined })
  return route.fulfill({ status, headers: { ...ANY, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

async function localBrowser (chromium, { api, launch = {} } = {}) {
  // the browser itself can't find any other host, whatever the routes below miss
  const browser = await chromium.launch({ ...launch, args: [...(launch.args || []), `--host-resolver-rules=${RULES}`] })
  const refused = []
  return {
    refused,
    close: () => browser.close(),
    async newContext (options) {
      const context = await browser.newContext({ ...options, serviceWorkers: 'block' })
      await context.route('**/*', (route) => answer(route, api, refused))
      return context
    }
  }
}

module.exports = { localBrowser }
