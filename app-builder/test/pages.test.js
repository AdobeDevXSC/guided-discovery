// The hosted pages are built from the masters: self-guided.html and facilitator.html from the guided discovery
// master, aem-facilitator.html from the AEM Sites master (scripts/build-pages.js).
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const { build, aemFacilitator, landing: buildLanding, baseLine, MASTER, AEM_MASTER, SNIPPET, LANDING, BASE_LINE, SYNC_END, WRAP_START, WRAP_END, ENV_START, ENV_END } = require('../scripts/build-pages')
const { CONFIG, environments, shellOrgFor, hostOf } = require('../environments')

const master = fs.readFileSync(MASTER, 'utf8')
const snippet = fs.readFileSync(SNIPPET, 'utf8')
const built = Object.fromEntries(build(master, snippet).map((p) => [p.file, p.html]))
const SELF = built['self-guided.html']
const FAC = built['facilitator.html']
const aemMaster = fs.readFileSync(AEM_MASTER, 'utf8')
const AEM = aemFacilitator(aemMaster, snippet).html
built['aem-facilitator.html'] = AEM

test('web-src has exactly the pages the master builds, and they are up to date', () => {
  assert.deepStrictEqual(Object.keys(built).sort(), ['aem-facilitator.html', 'facilitator.html', 'self-guided.html'])
  for (const [file, html] of Object.entries(built)) {
    const onDisk = fs.readFileSync(path.join(__dirname, '..', 'web-src', file), 'utf8')
    assert.ok(onDisk === html, `web-src/${file} is out of date: run node scripts/build-pages.js`)
  }
  const pages = fs.readdirSync(path.join(__dirname, '..', 'web-src')).filter((f) => /\.html$/.test(f))
  assert.ok(!pages.some((f) => /^facilitator-/.test(f)), 'only self-guided.html and facilitator.html are assessment pages')
})

test('every page follows the environment serving it and carries the wrap-up code once', () => {
  for (const html of [SELF, FAC, AEM]) {
    assert.strictEqual(html.split(BASE_LINE).length - 1, 1)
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
  for (const host of envs.map((e) => e.namespace)) {
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/self-guided.html`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/facilitator.html?view=practitioner`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/facilitator.html?view=executive`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/api/v1/web/marketingprototype/assessment-download?form=self-guided`))
    assert.ok(landing.includes(`https://${host}.adobeio-static.net/api/v1/web/marketingprototype/assessment-download?form=facilitator`))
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
  assert.strictEqual((landing.match(/One form; choose a view/g) || []).length, n)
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
  for (const html of [SELF, FAC, AEM]) {
    for (const m of html.matchAll(/<script(?![^>]*\bsrc\b)[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(m[1])
  }
})

// the master as it was handed over originally: no wrap-up block and the Stage-only API base
const ORIGINAL_BASE = `const BASE='${hostOf(CONFIG.orgs[CONFIG.primary].targets.stage)}/api/v1/web/marketingprototype';`
const original = (() => {
  const a = master.indexOf(WRAP_START)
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
