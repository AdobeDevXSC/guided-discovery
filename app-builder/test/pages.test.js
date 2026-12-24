// The hosted pages are built from the masters: self-guided.html and facilitator.html from the guided discovery
// master, aem-facilitator.html from the AEM Sites master, facilitator-attendees.html from its own master (only for
// orgs with the facilitator-attendees feature) (scripts/build-pages.js).
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { build, aemFacilitator, facilitatorAttendees, sharedSelfGuided, landing: buildLanding, baseLine, MASTER, AEM_MASTER, ATTENDEES_MASTER, SNIPPET, LANDING, BASE_LINE, SYNC_END, WRAP_START, WRAP_END, LIVE_START, ENV_START, ENV_END, GUARD_START, GUARD_STOP } = require('../scripts/build-pages')
const { CONFIG, environments, shellOrgFor, hostOf, hasFeature } = require('../environments')

const master = fs.readFileSync(MASTER, 'utf8')
const snippet = fs.readFileSync(SNIPPET, 'utf8')
const built = Object.fromEntries(build(master, snippet).map((p) => [p.file, p.html]))
const SELF = built['self-guided.html']
const FAC = built['facilitator.html']
const aemMaster = fs.readFileSync(AEM_MASTER, 'utf8')
const AEM = aemFacilitator(aemMaster, snippet).html
built['aem-facilitator.html'] = AEM
const attendeesMaster = fs.readFileSync(ATTENDEES_MASTER, 'utf8')
const ATT = facilitatorAttendees(attendeesMaster, snippet).html
built['facilitator-attendees.html'] = ATT
const SHARED = sharedSelfGuided(ATT).html
built['self-guided-shared.html'] = SHARED
const ATT_ORG = Object.keys(CONFIG.orgs).find((org) => hasFeature(org, 'facilitator-attendees'))
const ATT_LINE = baseLine(CONFIG, ATT_ORG)

test('web-src has exactly the pages the master builds, and they are up to date', () => {
  assert.deepStrictEqual(Object.keys(built).sort(), ['aem-facilitator.html', 'facilitator-attendees.html', 'facilitator.html', 'self-guided-shared.html', 'self-guided.html'])
  for (const [file, html] of Object.entries(built)) {
    const onDisk = fs.readFileSync(path.join(__dirname, '..', 'web-src', file), 'utf8')
    assert.ok(onDisk === html, `web-src/${file} is out of date: run node scripts/build-pages.js`)
  }
  const pages = fs.readdirSync(path.join(__dirname, '..', 'web-src')).filter((f) => /\.html$/.test(f))
  assert.strictEqual(pages.filter((f) => /^facilitator-/.test(f)).join(), 'facilitator-attendees.html', 'facilitator-attendees.html is the only other facilitator page')
})

test('every page follows the environment serving it and carries the wrap-up code once', () => {
  for (const html of [SELF, FAC, AEM, ATT, SHARED]) {
    assert.strictEqual(html.split([ATT, SHARED].includes(html) ? ATT_LINE : BASE_LINE).length - 1, 1)
    assert.ok(!html.includes("const BASE='https://"))
    assert.strictEqual(html.split('window.WRAPUP_GUIDE = ').length - 1, 2) // initial value + the finished guide
    assert.ok(html.indexOf('window.generateModernizationGuide = ') < html.lastIndexOf(SYNC_END.trim().split('\n')[0]))
  }
})

test('self-guided saves as self-guided', () => {
  assert.ok(SELF.includes('const VIEW_PROFILE = "selfguided";'))
  assert.ok(SELF.includes("assessment:'self-guided'"))
})

test('the facilitator page takes its view from the link and saves as facilitator-led', () => {
  assert.ok(FAC.includes("const VIEW_PROFILE = new URLSearchParams(location.search).get('view') === 'executive' ? 'executive' : 'practitioner';"))
  assert.ok(FAC.includes('let GATE_PASSED = false;'))
  assert.ok(FAC.includes("const ASSESSMENT='facilitator-led';"))
  assert.ok(FAC.includes('view:VIEW_PROFILE'))
  assert.ok(!/assessment:'self-guided'|assessment=self-guided/.test(FAC))
})

