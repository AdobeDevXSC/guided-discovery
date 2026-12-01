// Deleting a profile also deletes its LLM log entries (they hold a copy of the profile), except running ones.
jest.mock('../actions/lib/db', () => {
  const actual = jest.requireActual('../actions/lib/db')
  return { ...actual, withDb: jest.fn() }
})
const { withDb } = require('../actions/lib/db')
const admin = require('../actions/assessments-admin')

const P = '11111111-1111-4111-8111-111111111111'
const R = '22222222-2222-4222-8222-222222222222'
const id = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`

function fakeClient (data) {
  const match = (doc, filter) => Object.entries(filter).every(([k, v]) => (v && v.$in ? v.$in.includes(doc[k]) : doc[k] === v))
  return {
    collection: (name) => {
      const rows = data[name] || (data[name] = [])
      return {
        find: (filter) => ({ limit: () => ({ toArray: async () => rows.filter((d) => match(d, filter)) }) }),
        deleteOne: async (filter) => {
          const i = rows.findIndex((d) => match(d, filter))
          if (i < 0) return { deletedCount: 0 }
          rows.splice(i, 1)
          return { deletedCount: 1 }
        }
      }
    }
  }
}

test('deleting a profile deletes its LLM log entries, keeps running ones and the response', async () => {
  const now = new Date().toISOString()
  const data = {
    cja_assessments: [{ submissionId: P }],
    assessment_responses: [{ responseId: R, submissionId: P }],
    ai_analyses: [
      { analysisId: id(1), submissionId: P, responseId: R, status: 'done', createdAt: now },
      { analysisId: id(2), submissionId: null, responseId: R, status: 'failed', createdAt: now },
      { analysisId: id(3), submissionId: P, responseId: R, status: 'running', createdAt: now },
      { analysisId: id(4), submissionId: 'other', responseId: 'other', status: 'done', createdAt: now }
    ]
  }
  withDb.mockImplementation((params, fn) => fn(fakeClient(data)))
  jest.spyOn(console, 'log').mockImplementation(() => {})
  const res = await admin.main({ __ow_method: 'post', op: 'delete', dataset: 'assessments', id: P })
  expect(res.body).toEqual({ ok: true, deleted: 1, analysesDeleted: 2, analysesRunning: [id(3)] })
  expect(data.ai_analyses.map((d) => d.analysisId)).toEqual([id(3), id(4)])
  expect(data.assessment_responses).toHaveLength(1)
})
