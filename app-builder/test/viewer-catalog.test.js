// When the admin viewer asks for the assessments people added, and when its tabs change (web-src/src/catalogReads.js, api.js).
const path = require('path')
const babel = require('@babel/core')

const load = (file, imports = {}) => {
  const { code } = babel.transformFileSync(path.join(__dirname, '..', 'web-src', 'src', file), {
    babelrc: false, configFile: false, presets: [[require.resolve('@babel/preset-env'), { targets: { node: 'current' }, modules: 'commonjs' }]]
  })
  const module = { exports: {} }
  new Function('module', 'exports', 'require', code)(module, module.exports, (name) => imports[name]) // eslint-disable-line no-new-func
  return module.exports
}
const { default: createCatalogReader, FRESH_MS } = load('catalogReads.js')
const { fetchCatalog } = load('api.js', { './config.json': { 'assessments-admin': 'https://localhost/admin' } })
const LIST = [{ id: 'adobe-target', added: true }]

const saved = global.fetch
let time
let answer
let read
beforeEach(() => {
  time = 1e6
  answer = { status: 200, body: { ok: true, assessments: LIST } }
  global.fetch = jest.fn(async () => {
    if (answer instanceof Error) throw answer
    return { ok: answer.status === 200, status: answer.status, json: async () => answer.body }
  })
  const reader = createCatalogReader(fetchCatalog, () => time)
  read = (org = 'a') => reader({ token: 't', org })
})
afterEach(() => { global.fetch = saved })
const requests = () => global.fetch.mock.calls.length

test('the list is read again only after a while', async () => {
  expect(await read()).toEqual(LIST)
  time += FRESH_MS - 1
  expect(await read()).toBeUndefined()
  expect(requests()).toBe(1)
  time += 1
  expect(await read()).toEqual(LIST)
  expect(await Promise.all([read(), read()])).toEqual([undefined, undefined])
  expect(requests()).toBe(2)
})

test('the tabs stay when the added assessments could not be read, and the next view asks again', async () => {
  await read()
  time += FRESH_MS
  answer = { status: 200, body: { ok: true, assessments: [], unreadable: true } }
  expect(await read()).toBeUndefined()
  answer = Error('offline')
  await expect(read()).rejects.toThrow('offline')
  answer = { status: 200, body: { ok: true, assessments: LIST } }
  expect(await read()).toEqual(LIST)
  expect(requests()).toBe(4)
})

test('an org without the feature is asked once, and never shows the tabs of another org', async () => {
  expect(await read('a')).toEqual(LIST)
  answer = { status: 404, body: { ok: false, error: 'not here' } }
  expect(await read('b')).toBeNull()
  time += 10 * FRESH_MS
  expect(await read('b')).toBeUndefined()
  expect(requests()).toBe(2)
  answer = { status: 200, body: { ok: true, assessments: LIST } }
  expect(await read('a')).toEqual(LIST)
  expect(await read('b')).toBeNull()
  expect(requests()).toBe(3)
})
