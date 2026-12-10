// The wrap-up skill and template are kept per assessment. The CJA assessments fall back to the shared
// 'skill' / 'template' documents (so existing databases keep working); aem-sites never does.
jest.mock('../actions/lib/db', () => {
  const actual = jest.requireActual('../actions/lib/db')
  return { ...actual, withDb: jest.fn() }
})
const { withDb } = require('../actions/lib/db')
const admin = require('../actions/assessments-admin')
const guide = require('../actions/lib/guide')
const settings = require('../actions/lib/settings')

function fakeClient (data) {
  const match = (doc, filter) => Object.entries(filter).every(([k, v]) => doc[k] === v)
  return {
    collection: (name) => {
      const rows = data[name] || (data[name] = [])
      return {
        name,
        createIndex: async () => {},
        findOne: async (filter) => rows.find((d) => match(d, filter)) || null,
        find: (filter) => ({ limit: () => ({ toArray: async () => rows.filter((d) => match(d, filter)) }) }),
        insertOne: async (doc) => { rows.push({ ...doc }) },
        updateOne: async (filter, { $set }) => { Object.assign(rows.find((d) => match(d, filter)), $set) },
        deleteOne: async (filter) => {
          const i = rows.findIndex((d) => match(d, filter))
          if (i >= 0) rows.splice(i, 1)
          return { deletedCount: i >= 0 ? 1 : 0 }
        }
      }
    }
  }
}

const SHARED_SKILL = { key: 'skill', name: 'CJA wrap-up', text: 'CJA instructions' }
const SHARED_TEMPLATE = { key: 'template', text: '<h1>{{headline}}</h1>' }

describe('per-assessment wrap-up settings', () => {
  test('setting keys: shared without an assessment, own key first, shared fallback only for CJA', () => {
    expect(settings.settingKeys('skill')).toEqual(['skill'])
    expect(settings.settingKeys('skill', 'self-guided')).toEqual(['skill:self-guided', 'skill'])
    expect(settings.settingKeys('template', 'facilitator-led')).toEqual(['template:facilitator-led', 'template'])
    expect(settings.settingKeys('skill', 'aem-sites')).toEqual(['skill:aem-sites'])
  })

  test('loadConfiguration: CJA uses the shared documents, aem-sites gets none of them', async () => {
    const client = fakeClient({ app_settings: [SHARED_SKILL, SHARED_TEMPLATE] })
    const cja = await guide.loadConfiguration(client, 'self-guided')
    expect(cja.skill.text).toBe('CJA instructions')
    expect(cja.template.text).toBe('<h1>{{headline}}</h1>')
    const aem = await guide.loadConfiguration(client, 'aem-sites')
    expect(aem.skill).toBeNull()
    expect(aem.template).toBeNull()
  })

  test('loadConfiguration: an assessment\'s own skill/template wins over the shared ones', async () => {
    const client = fakeClient({
      app_settings: [SHARED_SKILL, SHARED_TEMPLATE, { key: 'skill:aem-sites', name: 'AEM', text: 'AEM instructions' }, { key: 'skill:facilitator-led', name: 'F', text: 'F instructions' }]
    })
    expect((await guide.loadConfiguration(client, 'aem-sites')).skill.text).toBe('AEM instructions')
    expect((await guide.loadConfiguration(client, 'facilitator-led')).skill.text).toBe('F instructions')
    expect((await guide.loadConfiguration(client, 'facilitator-led')).template.text).toBe('<h1>{{headline}}</h1>')
    expect((await guide.loadConfiguration(client, 'self-guided')).skill.text).toBe('CJA instructions')
  })

  test('admin settings: an unknown assessment is refused with 400', async () => {
    withDb.mockClear()
    for (const params of [
      { __ow_method: 'get', dataset: 'settings', assessment: 'nope' },
      { __ow_method: 'post', op: 'skill-save', assessment: 'nope', skill: { name: 'n', text: 't' } },
      { __ow_method: 'post', op: 'template-save', assessment: 'nope', clear: true }
    ]) {
      const res = await admin.main(params)
      expect(res.statusCode).toBe(400)
      expect(res.body).toEqual({ ok: false, error: 'invalid assessment' })
    }
    expect(withDb).not.toHaveBeenCalled()
  })

  test('admin settings: skill-save/template-save write the assessment\'s own key; GET reads it and reports what is in use', async () => {
    const data = { app_settings: [SHARED_SKILL, SHARED_TEMPLATE], ai_prompts: [] }
    withDb.mockImplementation((params, fn) => fn(fakeClient(data)))
    jest.spyOn(console, 'log').mockImplementation(() => {})

    let res = await admin.main({ __ow_method: 'get', dataset: 'settings', assessment: 'aem-sites' })
    expect(res.body).toMatchObject({ ok: true, assessment: 'aem-sites', skill: null, template: null, inUse: { skill: null, template: null } })

    res = await admin.main({ __ow_method: 'post', op: 'skill-save', assessment: 'aem-sites', skill: { name: 'AEM', text: 'AEM instructions' } })
    expect(res.body).toMatchObject({ ok: true, assessment: 'aem-sites', skill: { name: 'AEM', text: 'AEM instructions' } })
    expect(data.app_settings.find((d) => d.key === 'skill')).toMatchObject({ text: 'CJA instructions' })
    expect(data.app_settings.find((d) => d.key === 'skill:aem-sites')).toMatchObject({ text: 'AEM instructions' })

    res = await admin.main({ __ow_method: 'get', dataset: 'settings', assessment: 'self-guided' })
    expect(res.body).toMatchObject({ skill: null, inUse: { skill: 'skill', template: 'template' } })

    res = await admin.main({ __ow_method: 'get', dataset: 'settings' })
    expect(res.body).toMatchObject({ assessment: null, skill: { name: 'CJA wrap-up' }, template: { text: '<h1>{{headline}}</h1>' } })

    res = await admin.main({ __ow_method: 'post', op: 'template-save', assessment: 'aem-sites', clear: true })
    expect(res.body).toEqual({ ok: true, assessment: 'aem-sites', template: null })
    expect(data.app_settings.find((d) => d.key === 'template')).toBeTruthy()
  })
})
