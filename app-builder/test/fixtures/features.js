// Decides whether Marketing's assessments share one set of questions between their audiences, whatever
// environments.json says today. A suite is tested with separate sets unless its *.shared.test.js file runs it with
// SHARED_QUESTIONS. (versions-db.js requires this file, so every suite with that database is covered.)
const FEATURE = 'shared-questions'
const SHARED = Boolean(global.SHARED_QUESTIONS)

const set = (config) => {
  const { marketing } = config.orgs
  marketing.features = [...marketing.features.filter((f) => f !== FEATURE), ...(SHARED ? [FEATURE] : [])]
  return config
}
set(require('../../environments.json'))
// also after jest.resetModules()
jest.doMock('../../environments.json', () => set(jest.requireActual('../../environments.json')))

// the stored set that has the questions of this assessment or audience, for the org a test runs as
const inMarketing = () => Object.values(require('../../environments.json').orgs.marketing.targets).includes(process.env.__OW_NAMESPACE)
const storedIn = (key) => (SHARED && key === 'self-guided' && inMarketing() ? 'facilitator-led' : key)

module.exports = { SHARED, storedIn }
