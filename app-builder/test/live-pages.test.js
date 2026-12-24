// What a person sees and what is saved when the published questions differ from the ones built into a page: the built
// pages' own scripts run in a small stand-in for a browser, against the real actions and an in-memory database.
jest.mock('../actions/lib/db', () => ({ ...jest.requireActual('../actions/lib/db'), withDb: jest.fn() }))
const fs = require('fs')
const path = require('path')
const { withDb } = require('../actions/lib/db')
const bank = require('../actions/lib/questions')
const servePage = require('../actions/assessment-page').main
const ACTIONS = { assessments: require('../actions/assessments').main, 'guided-discovery': require('../actions/guided-discovery').main }
const { ADMIN_ASSESSMENT_IDS } = require('../actions/assessments/schema')
const { plan } = require('../scripts/seed-questions')
const FEEDBACK = require('../scripts/facilitator-feedback-questions.json')
const { CONFIG, environments, hasFeature } = require('../environments')
const { fakeDb } = require('./fixtures/versions-db')
const { contentData } = require('./fixtures/content-db')
const { openPage } = require('./fixtures/mini-dom')

const saved = { ns: process.env.__OW_NAMESPACE, fetch: global.fetch }
const LONG = 'x'.repeat(200)
let db
let sets // the assessments whose questions the page uses

beforeEach(() => {
  const data = contentData('ada@example.com')
  const at = new Map(data.assessment_questions.filter((q) => q.assessment === 'facilitator-led').map((q) => [q.section, q.sectionOrder]))
  data.assessment_questions.push(...plan(FEEDBACK, '2026-02-01T10:00:00.000Z').map((q) => ({ ...q, sectionOrder: at.get(q.section) }))) // as seed-questions.js places them
  for (const name of ['assessment_responses', 'cja_assessments', 'cja_users', 'answer_errors']) data[name] = []
  db = fakeDb(data)
  sets = ['self-guided', 'facilitator-led', 'aem-sites']
  forget()
  withDb.mockReset().mockImplementation((params, fn) => fn(db.client))
  process.env.__OW_NAMESPACE = environments().find((e) => hasFeature(e.org, 'content-mcp')).namespace
  global.fetch = jest.fn(async (url) => ({ ok: true, text: async () => fs.readFileSync(path.join(__dirname, '../web-src', path.basename(new URL(url).pathname)), 'utf8') }))
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  jest.restoreAllMocks()
  if (saved.ns === undefined) delete process.env.__OW_NAMESPACE
  else process.env.__OW_NAMESPACE = saved.ns
  global.fetch = saved.fetch
})

const forget = () => ADMIN_ASSESSMENT_IDS.forEach((id) => bank.forget(id))
const shareQuestions = () => jest.replaceProperty(CONFIG.orgs.marketing, 'features', [...CONFIG.orgs.marketing.features, 'shared-questions'])
/** Changes a question in the bank: `edit` gets the stored document. */
function change (questionId, edit) {
  const found = db.data.get('assessment_questions').filter((q) => sets.includes(q.assessment) && q.questionId === questionId)
  expect(found.length).toBeGreaterThan(0)
  found.forEach(edit)
  forget()
}
const retire = (...ids) => ids.forEach((id) => change(id, (q) => { q.retired = true }))
const relabel = (questionId, option, label) => change(questionId, (q) => { q.options.find((o) => o.id === option).label = label })
const takeOut = (questionId, option) => change(questionId, (q) => { expect(q.options.some((o) => o.id === option)).toBe(true); q.options = q.options.filter((o) => o.id !== option) })
const makeRequired = (...ids) => ids.forEach((id) => change(id, (q) => { q.required = true }))

