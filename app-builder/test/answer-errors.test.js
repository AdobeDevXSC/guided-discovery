// Rejected answers are recorded for the viewer's Errors page, without the names people typed.
const errorsLog = require('../actions/lib/answer-errors')

describe('answer errors', () => {
  test('owner, sort and item messages keep the option id and drop the text', () => {
    expect(errorsLog.maskMessage('invalid owner answer analyst=Pat Lee')).toBe('invalid owner answer analyst=…')
    expect(errorsLog.maskMessage('invalid owner answer analyst:Pat Lee')).toBe('invalid owner answer analyst:…')
    expect(errorsLog.maskMessage('invalid sort answer Consent:Gap for us')).toBe('invalid sort answer …')
    expect(errorsLog.maskMessage('unknown option sponsor')).toBe('unknown option sponsor')
  })

  test('the record holds ids, masked reasons and the page without its query', () => {
    const rec = errorsLog.buildRecord({
      op: 'answer',
      responseId: 'd4d5992a-d098-4771-9554-1fa8b31be068',
      assessment: 'facilitator-led',
      view: 'executive',
      errors: { 'roles.answers.owners': 'invalid owner answer sponsor=Jane Doe' },
      headers: { referer: 'https://landing.adobe.com/x/facilitator.html?lead=abc', 'user-agent': 'UA' },
      now: '2026-01-01T00:00:00.000Z'
    })
    expect(rec).toMatchObject({
      op: 'answer',
      assessment: 'facilitator-led',
      view: 'executive',
      errors: [{ field: 'roles.answers.owners', message: 'invalid owner answer sponsor=…' }],
      page: 'https://landing.adobe.com/x/facilitator.html',
      userAgent: 'UA',
      createdAt: '2026-01-01T00:00:00.000Z'
    })
    expect(JSON.stringify(rec)).not.toMatch(/Jane|lead=abc/)
  })

  test('a failed write does not throw', async () => {
    const client = { collection: () => ({ createIndex: async () => {}, insertOne: async () => { throw new Error('down') } }) }
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    await expect(errorsLog.record(client, { op: 'save', errors: { section: 'unknown section' } })).resolves.toBeUndefined()
    spy.mockRestore()
  })
})
