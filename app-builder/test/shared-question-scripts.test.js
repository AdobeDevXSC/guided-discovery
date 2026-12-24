// The scripts that write questions stop before they open a database when they would change a set in the wrong way for an org with
// the "shared-questions" feature.
const path = require('path')

const WORKSPACE = path.join(__dirname, 'fixtures/fake-workspace.json')
const argv = process.argv
let opened
beforeEach(() => {
  opened = jest.fn(() => { throw Error('opened the database') })
  jest.resetModules()
  jest.doMock('../actions/lib/features', () => ({ ...jest.requireActual('../actions/lib/features'), enabled: () => true }))
  jest.doMock('../scripts/lib/workspace-db', () => ({ ...jest.requireActual('../scripts/lib/workspace-db'), dbOf: opened, fromEnvFile: () => ({ label: 'env', namespace: 'example-source' }) }))
  jest.doMock('@adobe/aio-sdk', () => ({ Core: { AuthClient: { generateAccessToken: opened } } }))
  for (const name of ['log', 'error']) jest.spyOn(console, name).mockImplementation(() => {})
})
afterEach(() => {
  process.argv = argv
  jest.restoreAllMocks()
  for (const name of ['../actions/lib/features', '../scripts/lib/workspace-db', '@adobe/aio-sdk']) jest.dontMock(name)
})

const load = (script, args) => {
  process.argv = ['node', script, ...args]
  return require(`../scripts/${script}`)
}

test.each([
  ['seed-questions', '--questions'],
  ['add-question-options', '--options']
])('%s refuses the set that nothing uses, and takes the shared one', async (script, flag) => {
  const file = path.join(__dirname, 'fixtures', 'set-of-self-guided.json')
  jest.doMock('fs', () => {
    const fs = jest.requireActual('fs')
    return { ...fs, readFileSync: (p, ...rest) => (p === file ? JSON.stringify({ assessment: global.setKey, sections: [], questions: [], questionId: 'focus', options: [] }) : fs.readFileSync(p, ...rest)) }
  })
  try {
    const { main } = load(script, ['--file', WORKSPACE, flag, file])
    global.setKey = 'self-guided'
    await expect(main()).rejects.toThrow('stored under "facilitator-led"')
    expect(opened).not.toHaveBeenCalled()
    global.setKey = 'facilitator-led'
    await expect(main()).rejects.toThrow('opened the database')
  } finally {
    delete global.setKey
    jest.dontMock('fs')
  }
})

test.each([
  [['--questions', '--update'], false],
  [['--questions', '--overwrite'], false],
  [['--questions', '--update', '--overwrite-shared-questions'], true],
  [['--questions'], true],
  [['--update'], true]
])('copy-settings with %j reaches the database: %s', async (args, reaches) => {
  const exit = jest.spyOn(process, 'exit').mockImplementation(() => {})
  load('copy-settings', ['--target-file', WORKSPACE, ...args])
  await new Promise((resolve) => setImmediate(resolve))
  expect(exit).toHaveBeenCalledWith(1)
  expect(opened).toHaveBeenCalledTimes(reaches ? 1 : 0)
  if (!reaches) expect(console.error.mock.calls.flat().join(' ')).toContain('--overwrite-shared-questions')
})