const api = async (url, { method = 'GET', body } = {}) => {
  const { pathname, searchParams } = new URL(url)
  const res = await ACTIONS[pathname.split('/').at(-1)]({ __ow_method: method.toLowerCase(), __ow_headers: {}, ...Object.fromEntries(searchParams), ...(body && JSON.parse(body)) })
  return { ok: res.statusCode < 400, status: res.statusCode, text: async () => typeof res.body === 'string' ? res.body : JSON.stringify(res.body) }
}
async function open (assessment, { view = 'practitioner', localStorage } = {}) {
  const res = await servePage({ assessment })
  expect(res.statusCode).toBe(200)
  const page = openPage(res.body, { url: `http://localhost:9000/page?assessment=${assessment}&view=${view}`, fetch: api, localStorage })
  await page.tick()
  expect(page.errors).toEqual([])
  return page
}
/** Fills in the start form, as a person would, and waits for the first page. */
async function start (assessment, options) {
  const page = await open(assessment, options)
  const fill = { first: 'Ada', last: 'Lee', email: 'ada@example.com', phone: '5550100', org: 'Acme', zip: '12345' }
  for (const [id, value] of Object.entries(fill)) page.document.getElementById('gate-' + id).value = value
  for (const id of ['country', 'jobtitle', 'department', 'product', 'industry', 'state']) {
    const field = page.document.getElementById('gate-' + id)
    if (field) field.value = field.localName === 'select' ? (field.options.find((o) => /^(United States|US|Retail)/.test(o.value)) || field.options[1] || field.options[0]).value : 'California'
  }
  page.run('submitGate()')
  await page.tick()
  expect(page.document.getElementById('gate-screen').classList.contains('open')).toBe(false)
  expect(page.errors).toEqual([])
  return page
}
const response = () => db.list('assessment_responses')[0]
const answersOf = (section) => ((response().sections || {})[section] || {}).answers || {}
const meets = (page, section) => page.run(`pageRequirementsMet('${section}') || pageRequirementMessage('${section}')`)
/** Opens the page again on the same device; `times` reloads in a row. */
async function reload (page, assessment, times = 1) {
  for (let i = 0; i < times; i++) {
    page.run('window.__gdPersistNow()')
    const { data } = page.window.localStorage
    page = await open(assessment, { localStorage: { ...data } })
    const resume = page.document.querySelectorAll('.guide-lightbox-actions button').find((b) => b.textContent === 'Resume')
    resume.click()
    await page.tick()
  }
  return page
}

// the two pages with every CJA question
const FULL = [['facilitator-attendees', () => {}], ['self-guided', () => shareQuestions()]]

describe('texts from the bank are shown as text', () => {
  const EVIL = 'R&D <img src=x onerror="boom()">'

  test.each([['self-guided'], ['facilitator'], ['facilitator-attendees']])('%s: an option name can never become HTML, and the guide gets it as it is written', async (assessment) => {
    // where the org has the page with attendees, that one is served instead of the plain page
    if (assessment === 'facilitator') jest.replaceProperty(CONFIG.orgs.marketing, 'features', ['content-mcp'])
    change('needs', (q) => { q.options[0].label = EVIL; q.options.push({ id: 'added-need', label: 'A&B ' + EVIL }) })
    relabel('owners', 'analyst', EVIL)
    relabel('success', 'faster-decisions', EVIL)
    const page = await start(assessment)
    page.run(`DISC.bucket='both'; DISC.checked.add('personalization'); DISC.checked.add('added-need'); DISC.answers.success=new Set(['Faster decisions']); ROLE_FLAGGED.add('analyst'); renderDiscovery(); renderRoles(); renderSummary()`)
    expect(page.document.body.textContent).toContain(EVIL)
    expect(page.document.body.querySelectorAll('img[onerror]').length).toBe(0)
    const guide = JSON.stringify(page.run('buildResponsePayload()'))
    expect(guide).toContain(JSON.stringify(EVIL).slice(1, -1))
    expect(guide).not.toContain('R&amp;D')
    if (assessment === 'facilitator-attendees') {
      expect(JSON.stringify(page.run('buildModernizationGuidePayload()'))).not.toContain('R&amp;D')
      expect(page.document.querySelectorAll('#roles-grid input').map((i) => i.getAttribute('aria-label'))).toContain('Owner today for ' + EVIL)
    }
    expect(page.errors).toEqual([])
  })

  test('AEM Sites: a new name is on the button, in the summary and in the copied text, and the same key is saved', async () => {
    relabel('q0-2', 'healthcare-and-life-sciences', EVIL)
    const page = await start('aem-facilitator')
    page.run("ANS['0.2']=new Set(['Healthcare and life sciences']); renderSection(0); renderSummary()")
    const buttons = page.document.querySelectorAll('#discovery-inner button[data-val]')
    expect(buttons.find((b) => b.dataset.val === 'Healthcare and life sciences').textContent).toContain(EVIL)
    expect(page.document.querySelectorAll('img[onerror]').length).toBe(0)
    expect(page.document.getElementById('print-summary').textContent).toContain(EVIL)
    expect(page.run('answersAsText()')).toContain(EVIL)
    page.run("markComplete('discovery')")
    await page.tick()
    expect(answersOf('estate')['q0-2']).toEqual(['healthcare-and-life-sciences'])
  })

  test('a very long word breaks inside an answer tile, and only then is anything changed', async () => {
    const styles = (page) => page.document.querySelectorAll('style').map((s) => s.textContent).join('')
    expect(styles(await open('self-guided'))).not.toContain('.answer-tile{min-width:0}')
    relabel('success', 'faster-decisions', LONG)
    expect(styles(await open('self-guided'))).toMatch(/\.answer-tile\{overflow-wrap:anywhere\}\.answer-tile\{min-width:0\}/)
  })
})

