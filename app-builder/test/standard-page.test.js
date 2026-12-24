// The standard page (pages-master/standard-assessment.html): shows any added assessment from its questions.
const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { standardAssessment, STANDARD_MASTER, SNIPPET } = require('../scripts/build-pages')
const { problems } = require('../scripts/check-built-pages')
const { builtPages } = require('../actions/lib/assessment-pages')
const { insertLive, scriptJson } = require('../actions/lib/live-questions')
const options = require('../actions/assessments/options.json')
const { localBrowser } = require('./fixtures/local-browser')

const WEB = path.join(__dirname, '..', 'web-src')
const FILE = 'standard-assessment.html'
const master = fs.readFileSync(STANDARD_MASTER, 'utf8')
const snippet = fs.readFileSync(SNIPPET, 'utf8')
const page = standardAssessment(master, snippet).html
const HEADING = "'Work through the questions'"

test('the built page is up to date, and building it again changes nothing', () => {
  assert.ok(fs.readFileSync(path.join(WEB, FILE), 'utf8') === page, `web-src/${FILE} is out of date: run node scripts/build-pages.js`)
  assert.ok(standardAssessment(page, snippet).html === page)
})

test('the dropdown lists are exactly the ones the server accepts', () => {
  const lists = JSON.parse(page.match(/\/\*profile-options\*\/(.*?)\/\*end-profile-options\*\//)[1])
  assert.deepStrictEqual(lists, { countries: options.countries, primaryProducts: options.primaryProducts, industries: options.industries })
})

test('the wrap-up code uses the page\'s own API address and guide name, without the test hook', () => {
  assert.ok(!page.includes("fetch(BASE + '/guided-discovery"))
  assert.ok(!page.includes('Analytics-Modernization-Guide'))
  assert.ok(!page.includes('wrapupTest'))
})

test('the build refuses a score, and facilitator wording outside its markers', () => {
  assert.ok(master.includes(HEADING))
  const saying = (text) => () => standardAssessment(master.replace(HEADING, () => `'${text}'`), snippet)
  assert.throws(saying('See your readiness score'), /shows no score/)
  assert.throws(saying('Your facilitator asks the questions'), /to people doing it alone/)
})

test('the build refuses a master without one place for the assessment', () => {
  assert.throws(() => standardAssessment(master.replace('id="assessment-config"', 'id="other"'), snippet), /exactly once/)
})

describe('the deploy check', () => {
  const dist = 'dist'
  const files = Object.fromEntries([...builtPages().map((p) => p.file), 'index.html', FILE].map((file) => [path.join(dist, file), fs.readFileSync(path.join(WEB, file), 'utf8')]))
  afterEach(() => jest.restoreAllMocks())
  const check = (standard) => {
    const all = { ...files, [path.join(dist, FILE)]: standard }
    jest.spyOn(fs, 'existsSync').mockImplementation((file) => Object.hasOwn(all, file))
    jest.spyOn(fs, 'readFileSync').mockImplementation((file) => all[file])
    return problems(dist)
  }

  test('passes the page as built', () => assert.deepStrictEqual(check(page), []))

  test('stops when the page lost the place for its assessment or its questions', () => {
    assert.match(check(page.replace('id="assessment-config"', 'id="other"')).join(), /standard-assessment\.html: .*no single place/)
    assert.match(check(page.replace('/*live-questions-data*/', '')).join(), /standard-assessment\.html: the page has no place for live questions/)
  })
})

// In a real browser, with the API answered here. playwright-core and a browser aren't part of this app's packages, so
// these tests are skipped where they aren't installed. PLAYWRIGHT_CORE and CHROME_PATH say where they are.
const under = (dir, ...parts) => (fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name, ...parts)) : [])
const found = (list) => list.find((file) => file && fs.existsSync(file))
const home = os.homedir()
const playwright = found([process.env.PLAYWRIGHT_CORE, path.join(__dirname, '..', 'node_modules', 'playwright-core'), ...under(path.join(home, '.npm', '_npx'), 'node_modules', 'playwright-core')])
const executablePath = found([
  process.env.CHROME_PATH,
  ...[path.join(home, 'Library', 'Caches', 'ms-playwright'), path.join(home, '.cache', 'ms-playwright')].flatMap((dir) => [
    ...under(dir, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
    ...under(dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
  ]),
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
])
const inBrowser = playwright && executablePath ? describe : describe.skip

inBrowser('in a browser (skipped without playwright-core and Chrome)', () => {
  jest.setTimeout(30000)
  const option = (label) => ({ key: label.toLowerCase(), label })
  const question = (key, required, ...labels) => ({ question: key, text: `Which ${key}?`, help: '', display: 'cards-single', required, options: labels.map(option) })
  const sections = [
    { section: 'one', title: 'One', questions: [question('goal', true, 'Grow', 'Save'), question('mood', false, 'Good', 'Bad')] },
    { section: 'two', title: 'Two', questions: [question('team', false, 'Sales', 'Support')] }
  ]
  const pageWith = (more, asked = sections) => {
    const config = scriptJson({ assessment: 'commerce', audience: 'facilitator-led', name: 'Commerce', title: 'Commerce', intro: '', attendees: true, apiBase: '', ...more })
    return insertLive(page.replace('id="assessment-config">{}<', () => `id="assessment-config">${config}<`), { v: 1, assessment: 'commerce', version: 'v', date: '', sections: asked, retired: [] })
  }
  const PAGES = { open: pageWith({}), closed: pageWith({ closed: true }), empty: pageWith({ closed: true }, []) }
  const NOT_FOUND = { status: 404, body: { ok: false, error: 'not found' } }
  let server, browser, context, tab, db

  // What guided-discovery does with a save: a section is replaced whole, and only by a newer revision.
  function save ({ section, rev, data, attendees }) {
    const answers = section ? data.answers : {}
    const wrong = Object.keys(answers).filter((key) => db.refuse.includes(key))
    if (wrong.length) return { status: 400, body: { ok: false, errors: Object.fromEntries(wrong.map((key) => [`answers.${key}`, 'not an allowed value'])) } }
    if (section) {
      const stored = db.saved[section]
      if (stored && rev <= stored.rev) return { status: 409, body: { ok: false, error: 'stale revision', rev: stored.rev } }
      db.saved[section] = { rev, answers }
    }
    if (attendees) db.attendees = attendees
    return { body: { ok: true, rev } }
  }
  async function api ({ path: called, query, body = {} }) {
    if (query.op === 'questions') return db.open
    if (called.endsWith('/assessments')) return { body: { ok: true, submissionId: `person-${++db.people}`, userId: 'user' } }
    if (body.op === 'start') return { body: { ok: true, responseId: '11111111-1111-4111-8111-111111111111', linked: true } }
    if (body.op === 'wrapup-send') db.guides++
    if (body.op === 'save') {
      db.saves++
      await db.hold(body)
      if (db.failure) return db.failure
      return save(body)
    }
    return { body: { ok: true, sections, status: 'running', analysisId: 'abcdef12-0000' } }
  }

  beforeAll(async () => {
    server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGES[db.page]))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    browser = await localBrowser(require(playwright).chromium, { api, launch: { executablePath } })
  })
  afterAll(async () => {
    if (browser) await browser.close()
    server.close()
  })
  beforeEach(async () => {
    db = { page: 'open', people: 0, saves: 0, guides: 0, saved: {}, attendees: null, refuse: [], failure: null, hold: () => {}, open: { body: { ok: true, sections, closed: false } } }
    context = await browser.newContext()
    tab = await context.newPage()
    tab.setDefaultTimeout(5000)
    await visit('open')
    const details = { firstName: 'Ann', lastName: 'Test', email: 'ann@example.com', phone: '555 123 4567', jobTitle: 'Lead', department: 'IT', organization: 'Acme', state: 'Utah', postalCode: '84043' }
    for (const [name, value] of Object.entries(details)) await tab.fill(`#f-${name}`, value)
    await tab.selectOption('#f-country', 'United States')
    await tab.selectOption('#f-primaryProduct', { index: 1 })
    await tab.selectOption('#f-industry', { index: 1 })
    await tab.click('#submit')
    await heading('One')
  })
  afterEach(() => context.close())

  const visit = (page) => {
    db.page = page
    return tab.goto(`http://localhost:${server.address().port}/`)
  }
  const heading = (name) => tab.getByRole('heading', { name, exact: true }).waitFor()
  const press = (name) => tab.getByRole('button', { name, exact: true }).click()
  const pick = (label) => tab.getByLabel(label, { exact: true }).click()
  const type = (row, label, value) => tab.locator('.ja-row').nth(row).getByLabel(label).fill(value)
  // key by key: fill() would also report the change that otherwise comes with leaving the field
  const typeSlowly = (row, label, value) => tab.locator('.ja-row').nth(row).getByLabel(label).pressSequentially(value)
  const focused = () => tab.evaluate(() => document.activeElement.name)
  const until = async (ready) => {
    for (let i = 0; i < 80 && !(await ready()); i++) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.ok(await ready(), `waited for ${ready}`)
  }
  const hide = () => tab.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })

  test('no way out of the screen drops an attendee who isn\'t filled in correctly', async () => {
    await pick('Grow')
    await press('+ Add attendees')
    await type(0, 'First name', 'Sam')
    await type(0, 'Last name', 'Ray')
    await press('+ Add another attendee')
    await type(0, 'Email', 'sam@bad')
    await type(1, 'First name', 'Kim')
    await press('Continue')
    await tab.getByText('This email address does not look right.').waitFor()
    await heading('One')
    assert.strictEqual(await focused(), 'email')
    await type(0, 'Email', 'sam@example.com')
    await press('Continue')
    assert.strictEqual(await focused(), 'lastName')
    await type(1, 'Last name', 'Lee')
    await press('Continue')
    await heading('Two')
    assert.deepStrictEqual(db.attendees.map((p) => [p.firstName, p.lastName, p.email]), [['Sam', 'Ray', 'sam@example.com'], ['Kim', 'Lee', '']])
    await press('Continue')
    await heading('Review your answers')
    await press('Edit attendees')
    await type(1, 'Last name', '')
    for (const name of ['Back', 'Edit One', 'Finish and get my guide']) {
      await press(name)
      await heading('Review your answers')
      assert.strictEqual(await focused(), 'lastName', name)
      await tab.locator('#view h1').focus()
    }
    assert.strictEqual(db.guides, 0)
  })

  test('a response that no longer exists is explained, and starting over keeps the details and answers', async () => {
    const gone = () => tab.getByRole('heading', { name: 'Your saved assessment is no longer on our server' }).waitFor()
    db.failure = NOT_FOUND
    await pick('Grow')
    await press('Continue')
    await gone()
    await tab.reload()
    await gone()
    db.failure = null
    await press('Start over with my answers')
    assert.strictEqual(await tab.inputValue('#f-lastName'), 'Test')
    await tab.click('#submit')
    await until(() => db.saved.one)
    assert.deepStrictEqual(db.saved.one.answers, { goal: ['grow'] })
    assert.strictEqual(db.people, 2)
  })

  test('an action that isn\'t deployed is not taken for a removed response', async () => {
    db.failure = { status: 404, body: { error: 'The requested resource does not exist.' } }
    await pick('Grow')
    await press('Continue')
    await heading('Your answers could not be saved yet.')
    assert.match(await tab.innerText('dialog'), /There is a problem on our side/)
    db.failure = null
    await press('Try again')
    await heading('Two')
  })

  test('closing the page sends the latest answers and attendees, also during a save that arrives later', async () => {
    let release
    const held = new Promise((resolve) => { release = resolve })
    db.hold = () => (db.saves === 1 ? held : undefined)
    await pick('Grow')
    await until(() => db.saves === 1)
    await pick('Save')
    await press('+ Add attendees')
    await type(0, 'First name', 'Sam')
    await typeSlowly(0, 'Last name', 'Ray')
    await hide()
    await until(() => db.saved.one)
    assert.deepStrictEqual(db.saved.one.answers, { goal: ['save'] })
    assert.strictEqual(db.attendees[0].lastName, 'Ray')
    release()
    await until(async () => await tab.innerText('#save-state') === 'Saved')
    assert.deepStrictEqual(db.saved.one.answers, { goal: ['save'] })
  })

  test('a name typed just before a reload is still there', async () => {
    tab.on('dialog', (dialog) => dialog.accept())
    await press('+ Add attendees')
    await type(0, 'First name', 'Sam')
    await typeSlowly(0, 'Last name', 'Ray')
    await tab.reload()
    await tab.getByText('Sam R.').waitFor()
  })

  test('a refused answer is never shown as saved: a required one blocks, an optional one needs a decision', async () => {
    db.refuse = ['goal', 'mood']
    await pick('Grow')
    await until(async () => await tab.innerText('#save-state') === 'Some changes not saved')
    await press('Continue')
    await tab.getByText('A required answer could not be saved: \u201cWhich goal?\u201d').waitFor()
    await heading('One')
    db.refuse = ['mood']
    await pick('Good')
    await press('Continue')
    await heading('Not everything could be saved')
    assert.match(await tab.innerText('dialog'), /\u201cWhich mood\?\u201d/)
    await press('Continue without it')
    await heading('Two')
    assert.deepStrictEqual(db.saved.one.answers, { goal: ['grow'] })
    await press('Continue')
    await tab.getByText('Not saved', { exact: true }).waitFor()
    db.refuse = ['goal', 'mood']
    await press('Edit One')
    await pick('Save')
    await until(async () => await tab.locator('.q.bad').count() === 2)
    await tab.goBack()
    await heading('Review your answers')
    await press('Finish and get my guide')
    await tab.getByText('A required answer could not be saved').waitFor()
    assert.strictEqual(db.guides, 0)
  })
  describe('a copy that is older than the last time the assessment was closed or opened', () => {
    const CLOSED = "This assessment isn't taking new responses right now."
    const form = () => tab.locator('#f-firstName')
    const newPerson = async (page) => {
      await tab.evaluate(() => { window.localStorage.clear(); window.sessionStorage.clear() })
      await visit(page)
    }
    const answered = (page) => Promise.all([tab.waitForResponse((r) => r.url().includes('op=questions')), newPerson(page)])

    test('says so before anyone fills in the form', async () => {
      db.open = { body: { ok: true, sections, closed: true } }
      await newPerson('open')
      await heading(CLOSED)
      assert.strictEqual(await form().count(), 0)
    })

    test('opens again by itself', async () => {
      await newPerson('closed')
      await form().waitFor()
    })

    test('stays as it is when the answer is missing or unclear', async () => {
      for (const open of [{ status: 502, body: {} }, { body: { ok: true, sections } }]) {
        db.open = open
        await answered('open')
        await new Promise((resolve) => setTimeout(resolve, 200))
        assert.strictEqual(await form().count(), 1)
        await answered('closed')
        await new Promise((resolve) => setTimeout(resolve, 200))
        await heading(CLOSED)
      }
    })

    test('lets someone who had started go on, also when there are no questions any more', async () => {
      await pick('Grow')
      await until(() => db.saved.one)
      db.open = { body: { ok: true, sections: [], closed: true } }
      await visit('closed') // the same tab goes on by itself
      await heading('One')
      await tab.close()
      tab = await context.newPage()
      await visit('open')
      await tab.getByText('This assessment is not taking new responses, so').waitFor()
      await press('Resume')
      await tab.getByRole('button', { name: 'Continue', exact: true }).waitFor()
      await visit('empty')
      await heading('Review your answers')
      await press('Finish and get my guide')
      await until(() => db.guides === 1)
    }, 30000)
  })
})