test('the public landing page links to each environment and routes admin links through its IMS org', () => {
  const webSrc = path.join(__dirname, '..', 'web-src')
  const landing = fs.readFileSync(path.join(webSrc, 'index.html'), 'utf8')
  const admin = fs.readFileSync(path.join(webSrc, 'admin.html'), 'utf8')
  assert.ok(landing.includes('href="./admin.html"'))
  const envs = environments()
  for (const { namespace: host, org } of envs) {
    // the facilitator-led entry: the page with attendees where the org has the feature, else today's page
    const [fac, notFac] = hasFeature(org, 'facilitator-attendees') ? ['facilitator-attendees', 'facilitator'] : ['facilitator', 'facilitator-attendees']
    const [self, notSelf] = hasFeature(org, 'shared-questions') ? ['self-guided-shared', 'self-guided'] : ['self-guided', 'self-guided-shared']
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/${self}.html`))
    assert.ok(!landing.includes(`https://${host}.adobeio-static.net/${notSelf}.html`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/${fac}.html?view=practitioner`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/${fac}.html?view=executive`))
    assert.ok(!landing.includes(`https://${host}.adobeio-static.net/${notFac}.html`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/api/v1/web/marketingprototype/assessment-download?form=self-guided`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/api/v1/web/marketingprototype/assessment-download?form=${fac}"`))
    assert.ok(!landing.includes(`https://${host}.adobeio-static.net/api/v1/web/marketingprototype/assessment-download?form=${notFac}"`))
    assert.ok(landing.includes(`https%3A%2F%2F${host}.adobeio-static.net%2Fadmin.html`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/aem-facilitator.html?view=practitioner`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/aem-facilitator.html?view=executive`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/api/v1/web/marketingprototype/assessment-download?form=aem-facilitator`))
  }
  // one panel per environment, each org's admin links signing in through its own org
  const n = envs.length
  for (const org of Object.values(CONFIG.orgs)) {
    assert.strictEqual((landing.match(new RegExp(`orgId=${org.shellOrg}#/@${org.shellOrg}/custom-apps/`, 'g')) || []).length, Object.keys(org.targets).length)
  }
  assert.strictEqual((landing.match(/Facilitator-led assessment/g) || []).length, n)
  const withAttendees = envs.filter((e) => hasFeature(e.org, 'facilitator-attendees')).length
  assert.ok(withAttendees > 0 && withAttendees < n)
  assert.strictEqual((landing.match(/One form; choose a view/g) || []).length, n - withAttendees)
  assert.strictEqual((landing.match(/One form with attendees; choose a view/g) || []).length, withAttendees)
  assert.strictEqual((landing.match(/class="view-option"/g) || []).length, 4 * n)
  assert.strictEqual((landing.match(/class="download-link"/g) || []).length, 3 * n)
  assert.strictEqual((landing.match(/Download HTML for hosting/g) || []).length, 3 * n)
  assert.strictEqual((landing.match(/class="product-heading"/g) || []).length, 2 * n)
  assert.strictEqual((landing.match(/<span class="resource-title">AEM Sites facilitator-led assessment<\/span>/g) || []).length, n)
  assert.ok(!landing.includes('standby'))
  assert.strictEqual(buildLanding(landing), landing, 'web-src/index.html is out of date: run node scripts/build-pages.js')
  assert.ok(landing.includes('Additional products will appear here as they become available.'))
  assert.ok(!landing.includes('Facilitator — Practitioner'))
  assert.ok(!landing.includes('Facilitator — Executive'))
  const externalLinks = [...landing.matchAll(/<a\b[^>]*href="https?:\/\/[^"]*"[^>]*>/g)].map(([tag]) => tag)
  assert.ok(externalLinks.length > 0)
  for (const tag of externalLinks) {
    assert.match(tag, /\btarget="_blank"/)
    assert.match(tag, /\brel="noopener noreferrer"/)
  }
  assert.ok(admin.includes('src="./src/index.js"'))
})

test('every inline script parses', () => {
  for (const html of [SELF, FAC, AEM, ATT, SHARED]) {
    for (const m of html.matchAll(/<script(?![^>]*\bsrc\b)[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(m[1])
  }
})

// the master as it was handed over originally: no wrap-up or live questions block and the Stage-only API base
const ORIGINAL_BASE = `const BASE='${hostOf(CONFIG.orgs[CONFIG.primary].targets.stage)}/api/v1/web/marketingprototype';`
const original = (() => {
  const a = master.indexOf(LIVE_START) // the live questions block comes right before the wrap-up block
  const stripped = master.slice(0, a).replace(/\n$/, '') + master.slice(master.indexOf(WRAP_END) + WRAP_END.length)
  return stripped.replace(BASE_LINE, ORIGINAL_BASE)
})()

test('the updated master (wrap-up and API base built in) is its own self-guided page', () => {
  assert.ok(master.includes(WRAP_START) && master.includes(BASE_LINE))
  assert.ok(master.includes('const VIEW_PROFILE = "selfguided";'))
  assert.ok(SELF === master)
})

test('the original master and the updated master build the same pages', () => {
  assert.ok(!original.includes(WRAP_START) && original.includes(ORIGINAL_BASE))
  const fromOriginal = Object.fromEntries(build(original, snippet).map((p) => [p.file, p.html]))
  assert.ok(fromOriginal['self-guided.html'] === SELF)
  assert.ok(fromOriginal['facilitator.html'] === FAC)
})

test('a master that changed shape fails instead of building a wrong page', () => {
  assert.throws(() => build(original.replace('const VIEW_PROFILE = "selfguided";', ''), snippet), /expected exactly one match/)
  assert.throws(() => build(original.replace(SYNC_END, '\n</script>\n</body>'), snippet), /expected exactly one match/)
  assert.throws(() => build(master + `\n${WRAP_START}`, snippet), /single pair/)
})

test('the AEM page saves as aem-sites, with its view from the link, and is its own master with the current wrap-up', () => {
  assert.ok(AEM === aemMaster, 'pages-master/aem-facilitator.html is out of date: run node scripts/build-pages.js')
  assert.ok(AEM.includes("const ASSESSMENT='aem-sites';"))
  assert.ok(AEM.includes("const SOURCE='app-builder:/aem-facilitator.html';"))
  assert.ok(AEM.includes("const VIEW_PROFILE = new URLSearchParams(location.search).get('view') === 'executive' ? 'executive' : 'practitioner';"))
  assert.ok(AEM.includes('view:VIEW_PROFILE'))
  assert.ok(!/facilitator-led'|assessment:'self-guided'|TODO \(backend\)/.test(AEM))
  assert.ok(AEM.includes('const POLL_MS = 8000;') && !AEM.includes('const POLL_MS = 4000;'))
  assert.ok(AEM.includes("'-Experience-Manager-Modernization-Guide'") && !AEM.includes('Analytics-Modernization-Guide'))
  assert.ok(!AEM.includes('renderOnePager'))
})

test('the AEM page has no API host other than the documented constant', () => {
  const hosts = [...AEM.matchAll(/https:\/\/[^'"\s)]*adobeio-static\.net/g)].map((m) => m.index)
  const line = AEM.indexOf(BASE_LINE.split('\n')[0])
  assert.strictEqual(hosts.length, 2) // Stage default + the production hint in its comment
  for (const at of hosts) assert.ok(at > line && at < line + BASE_LINE.split('\n')[0].length)
})

test('the AEM page translates its ids to the server keys', () => {
  assert.ok(AEM.includes("const API_SECTIONS=['estate','business-drivers','current-platform','cloud-readiness','content-authoring','performance-delivery','edge-delivery','integrations-compliance','team-operations','migration-approach'];"))
  const src = AEM.slice(AEM.indexOf('const API_SECTIONS='), AEM.indexOf('function status('))
  const ctx = {}
  vm.runInNewContext(src.replace(/const (\w+)=/g, 'this.$1='), ctx)
  assert.strictEqual(ctx.apiSection('s0'), 'estate')
  assert.strictEqual(ctx.apiSection('s9'), 'migration-approach')
  assert.strictEqual(ctx.apiQuestion({ id: '0.1' }), 'q0-1')
  assert.strictEqual(ctx.apiQuestion({ id: '9.9' }), 'q9-9')
  assert.strictEqual(ctx.apiQuestion({ id: '2.13' }), 'q2-13')
  assert.deepStrictEqual(['Approved but stuck', 'Cost under pressure', 'Not sold yet', 'Underused'].map((version) => ctx.apiQuestion({ id: 'Version only', version })),
    ['q1-v1', 'q1-v2', 'q1-v3', 'q1-v4'])
  assert.ok(AEM.includes("choices(API_SECTIONS[1],'q1-version',[SESSION.version]);"))
  assert.ok(AEM.includes("put(section,key+'-name',"))
  assert.ok(AEM.includes("put(section,'flags-'+n,flagged);"))
  assert.ok(!AEM.includes("'version-focus'") && !AEM.includes("'section-'+"))
})

test('the AEM master must keep its App Builder settings', () => {
  assert.throws(() => aemFacilitator(aemMaster.replace("const ASSESSMENT='aem-sites';", "const ASSESSMENT='facilitator-led';"), snippet), /must contain exactly once/)
  assert.throws(() => aemFacilitator(aemMaster.replace(BASE_LINE, ''), snippet), /must contain exactly once/)
})

test('the attendees page saves as facilitator-led with its attendees, is its own master, and uses the feature org\'s API', () => {
  assert.ok(ATT === attendeesMaster, 'pages-master/facilitator-attendees.html is out of date: run node scripts/build-pages.js')
  assert.strictEqual(ATT_ORG, 'marketing')
  assert.ok(ATT_LINE.includes(`'${hostOf(CONFIG.orgs.marketing.targets[CONFIG.apiHostOutsideAppBuilder])}'`))
  assert.ok(!ATT.includes(CONFIG.orgs.old.targets.stage) && !ATT.includes(CONFIG.orgs.old.targets.production))
  assert.ok(ATT.includes("const ASSESSMENT='facilitator-led';"))
  assert.ok(ATT.includes("const SOURCE='app-builder:/facilitator-attendees.html';"))
  assert.ok(ATT.includes("{op:'save',responseId:state.responseId,attendees:list}"))
  assert.ok(ATT.includes('window.__gdSetAttendees=setList;'))
  assert.strictEqual(ATT.split(`${ATT_LINE}\n${GUARD_STOP}`).length - 1, 1)
  assert.strictEqual(ATT.split(GUARD_START).length - 1, 1)
  assert.strictEqual(facilitatorAttendees(ATT, snippet).html, ATT, 'rebuilding the built page changes nothing')
  assert.throws(() => facilitatorAttendees(attendeesMaster.replace("const SOURCE='app-builder:/facilitator-attendees.html';", ''), snippet), /must contain exactly once/)
})

// runs the attendees page's availability guard for a page served from `hostname`
function guardRuns (html, hostname) {
  const code = html.match(/<script>\n(\(function\(\)\{\n {2}var h=location\.hostname[\s\S]*?)<\/script>/)[1]
  const doc = { readyState: 'complete', body: { innerHTML: '' }, addEventListener () {} }
  const win = {}
  vm.runInNewContext(code, { location: { hostname }, window: win, document: doc })
  return { unavailable: Boolean(win.__gdUnavailable), body: doc.body.innerHTML }
}

test('the attendees page runs only on its feature org\'s hosts and anywhere outside App Builder', () => {
  for (const e of environments()) {
    const r = guardRuns(ATT, new URL(e.host).hostname)
    assert.strictEqual(r.unavailable, !hasFeature(e.org, 'facilitator-attendees'), e.host)
    if (r.unavailable) assert.ok(r.body.includes('This assessment isn&rsquo;t available in this environment.'))
  }
  assert.strictEqual(guardRuns(ATT, 'landing.adobe.com').unavailable, false)
  assert.strictEqual(guardRuns(ATT, 'localhost').unavailable, false)
  assert.strictEqual(guardRuns(ATT, 'other-ns.adobeio-static.net').unavailable, true)
  // the App Builder code stops before any API call on such a host
  const stop = ATT.indexOf(GUARD_STOP)
  assert.ok(stop > ATT.indexOf(ATT_LINE) && stop < ATT.indexOf('async function api('))
})

test('the feature flag decides the attendees page\'s org and the landing links', () => {
  const swapped = {
    ...CONFIG,
    orgs: {
      old: { ...CONFIG.orgs.old, features: ['facilitator-attendees'] },
      marketing: { ...CONFIG.orgs.marketing, features: [] }
    }
  }
  const html = facilitatorAttendees(attendeesMaster, snippet, swapped).html
  assert.ok(html.includes(baseLine(swapped, 'old')))
  assert.strictEqual(guardRuns(html, new URL(hostOf(CONFIG.orgs.old.targets.stage)).hostname).unavailable, false)
  assert.strictEqual(guardRuns(html, new URL(hostOf(CONFIG.orgs.marketing.targets.stage)).hostname).unavailable, true)
  const landing = buildLanding(fs.readFileSync(LANDING, 'utf8'), swapped)
  assert.ok(landing.includes(`${hostOf(CONFIG.orgs.old.targets.stage)}/facilitator-attendees.html?view=executive`))
  assert.ok(landing.includes(`${hostOf(CONFIG.orgs.marketing.targets.stage)}/facilitator.html?view=executive`))
  assert.ok(!landing.includes(`${hostOf(CONFIG.orgs.marketing.targets.stage)}/facilitator-attendees.html`))
})

describe('the self-guided page that shares its questions with the facilitator page', () => {
  const sharing = (org) => ({
    ...CONFIG,
    orgs: Object.fromEntries(Object.entries(CONFIG.orgs).map(([id, o]) => [id, { ...o, features: [...(o.features || []).filter((f) => f !== 'shared-questions'), ...(id === org ? ['shared-questions'] : [])] }]))
  })
  const hostsOf = (org) => Object.values(CONFIG.orgs[org].targets).map((t) => new URL(hostOf(t)).hostname)

  const unmarked = (html) => html.replace(/^[ \t]*(?:<!--|\/\*) >>> facilitator only[\s\S]*?<<< facilitator only.*\n/gm, '')

  test('asks the same questions: only settings, wording for one person and the attendee list differ', () => {
    // every line of the page is a line of the facilitator page, except the ones listed here
    const lines = new Set(ATT.split('\n').map((l) => l.trim()))
    const own = SHARED.slice(0, SHARED.indexOf(GUARD_START)) + SHARED.slice(SHARED.indexOf(GUARD_STOP))
    const added = own.split('\n').map((l) => l.trim()).filter((l) => !lines.has(l))
    const about = [/<title>/, /This assessment walks through/, /Your progress/, /scoped or completed/, /provided in this assessment/, /SELF-GUIDED PAGE/,
      /attendees; edit pages-master/, /questions and saves as/, /const VIEW_PROFILE = "selfguided";/, /const EXPERT_MODE = false;/, /find out who is and add them here/, /based on the answers given/,
      /Find out what it showed/, /assessment:'self-guided'/, /self-guided assessment$/, /const ASSESSMENT='self-guided';/, /^const SOURCE=/, /^const state=/, /op:'start'/, /progressSent: /]
    assert.deepStrictEqual(added.filter((l) => !about.some((a) => a.test(l))), [])
    // and what is missing is one of those lines, or marked in the master as not for this page
    const kept = new Set(SHARED.split('\n').map((l) => l.trim()))
    const missing = unmarked(ATT).split('\n').map((l) => l.trim()).filter((l) => !kept.has(l))
    assert.ok(missing.length <= 30, missing.join('\n'))
  })

  test('has no attendee list, sends none and starts without a view', () => {
    assert.ok(!/ATTENDEES\b|\bja-|attendees:|saveAttendees|attendeesSent/.test(SHARED))
    assert.ok(!SHARED.includes('view:VIEW_PROFILE'))
    assert.ok(!SHARED.includes("ASSESSMENT='facilitator-led'"))
  })

  test('the build stops when a part to change is gone, there twice, or attendee code is left', () => {
    assert.throws(() => sharedSelfGuided(ATT.replace("const ASSESSMENT='facilitator-led';", '')), /expected exactly one match/)
    assert.throws(() => sharedSelfGuided(ATT.replace("const ASSESSMENT='facilitator-led';", (m) => m + m)), /expected exactly one match/)
    assert.throws(() => sharedSelfGuided(ATT.replace('async function api(', 'saveAttendees();\nasync function api(')), /left over from the facilitator page/)
  })

  test('only what is between the markers is left out: what an owner adds around it stays', () => {
    const last = ATT.lastIndexOf('<<< facilitator only', ATT.indexOf('</style>'))
    assert.ok(last > 0)
    const css = '.owner-added{color:red}'
    const note = '<p>A note from the owner.</p>'
    const list = ATT.match(/<[^>]*id="ov-progress-list"/)[0]
    const page = sharedSelfGuided(ATT.replace('</style>', () => css + '\n</style>').replace(list, () => note + '\n' + list)).html
    assert.ok(page.includes(css) && page.includes(note))
  })

  test('the build stops when a marker has no partner', () => {
    const start = ATT.match(/^.*>>> facilitator only.*\n/m)[0]
    const end = ATT.match(/^.*<<< facilitator only.*\n/m)[0]
    assert.throws(() => sharedSelfGuided(ATT.replace(start, '')), /an end without a start/)
    assert.throws(() => sharedSelfGuided(ATT.replace(end, '')), /has no end/)
    assert.throws(() => sharedSelfGuided(ATT + '\n' + start), /has no end/)
  })

  test('the build stops when a visible text still speaks of a facilitated session', () => {
    const inPage = (text) => ATT.replace('id="ov-progress-heading"', (m) => `title="${text}" ${m}`)
    const inScript = (text) => ATT.replace('async function api(', (m) => `function added(){ showToast('${text}'); }\n${m}`)
    for (const text of ['The facilitator will ask', 'Decide this during this session', 'Discussed in this workshop', 'Everyone in the room']) {
      for (const add of [inPage, inScript]) assert.throws(() => sharedSelfGuided(add(text)), (e) => e.message.includes(text), text)
    }
    for (const text of ['Session Replay', 'Your session has expired']) for (const add of [inPage, inScript]) assert.doesNotThrow(() => sharedSelfGuided(add(text)))
    assert.doesNotThrow(() => sharedSelfGuided(ATT.replace('async function api(', (m) => `// the facilitator will ask\n${m}`)))
  })

  test('runs nowhere but on localhost until an org has the feature', () => {
    const html = sharedSelfGuided(ATT, sharing(null)).html
    for (const host of [...hostsOf('old'), ...hostsOf('marketing'), 'landing.adobe.com']) assert.strictEqual(guardRuns(html, host).unavailable, true, host)
    assert.strictEqual(guardRuns(html, 'localhost').unavailable, false)
    assert.ok(html.indexOf(GUARD_STOP) < html.indexOf('async function api('))
  })

  test('then runs for that org and outside App Builder, talks to that org, and the landing page links to it', () => {
    const config = sharing('marketing')
    const html = sharedSelfGuided(ATT, config).html
    for (const host of hostsOf('old')) assert.strictEqual(guardRuns(html, host).unavailable, true, host)
    for (const host of [...hostsOf('marketing'), 'landing.adobe.com', 'localhost']) assert.strictEqual(guardRuns(html, host).unavailable, false, host)
    assert.ok(html.includes(baseLine(config, 'marketing')))
    const page = buildLanding(fs.readFileSync(LANDING, 'utf8'), config)
    assert.ok(page.includes(`https://${hostsOf('marketing')[0]}/self-guided-shared.html"`))
    assert.ok(page.includes(`https://${hostsOf('old')[0]}/self-guided.html"`))
    assert.ok(!page.includes(`https://${hostsOf('old')[0]}/self-guided-shared.html"`))
  })
})

// the cutover switch: with `primary` set to marketing, a rebuild points the pages and the landing page at that org
const SWITCHED = { ...CONFIG, primary: 'marketing' }
const MARKETING = CONFIG.orgs.marketing.targets
const OLD = CONFIG.orgs.old.targets

test('switching primary to marketing points the pages API host at the marketing org', () => {
  const master = fs.readFileSync(MASTER, 'utf8')
  const pages = build(master, fs.readFileSync(SNIPPET, 'utf8'), SWITCHED).map((p) => p.html)
  const aem = aemFacilitator(fs.readFileSync(AEM_MASTER, 'utf8'), fs.readFileSync(SNIPPET, 'utf8'), SWITCHED)
  const line = baseLine(SWITCHED)
  assert.ok(line.includes(`'${hostOf(MARKETING.stage)}'`) && line.includes(hostOf(MARKETING.production)))
  for (const html of [...pages, aem.html]) {
    assert.ok(html.includes(line))
    assert.ok(!html.includes(OLD.stage) && !html.includes(OLD.production))
  }
  // the attendees page follows its feature, not `primary`: marketing either way
  assert.strictEqual(facilitatorAttendees(attendeesMaster, snippet, SWITCHED).html, ATT)
  // a master already rewritten for marketing builds the current pages again once primary is switched back
  assert.strictEqual(build(master.replace(BASE_LINE, line), fs.readFileSync(SNIPPET, 'utf8'))[0].html, SELF)
})

// runs the landing page's org script for a page served from `hostname`; returns the org groups left in the page
function orgsShown (html, hostname) {
  const groups = [...html.matchAll(/<div class="environments" data-org="([^"]+)" data-hosts="([^"]+)"( data-primary)?( hidden)?>/g)]
    .map(([, org, hosts, primary, hidden]) => ({
      org,
      hidden: Boolean(hidden),
      removed: false,
      getAttribute: () => hosts,
      hasAttribute: () => Boolean(primary),
      remove () { this.removed = true }
    }))
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  vm.runInNewContext(script, { document: { querySelectorAll: () => groups }, location: { hostname } })
  return groups.filter((g) => !g.removed && !g.hidden).map((g) => g.org)
}

test('each landing page shows only the org whose host serves it, and the primary org anywhere else', () => {
  const html = fs.readFileSync(LANDING, 'utf8')
  for (const [org, { targets }] of Object.entries(CONFIG.orgs)) {
    for (const ns of Object.values(targets)) assert.deepStrictEqual(orgsShown(html, `${ns}.adobeio-static.net`), [org])
  }
  assert.deepStrictEqual(orgsShown(html, 'localhost'), [CONFIG.primary])
  assert.deepStrictEqual(orgsShown(html, 'landing.adobe.com'), [CONFIG.primary])
  // without the script only the primary org is visible
  assert.strictEqual((html.match(/<div class="environments" data-org="[^"]+" data-hosts="[^"]+" hidden>/g) || []).length, Object.keys(CONFIG.orgs).length - 1)
})

test('switching primary to marketing makes it the org shown off its own hosts', () => {
  const html = buildLanding(fs.readFileSync(LANDING, 'utf8'), SWITCHED)
  assert.deepStrictEqual(orgsShown(html, 'localhost'), ['marketing'])
  assert.deepStrictEqual(orgsShown(html, `${OLD.production}.adobeio-static.net`), ['old'])
  assert.ok(html.includes(`<div class="environments" data-org="old" data-hosts="${OLD.stage}.adobeio-static.net ${OLD.production}.adobeio-static.net" hidden>`))
})

test('the landing page explains connecting GitHub Copilot only for orgs with the MCP, at both addresses', () => {
  const html = fs.readFileSync(LANDING, 'utf8')
  for (const [key, org] of Object.entries(CONFIG.orgs)) {
    const mcp = (target) => html.includes(`<code>${hostOf(org.targets[target])}/api/v1/web/marketingprototype/mcp</code>`)
    assert.strictEqual(mcp('production'), hasFeature(key, 'content-mcp'), key)
    assert.strictEqual(mcp('stage'), hasFeature(key, 'content-mcp'), key)
  }
})

test('the landing page needs exactly one pair of environments markers', () => {
  const html = fs.readFileSync(LANDING, 'utf8')
  const start = html.indexOf(ENV_START)
  const end = html.indexOf(ENV_END) + ENV_END.length
  assert.throws(() => buildLanding(html.slice(0, start) + html.slice(end)), /environments markers/)
  assert.throws(() => buildLanding(html + ENV_START + ENV_END), /environments markers/)
})

test('the admin viewer signs in through the org whose namespace serves it, else the primary org', () => {
  assert.strictEqual(shellOrgFor(`${MARKETING.stage}.adobeio-static.net`), 'acsgrowthmarketing')
  assert.strictEqual(shellOrgFor(`${OLD.production}.adobeio-static.net`), 'adobe-lamont-crook')
  assert.strictEqual(shellOrgFor('localhost'), CONFIG.orgs[CONFIG.primary].shellOrg)
  assert.strictEqual(shellOrgFor('localhost', SWITCHED), 'acsgrowthmarketing')
})

describe('facilitator-attendees role cards', () => {
  const { missingOptions } = require('../scripts/add-question-options')
  const spec = require('../scripts/owner-role-options.json')
  test('the roles file lists every business-type and industry role card the page shows', () => {
    const ids = [...new Set([...attendeesMaster.matchAll(/id:\s*["']((?:ind|bt)-[a-z-]+)["'],\s*name:\s*(["'])[^"']*\2,\s*initials:/g)].map((m) => m[1]))]
    expect(spec.options.map((o) => o.id).sort()).toEqual(ids.sort())
  })
  test('the page sends only roles the published question lists', () => {
    expect(attendeesMaster).toMatch(/ROLES\.filter\(r=>roleKeys\.has\(r\.id\)\)/)
  })
  test('missingOptions adds only options not saved yet', () => {
    expect(missingOptions([{ id: 'analyst' }], [{ id: 'analyst', label: 'A' }, { id: 'bt-x', label: 'X' }]).map((o) => o.id)).toEqual(['bt-x'])
    expect(() => missingOptions([], [{ id: 'y' }])).toThrow(/label/)
  })
})