describe('AEM Sites: order and retired sections', () => {
  test('copied text and the download follow the order in the bank', async () => {
    const rows = db.data.get('assessment_questions').filter((q) => q.assessment === 'aem-sites')
    const orders = [...new Set(rows.map((q) => q.sectionOrder))].sort((a, b) => a - b)
    const [first, second] = [orders[1], orders[2]]
    for (const q of rows) if (q.sectionOrder === first || q.sectionOrder === second) q.sectionOrder = q.sectionOrder === first ? second : first
    forget()
    const page = await open('aem-facilitator')
    const text = page.run('answersAsText()')
    expect(text.indexOf('\n2. ')).toBeGreaterThan(0)
    expect(text.indexOf('\n2. ')).toBeLessThan(text.indexOf('\n1. '))
    expect(page.run('answersPayload().sections.map(s=>s.title)').slice(1, 3)).toEqual(page.run('[SECTIONS[2].title,SECTIONS[1].title]'))
  })

  test('the Discovery step goes when it has nothing left to ask, and stays when it has', async () => {
    expect((await open('aem-facilitator')).run('workflowPages()')).toContain('discovery')
    retire(...db.data.get('assessment_questions').filter((q) => q.assessment === 'aem-sites' && q.section === 'estate').map((q) => q.questionId))
    const page = await open('aem-facilitator')
    const asks = page.run('discoveryQuestions().length') > 0
    expect(page.run('hasDiscovery()')).toBe(asks)
    expect(page.run('workflowPages()').includes('discovery')).toBe(asks)
    expect(asks).toBe(false)
    expect(page.run('answersAsText()')).not.toMatch(/^0\. /m)
  })

  test('a required text under a question that is not shown never stops the section', async () => {
    const rows = db.data.get('assessment_questions').filter((q) => q.assessment === 'aem-sites')
    const text = rows.find((q) => q.questionId.endsWith('-name'))
    makeRequired(text.questionId)
    retire(text.questionId.replace(/-name$/, ''))
    const page = await start('aem-facilitator')
    const n = page.run(`SECTIONS.findIndex(s=>s.qs.some(q=>q.id.startsWith('${text.questionId.match(/^q(\d+)-/)[1]}.')))`)
    expect(n).toBeGreaterThan(-1)
    const id = n ? 's' + n : 'discovery'
    page.run(`markComplete('${id}')`)
    await page.tick()
    expect(page.run(`COMPLETED.has('${id}')`)).toBe(true)
  })
})

// lib/asked-questions.js knows by these names that a response's page asked all the questions: never change them
test.each([
  ['facilitator-attendees', () => {}, 'app-builder:/facilitator-attendees.html'],
  ['self-guided', () => shareQuestions(), 'app-builder:/self-guided-shared.html']
])('%s: a response keeps the name of the page it came from', async (assessment, arrange, name) => {
  arrange()
  await start(assessment)
  expect(response().source.source).toBe(name)
})

describe.each(FULL)('%s: questions only some people are asked', (assessment, arrange) => {
  beforeEach(() => {
    arrange()
    change('focus', (q) => { q.required = false })
    change('needs', (q) => { q.required = false })
  })

  // [parent, its text field, section]
  test.each([
    ['metrics-suggested', 'metrics-custom', 'discovery'],
    ['tp-tools', 'tp-tools-other', 'identity'],
    ['id-stitch-method', 'id-stitch-notes', 'identity'],
    ['budget-owner', 'budget-owner-name', 'roles']
  ])('a required text under %s holds nobody up once that is retired', async (parent, field, section) => {
    change('identity-current', (q) => { q.required = false })
    change('identity-target', (q) => { q.required = false })
    makeRequired(field)
    const ready = async () => {
      const page = await open(assessment)
      page.run("DISC.answers['business-segment']=new Set(['B2B'])") // everyone has to answer this one
      return page
    }
    if (field !== 'budget-owner-name') {
      const page = await ready()
      expect(meets(page, section)).toMatch(/^Please answer/)
      page.run(`DISC.text['${field}']='Mine'`)
      expect(meets(page, section)).toBe(true)
    }
    retire(parent)
    expect(meets(await ready(), section)).toBe(true)
  })

  test('a required question is only needed, and only listed, when it is asked', async () => {
    change('identity-current', (q) => { q.required = false })
    change('identity-target', (q) => { q.required = false })
    change('status', (q) => { q.required = false })
    makeRequired('cja-source-count', 'gov-regulation-notes')
    const page = await open(assessment)
    const listed = (section) => page.document.querySelectorAll(`.req-note[data-req-page="${section}"] li`).map((li) => li.textContent).join('\n')
    const texts = Object.fromEntries(['cja-source-count', 'gov-regulation-notes'].map((id) => [id, db.data.get('assessment_questions').find((q) => q.questionId === id).title.slice(0, 40)]))
    page.run("CONFIG.client.industry='Retail'; revalidateCompletion()")
    expect([meets(page, 'identity'), meets(page, 'governance')]).toEqual([true, true])
    expect(listed('identity')).not.toContain(texts['cja-source-count'])
    expect(listed('governance')).not.toContain(texts['gov-regulation-notes'])
    const stage = page.run("CJA_STAGE_ANSWERS.find(a=>a.id==='cja-source-count').stages[0]")
    page.run(`cjaStage=()=>({...cjaDerive('',''),stage:'${stage}'}); isComplianceFamily=()=>true; revalidateCompletion()`)
    expect([meets(page, 'identity'), meets(page, 'governance')]).not.toContain(true)
    expect(listed('identity')).toContain(texts['cja-source-count'])
    expect(listed('governance')).toContain(texts['gov-regulation-notes'])
    page.run("DISC.text['gov-regulation-notes']='GDPR'")
    expect(meets(page, 'governance')).toBe(true)
  })
})

describe.each(FULL)('%s: finishing from the hub', (assessment, arrange) => {
  test.each(['hubContinue()', 'hubFinishWrapUp()'])('%s: a restored session without a business type is sent back to it, and finishes once it is there', async (finish) => {
    arrange()
    for (const q of db.data.get('assessment_questions')) if (q.required && q.questionId !== 'business-segment') change(q.questionId, (x) => { x.required = false })
    let page = await start(assessment)
    // as saved by the page that asked 23 questions: every step done, no business type (and an industry that doesn't suggest one)
    page.run('industryPreselectSegment=()=>{}; delete DISC.answers["business-segment"]; for(const p of workflowPages())COMPLETED.add(p); COMPLETED.delete("modernization-guide")')
    page = await reload(page, assessment)
    page.run('for(const p of HUB_PAGES)COMPLETED.add(p); showPage("hub"); window.guides=0; beginFinalization=()=>{window.guides++}')
    page.run(finish)
    expect([page.window.guides, page.window.CURRENT_PAGE_ID]).toEqual([0, 'discovery'])
    expect(page.document.body.textContent).toContain(page.run("pageRequirementMessage('discovery')"))
    page.run("DISC.answers['business-segment']=new Set(['B2B']); for(const p of workflowPages())if(p!=='modernization-guide')COMPLETED.add(p); showPage('hub')")
    page.run(finish)
    expect(page.window.guides).toBe(1)
  })
})

describe.each(FULL)('%s: an answer that is retired after it was saved', (assessment, arrange) => {
  beforeEach(arrange)

  const answer = `DISC.bucket='activation'; DISC.checked.add('personalization'); DISC.checked.add('messaging');
    DISC.answers.success=new Set(['Faster decisions']); DISC.answers['fix-one-thing']=new Set(['Speed of access']); ID_CURRENT='none'; ID_TARGET='deterministic-login';
    GOV_STATUS['data-labels']='gap'; GOV_STATUS['access-groups']='gap'; ROLE_OWNERS.analyst='Pat Lee'; ROLE_OWNERS.marketer='Kim'; DF.selected.add('evar-product'); DF_QUANTITY['evar-product']='one';`
  const GONE = [['focus', 'activation'], ['needs', 'personalization'], ['success', 'faster-decisions'], ['identity-target', 'deterministic-login'], ['status', 'data-labels'], ['owners', 'analyst'], ['tracked', 'evar-product']]
  const save = async (page) => { page.run('window.__gdSave().then(()=>{window.outcome="saved"},e=>{window.outcome=e.message})'); await page.tick(); return page.window.outcome }

  test('coming back opens every step, keeps what was saved until the person answers again, and goes on', async () => {
    let page = await start(assessment)
    page.run(answer)
    expect(await save(page)).toBe('saved')
    const before = JSON.parse(JSON.stringify(response().sections))
    for (const [q, o] of GONE) takeOut(q, o)

    page = await reload(page, assessment, 2)
    expect(page.errors).toEqual([])
    expect(page.run('[DISC.bucket,[...DISC.checked],[...(DISC.answers.success||[])],ID_CURRENT,ID_TARGET,Object.keys(GOV_STATUS),Object.keys(ROLE_OWNERS),[...DF.selected]]'))
      .toEqual([null, ['messaging'], [], 'none', null, ['access-groups'], ['marketer'], []])
    page.run('for(const p of ["discovery","data-foundations","segmentation","identity","governance","roles","strategy-adoption","summary"])showPage(p); renderSummary()')
    page.run("DISC.answers['fix-one-thing']=new Set(['Data quality & trust'])")
    expect(await save(page)).toBe('saved')
    expect(page.errors).toEqual([])
    const now = response().sections
    expect(now.discovery.answers['fix-one-thing']).toEqual(['data-quality-and-trust'])
    now.discovery.answers['fix-one-thing'] = before.discovery.answers['fix-one-thing']
    for (const [name, { answers }] of Object.entries(before)) expect([name, now[name].answers]).toEqual([name, answers])

    // a new answer replaces the old one, the retired part goes with it
    page.run("DISC.bucket='both'; DISC.checked.add('content-supply-chain'); ID_TARGET='cross-channel'")
    expect(await save(page)).toBe('saved')
    expect(answersOf('discovery')).toMatchObject({ focus: ['both'], needs: ['messaging', 'content-supply-chain'] })
    expect(answersOf('identity')['identity-target']).toEqual(['cross-channel'])
    expect(meets(page, 'discovery')).toBe(true)
  })

  test('an answer retired while the page is open: a saved one stays, a new one is left out, and the rest is saved', async () => {
    const page = await start(assessment)
    page.run("DISC.bucket='activation'; DISC.answers.success=new Set(['Faster decisions'])")
    expect(await save(page)).toBe('saved')
    takeOut('focus', 'activation')
    takeOut('fix-one-thing', 'speed-of-access')
    page.run("DISC.answers['fix-one-thing']=new Set(['Speed of access']); DISC.answers.pain=new Set([\"Reports aren't trusted\"])")
    expect(await save(page)).toBe('saved')
    expect(answersOf('discovery')).toEqual(expect.objectContaining({ focus: ['activation'], success: ['faster-decisions'], pain: ['reports-arent-trusted'] }))
    expect(answersOf('discovery')['fix-one-thing'] || []).toEqual([])
    retire('success')
    page.run("DISC.answers.success=new Set(['Faster decisions','Better ROI / attribution']); DISC.answers.pain=new Set()")
    expect(await save(page)).toBe('saved')
  })
})

test.each([
  ['self-guided', "DISC.bucket='both'; DISC.checked.add('messaging'); DISC.answers['fix-one-thing']=new Set(['Speed of access'])", 'fix-one-thing', 'speed-of-access', () => answersOf('discovery').needs],
  ['facilitator', "DISC.bucket='both'; DISC.checked.add('messaging'); DISC.answers['fix-one-thing']=new Set(['Speed of access'])", 'fix-one-thing', 'speed-of-access', () => answersOf('discovery').needs],
  ['aem-facilitator', "ANS['0.2']=new Set(['Public sector']); TEXT['0.1']='Acme'", 'q0-2', 'public-sector', () => answersOf('estate')['q0-1']]
])('%s: an answer retired while the page is open does not stop Continue', async (assessment, answer, question, option, other) => {
  if (assessment === 'facilitator') jest.replaceProperty(CONFIG.orgs.marketing, 'features', ['content-mcp'])
  const page = await start(assessment)
  takeOut(question, option)
  page.run(answer + ";markComplete('discovery')")
  await page.tick()
  expect(page.run("COMPLETED.has('discovery')")).toBe(true)
  expect(other()).toBeTruthy()
  expect(JSON.stringify(response().sections)).not.toContain(option)
})
