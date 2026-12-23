#!/usr/bin/env node
// Builds the two hosted assessment pages from the guided discovery master:
//   web-src/self-guided.html  the master as it is (VIEW_PROFILE "selfguided"), saves as "self-guided"
//   web-src/facilitator.html  the facilitator-led page: ?view=executive or ?view=practitioner (default
//                             practitioner) picks the version; saves as "facilitator-led" with that view
// Both also get the App Builder additions: an API base that follows the environment serving the page, and the
// wrap-up guide code (web-src/wrapup-guide.snippet.js). Never edit web-src/*.html by hand: change the master
// (pages-master/guided-discovery.html) or this script and run
//
//   node scripts/build-pages.js [master.html]        (default: pages-master/guided-discovery.html)
//
// Every edit must match exactly once, so a master that changed shape fails loudly instead of producing a page
// that saves to the wrong place.
//
// It also builds the AEM Sites facilitator page from its own master (pages-master/aem-facilitator.html):
//   web-src/aem-facilitator.html  the master as it is, with the current wrap-up guide code; saves as "aem-sites"
//                                 with the view from ?view=executive|practitioner
//                                 It also gets its own live questions code (web-src/live-questions-aem.snippet.js),
//                                 checked against scripts/aem-sites-questions.json in the same way. It keeps its own
//                                 wording until the bank's is edited.
// and the facilitator page with attendees from its master (pages-master/facilitator-attendees.html):
//   web-src/facilitator-attendees.html  the master as it is, with the current wrap-up guide code; saves as
//                                 "facilitator-led" with the view and the attendee list. Only for orgs with the
//                                 "facilitator-attendees" feature (environments.json): its API host outside App Builder
//                                 is the first such org's, and served from another org's App Builder host it shows
//                                 "This assessment isn't available in this environment." and calls no API.
//
// The guided discovery master also gets the live questions code (web-src/live-questions.snippet.js), which shows the
// question bank's wording when the assessment-page action or the download adds it. Both pages carry the wording they
// were built with (LIVE_SEED) for that. The build fails when a question or option of that seed has no counterpart on
// the page or the page has one that the seed lacks; it only notes different wording, as the bank's is shown then. The facilitator page was made from the same master, so it has the same questions under the same keys.
//
// Hosts come from environments.json: the API base line (API_HOST_OUTSIDE_APP_BUILDER) uses the primary org's host,
// and a master carrying the line for any *.adobeio-static.net host is accepted and rewritten, so switching `primary`
// and rebuilding updates both masters. It also rebuilds the environment sections of the landing page
// (web-src/index.html, between the environments markers). Only files that changed are written.
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const envs = require('../environments')
const { SLOT, liveData, scriptJson } = require('../actions/lib/live-questions')

const ROOT = path.join(__dirname, '..')
const MASTER = path.join(ROOT, 'pages-master', 'guided-discovery.html')
const SNIPPET = path.join(ROOT, 'web-src', 'wrapup-guide.snippet.js')
const LIVE_SNIPPET = path.join(ROOT, 'web-src', 'live-questions.snippet.js')
const LIVE_AEM_SNIPPET = path.join(ROOT, 'web-src', 'live-questions-aem.snippet.js')
const AEM_SEED = path.join(ROOT, 'scripts', 'aem-sites-questions.json')
const LIVE_SEED = path.join(ROOT, 'test', 'fixtures', 'self-guided-questions.json')
const AEM_MASTER = path.join(ROOT, 'pages-master', 'aem-facilitator.html')
const ATTENDEES_MASTER = path.join(ROOT, 'pages-master', 'facilitator-attendees.html')
const LANDING = path.join(ROOT, 'web-src', 'index.html')
const API_PATH = '/api/v1/web/marketingprototype'

function replaceOnce (html, from, to) {
  const count = html.split(from).length - 1
  if (count !== 1) throw new Error(`expected exactly one match, found ${count}: ${from.slice(0, 80)}`)
  return html.replace(from, () => to)
}

// The API of the environment serving the page. Served from App Builder (*.adobeio-static.net) it uses its own host;
// hosted anywhere else (localhost, landing.adobe.com, ...) it uses API_HOST_OUTSIDE_APP_BUILDER: the primary org's
// environment named by apiHostOutsideAppBuilder in environments.json (Stage) unless changed.
function baseLine (config = envs.CONFIG, org = config.primary) {
  const other = envs.TARGETS.find((t) => t !== config.apiHostOutsideAppBuilder)
  const otherHost = envs.hostOf(config.orgs[org].targets[other])
  return [
    `const API_HOST_OUTSIDE_APP_BUILDER='${envs.apiHostOutsideAppBuilder(config, org)}'; // when hosted outside App Builder: set to ${otherHost} for ${other}`,
    `const BASE=(location.hostname.endsWith('.adobeio-static.net')?location.origin:API_HOST_OUTSIDE_APP_BUILDER)+'${API_PATH}';`
  ].join('\n')
}
const BASE_LINE = baseLine()
// The API base line in a master: the pair this script writes, for any App Builder host (so a master built for another
// environment or org is accepted), or the original single line.
const BASE_ANCHOR = /const API_HOST_OUTSIDE_APP_BUILDER='https:\/\/[a-z0-9-]+\.adobeio-static\.net';[^\n]*\nconst BASE=\(location\.hostname\.endsWith\('\.adobeio-static\.net'\)\?location\.origin:API_HOST_OUTSIDE_APP_BUILDER\)\+'\/api\/v1\/web\/marketingprototype';|const BASE='https:\/\/[a-z0-9-]+\.adobeio-static\.net\/api\/v1\/web\/marketingprototype';/g
// the end of the App Builder sync block in the master: the wrap-up code goes just before it
const SYNC_END = '\n})();\n</script>\n</body>'
// The wrap-up code is wrapped in markers so a master that already carries it (e.g. the updated master handed back
// for hosting) is accepted: the block between the markers is replaced, never added twice.
const WRAP_START = '/* >>> app-builder wrap-up: managed by scripts/build-pages.js, do not edit here (source: web-src/wrapup-guide.snippet.js) */'
const WRAP_END = '/* <<< app-builder wrap-up */'

// a master saved on Windows
const unixLines = (text) => text.replace(/\r\n/g, '\n')

function applyWrapUp (html, snippet) {
  const block = `${WRAP_START}\n${snippet.trim()}\n${WRAP_END}`
  const a = html.indexOf(WRAP_START)
  if (a >= 0) {
    if (html.split(WRAP_START).length !== 2 || html.split(WRAP_END).length !== 2) throw new Error('the wrap-up markers in the master are not a single pair')
    return html.slice(0, a) + block + html.slice(html.indexOf(WRAP_END) + WRAP_END.length)
  }
  return replaceOnce(html, SYNC_END, `\n${block}\n${SYNC_END.slice(1)}`)
}

const LIVE_START = '/* >>> app-builder live questions: managed by scripts/build-pages.js, do not edit here (source: web-src/live-questions.snippet.js) */'
const LIVE_END = '/* <<< app-builder live questions */'
const BASELINE_SLOT = '/*live-questions-baseline*/null/*end-live-questions-baseline*/'

// Goes just before the wrap-up code, or replaces the block a master already carries. `seed`: the questions the page
// was written with, or null for a page that isn't converted.
function applyLiveQuestions (html, seed, snippet = fs.readFileSync(LIVE_SNIPPET, 'utf8')) {
  let baseline = 'null'
  if (seed) {
    html = unixLines(html)
    const pageText = checkPageQuestions(html, seed, snippet)
    baseline = scriptJson({ sections: withPageText(seedSections(seed), pageText) })
  }
  return insertLiveBlock(html, LIVE_START, snippet, baseline)
}

const seedSections = (seed) => liveData('', new Map(Object.entries(seed).map(([id, value]) => [id, { data: value.data || value }]))).sections

function insertLiveBlock (html, start, snippet, baseline) {
  if (snippet.split(SLOT).length !== 2) throw new Error('the live questions code has no single place for the data')
  const block = `${start}\n${replaceOnce(snippet.trim(), BASELINE_SLOT, baseline)}\n${LIVE_END}\n`
  const a = html.indexOf(start)
  if (a >= 0) {
    if (html.split(start).length !== 2 || html.split(LIVE_END).length !== 2) throw new Error('the live questions markers in the master are not a single pair')
    html = html.slice(0, a) + html.slice(html.indexOf(LIVE_END) + LIVE_END.length + 1)
  }
  return replaceOnce(html, WRAP_START, block + WRAP_START)
}

// Where the page keeps the options of each question that isn't a prompt; the snippet's ITEMS has the same lists.
const PAGE_LISTS = {
  'discovery.focus': 'DISCOVERY_BUCKETS',
  'discovery.needs': 'DISCOVERY_NEEDS',
  'data-foundations.tracked': 'DF_ITEMS',
  'segmentation.prioritized': 'SEGMENT_PATTERNS',
  'identity.identity-current': 'IDENTITY_STAGES',
  'identity.identity-target': 'IDENTITY_STAGES',
  'governance.status': 'GOVERNANCE_BUCKETS',
  'roles.owners': 'ROLES',
  'strategy-adoption.ai-picks': 'CJA_CAPABILITIES'
}
const PAGE_PROMPTS = { discovery: ['DISCOVERY_PROMPTS_OPEN', 'DISCOVERY_PROMPTS_POKE'], 'strategy-adoption': ['STRATEGY_PROMPTS'], identity: ['IDENTITY_PROMPTS'] }
const norm = (v) => String(v || '').toLowerCase().replace(/&amp;/g, '&').replace(/[^a-z0-9]/g, '')

function pageLists (html) {
  const lists = {}
  const names = new Set([...Object.values(PAGE_LISTS), ...Object.values(PAGE_PROMPTS).flat()])
  const code = [...names].map((name) => {
    const found = html.match(new RegExp(`^const ${name} = (\\[[\\s\\S]*?^\\]);`, 'm'))
    if (!found) throw new Error(`live questions: the page has no list ${name}`)
    return `const ${name} = ${found[1]}; lists.${name} = ${name};`
  })
  vm.runInNewContext(code.join('\n'), { lists })
  return lists
}

const plainText = (html) => String(html || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&rsquo;|&#39;/g, "'").replace(/\s+/g, ' ').trim()

// The page and the seed must have the same questions and options (an answer to one the bank lacks isn't saved, and one
// the page lacks isn't shown), and everything the live questions code changes must exist. Otherwise the build stops.
// Wording may differ: the bank's is shown then. Returns those differences: Map 'section.question[.option]' (or
// '... help') -> the page's wording, '' where it isn't known. Section titles aren't compared: the page has some of its
// own ("Connected Data" for Data Foundations) and keeps them until the bank's title is edited.
function checkPageQuestions (html, seed, snippet) {
  const lists = pageLists(html)
  const missing = []
  const pageOnly = []
  const tooMany = []
  const differs = new Map()
  const everything = plainText(html)
  const sections = Object.values(seed).map((value) => value.data || value)
  for (const { sectionId, questions } of sections) {
    const prompts = (PAGE_PROMPTS[sectionId] || []).flatMap((name) => lists[name])
    for (const p of prompts) if (!questions.some((q) => q.id === p.id)) pageOnly.push(`question ${sectionId}.${p.id} ("${plainText(p.q)}")`)
    for (const q of questions) {
      const at = `${sectionId}.${q.id}`
      const prompt = prompts.find((p) => p.id === q.id)
      const list = PAGE_LISTS[at] && lists[PAGE_LISTS[at]]
      if (at === 'data-foundations.quantity') {
        if (!html.includes('function dfSetQuantity(')) missing.push(at)
      } else if (!prompt && !list) {
        missing.push(at)
        continue
      }
      if (prompt ? plainText(prompt.q) !== q.title : !everything.includes(q.title)) differs.set(at, prompt ? plainText(prompt.q) : '')
      if (prompt ? (prompt.help || '') !== (q.help || '') : q.help && !everything.includes(q.help)) differs.set(`${at} help`, prompt ? prompt.help || '' : '')
      const options = q.options || []
      if (list) {
        for (const o of options) {
          const item = list.find((it) => it.id === o.id)
          if (!item) missing.push(`${at}.${o.id}`)
          else if (plainText(item.name) !== o.label) differs.set(`${at}.${o.id}`, plainText(item.name))
        }
        for (const it of list) if (!options.some((o) => o.id === it.id)) pageOnly.push(`option ${at}.${it.id} ("${plainText(it.name)}")`)
      } else if (prompt) {
        if (!prompt.single && (/-single$/.test(q.display) || q.display === 'slider')) tooMany.push(at)
        for (const o of options) if (!prompt.options.some((v) => norm(v) === norm(o.label))) missing.push(`${at}.${o.id} ("${o.label}")`)
        for (const v of prompt.options) if (!options.some((o) => norm(v) === norm(o.label))) pageOnly.push(`option "${plainText(v)}" of ${at}`)
      }
    }
  }
  const names = [...snippet.matchAll(/\bwrap\('(\w+)'/g)].map((m) => m[1])
  for (const m of snippet.matchAll(/for\(const name of \[([^\]]+)\]\)wrap\(name/g)) names.push(...m[1].match(/\w+/g))
  for (const name of new Set(names)) if (!html.includes(`function ${name}(`)) missing.push(`function ${name}`)
  const ids = [...snippet.matchAll(/(?:inSection|sectionWith)\('([\w-]+)'|\$\$\('#([\w-]+)/g)].map((m) => m[1] || m[2])
  for (const id of new Set(ids)) if (!html.includes(`id="${id}"`) && !/-$/.test(id)) missing.push(`element #${id}`)
  const titles = snippet.match(/for\(const \[title,k\] of (\[\[.*?\]\])\)/)
  for (const [title] of vm.runInNewContext(titles[1])) if (!html.includes(`Mode("${title}"`) && !html.includes(`Mode('${title}'`)) missing.push(`guided title "${title}"`)
  const constant = (name) => vm.runInNewContext(`(${snippet.match(new RegExp(`const ${name}=(\\{.*\\});`))[1]})`)
  const inHtml = (label) => label.replace(/&(?!amp;)/g, '&amp;')
  for (const title of ['What we heard', ...Object.values(constant('SUMMARY_BLOCKS'))]) if (!html.includes(`<div class="sum-block-title">${inHtml(title)}</div>`)) missing.push(`summary block "${title}"`)
  for (const label of new Set(Object.values(constant('SUMMARY_ROWS')).flatMap((rows) => rows || []))) if (!html.includes(`sumRow('${label}',`)) missing.push(`summary row "${label}"`)
  for (const label of Object.values(constant('SNAPSHOT_ROWS'))) if (!html.includes(`snapshot.push(['${label}',`)) missing.push(`one-pager row "${label}"`)

  stopOnProblems({ pageOnly, missing, tooMany, seedFile: LIVE_SEED })
  if (differs.size) {
    console.warn(`Note: the page's wording differs from the question bank for ${[...differs.keys()].join(', ')}. With live questions the page shows the bank's wording; to change it, edit the question bank.`)
  }
  return differs
}

function stopOnProblems ({ pageOnly, missing, tooMany, seedFile, single = 'single:true' }) {
  const problems = []
  if (pageOnly.length) {
    problems.push(`The page has questions or answers that the question bank doesn't have, so what people choose there would not be saved:
  - ${pageOnly.join('\n  - ')}
  Add them to the question bank and to ${path.relative(ROOT, seedFile)}, or take them off the page.
  If only the wording of an answer changed, change it in the question bank instead: the page shows the bank's wording.`)
  }
  if (missing.length) {
    problems.push(`no match on the page for:
  - ${missing.join('\n  - ')}
  Put them back on the page under the same id. To stop asking a question, retire it in the question bank.`)
  }
  if (tooMany.length) {
    problems.push(`The page lets people choose several answers where the question bank allows one, so their answers would not be saved:
  - ${tooMany.join('\n  - ')}
  Put ${single} back on the page.`)
  }
  if (problems.length) throw new Error(`live questions: ${problems.join('\n')}`)
}

// The sections with the page's wording where it differs, so the page sees the bank's wording as a change to show.
function withPageText (sections, differs) {
  const pick = (key, text) => (differs.has(key) ? differs.get(key) : text)
  return sections.map((s) => ({
    ...s,
    questions: s.questions.map((q) => {
      const at = `${s.section}.${q.question}`
      return { ...q, text: pick(at, q.text), help: pick(`${at} help`, q.help), options: q.options.map((o) => ({ ...o, label: pick(`${at}.${o.key}`, o.label) })) }
    })
  }))
}

/* ---- the AEM Sites page: its questions are in its own SECTIONS, by number ---- */
const LIVE_AEM_START = LIVE_START.replace('live-questions.snippet.js', 'live-questions-aem.snippet.js')
const SHARED_SLOT = '/*live-questions-shared*/'

// The AEM code starts with the same helpers and draft preview as the other pages', taken from their code.
function aemLiveSnippet () {
  const other = fs.readFileSync(LIVE_SNIPPET, 'utf8')
  const from = other.indexOf('const esc=')
  const to = other.indexOf('function applyLiveQuestions(')
  if (from < 0 || to < from) throw new Error('live questions: the shared part of web-src/live-questions.snippet.js was not found')
  return replaceOnce(fs.readFileSync(LIVE_AEM_SNIPPET, 'utf8'), SHARED_SLOT, other.slice(from, to).trim())
}

const DISPLAYS = { single: 'chips-single', multiple: 'chips-multi', text: 'text' }
/** scripts/aem-sites-questions.json in the shape of the other seed: section -> { data }. */
function aemSeed () {
  const seed = {}
  for (const q of JSON.parse(fs.readFileSync(AEM_SEED, 'utf8')).questions) {
    const section = seed[q.section] || (seed[q.section] = { data: { sectionId: q.section, eyebrow: q.sectionTitle, questions: [] } })
    section.data.questions.push({
      id: q.questionId, title: q.title, help: q.help || '', display: DISPLAYS[q.type], required: q.required === true, options: (q.options || []).map((o) => ({ id: o.key, label: o.label }))
    })
  }
  return seed
}

// The same check as checkPageQuestions for the AEM page. Besides its questions, the bank has the answers its own code
// saves: the version (q1-version), the questions marked "Needs another owner" (flags-N) and the names (qN-M-name).
// The page keeps its own wording until the bank's is edited, so different wording is only noted.
function checkAemQuestions (html, seed, snippet) {
  const read = (name, pattern) => {
    const found = html.match(new RegExp(`^const ${name}\\s*=\\s*(${pattern});`, 'm'))
    if (!found) throw new Error(`live questions: the page has no list ${name}`)
    return vm.runInNewContext(`(${found[1]})`)
  }
  const pageSections = read('SECTIONS', '\\[[\\s\\S]*?^\\]')
  const signals = read('SIGNALS', '\\[[\\s\\S]*?^\\]')
  const versions = read('VERSIONS', '\\[[\\s\\S]*?\\]')
  const sectionKeys = read('API_SECTIONS', '\\[.*?\\]')
  const versionKeys = read('VERSION_KEYS', '\\{.*?\\}')
  const keyOf = (q) => (q.version ? versionKeys[q.version] : `q${String(q.id).replace('.', '-')}`)
  const missing = []
  const pageOnly = []
  const tooMany = []
  const differs = []
  const bank = new Map(Object.values(seed).flatMap(({ data }) => data.questions.map((q) => [`${data.sectionId}.${q.id}`, q])))
  const onPage = new Set()
  const byNumber = new Map()
  if (pageSections.length !== sectionKeys.length) throw new Error(`live questions: the page has ${pageSections.length} sections and ${sectionKeys.length} section keys`)
  pageSections.forEach(({ qs }, n) => {
    const section = sectionKeys[n]
    const flags = `${section}.flags-${n}`
    onPage.add(flags)
    const flagged = bank.get(flags)
    if (!flagged) pageOnly.push(`the "Needs another owner" mark of section ${n} (${flags})`)
    for (const q of qs) {
      const at = `${section}.${keyOf(q)}`
      const known = bank.get(at)
      onPage.add(at)
      byNumber.set(String(q.id), q)
      if (!known) { pageOnly.push(`question ${at} ("${q.q}")`); continue }
      if (plainText(q.q) !== known.title) differs.push(at)
      if ((q.type === 'text') !== (known.display === 'text')) missing.push(`${at} as ${known.display === 'text' ? 'a text question' : 'a question with answers to choose from'}`)
      if (q.type === 'multi' && known.display === 'chips-single') tooMany.push(at)
      for (const o of known.options) if (!q.options.some((v) => norm(v) === norm(o.label))) missing.push(`${at}.${o.id} ("${o.label}")`)
      for (const v of q.options) if (!known.options.some((o) => norm(v) === norm(o.label))) pageOnly.push(`option "${v}" of ${at}`)
      if (flagged && !flagged.options.some((o) => o.id === keyOf(q))) pageOnly.push(`the "Needs another owner" mark of ${at} (an option of ${flags})`)
      if (q.optText && q.type !== 'text') {
        onPage.add(`${at}-name`)
        if (!bank.has(`${at}-name`)) pageOnly.push(`the name field of ${at} (${at}-name)`)
      }
    }
  })
  const version = `${sectionKeys[1]}.q1-version`
  onPage.add(version)
  for (const v of versions) if (!((bank.get(version) || {}).options || []).some((o) => o.id === v.id)) pageOnly.push(`version "${v.label}" (an option of ${version})`)
  for (const at of bank.keys()) if (!onPage.has(at)) missing.push(at)
  for (const s of signals) {
    for (const ref of s.any) {
      const [, number, text] = ref.match(/^(\d+\.\d+) (.+)$/) || []
      const q = byNumber.get(number)
      if (!q || !q.options.some((v) => v.toLowerCase() === text.toLowerCase())) missing.push(`"${ref}", which the page's signal ${s.id} looks for`)
    }
  }
  for (const [, name] of snippet.matchAll(/\bwrap\('(\w+)'/g)) if (!html.includes(`function ${name}(`)) missing.push(`function ${name}`)
  stopOnProblems({ pageOnly, missing, tooMany, seedFile: AEM_SEED, single: '"type": "single"' })
  if (differs.length) console.warn(`Note: the AEM page's wording differs from the question bank for ${differs.join(', ')}. The page keeps its own until the question bank is edited.`)
}

const liveSeed = () => JSON.parse(fs.readFileSync(LIVE_SEED, 'utf8'))

// the API base line in the master, exactly as it appears there
function baseAnchor (html) {
  const found = html.match(BASE_ANCHOR) || []
  if (found.length !== 1) throw new Error(`expected exactly one match, found ${found.length}: the API base line`)
  return found[0]
}

function withAppBuilderAdditions (html, snippet, config) {
  html = replaceOnce(html, baseAnchor(html), baseLine(config))
  return applyWrapUp(html, snippet)
}

function selfGuided (master, snippet, config = envs.CONFIG) {
  master = unixLines(master)
  return { file: 'self-guided.html', html: applyLiveQuestions(withAppBuilderAdditions(master, snippet, config), liveSeed()) }
}

function facilitator (master, snippet, config = envs.CONFIG) {
  master = unixLines(master)
  const file = 'facilitator.html'
  const edits = [
    [/<title>([^<]*)<\/title>/, (m, t) => `<title>${t} · Facilitator session</title>`],
    ['const VIEW_PROFILE = "selfguided";',
      `/* FACILITATOR-LED PAGE (web-src/${file}), built by scripts/build-pages.js; edit the master and rebuild instead
   of editing this one. Saves as assessment "facilitator-led" with the view from the link: ?view=executive or
   ?view=practitioner (default). The contact form is shown here too, so each session is linked to the client's profile. */
const VIEW_PROFILE = new URLSearchParams(location.search).get('view') === 'executive' ? 'executive' : 'practitioner';`],
    ['let GATE_PASSED = (VIEW_PROFILE !== "selfguided"); // facilitator-led profiles skip the gate entirely',
      'let GATE_PASSED = false; // facilitator-led pages show the contact form too: answers are saved against that profile'],
    ["  if(VIEW_PROFILE==='selfguided'){\n    payload.lead =", '  if(LEAD.email){\n    payload.lead ='],
    ["  if(VIEW_PROFILE==='selfguided'){\n    const fullName", '  if(LEAD.email){\n    const fullName'],
    ["  if(VIEW_PROFILE==='selfguided' && !LEAD.email){", '  if(!LEAD.email){'],
    ["api('/guided-discovery?op=questions&assessment=self-guided')", "api('/guided-discovery?op=questions&assessment='+ASSESSMENT)"],
    ["{op:'create',consent:true,assessment:'self-guided',source:'aem-eds:/acs/cja-migration-assessment',",
      '{op:\'create\',consent:true,assessment:ASSESSMENT,source:SOURCE,'],
    ["{op:'start',assessment:'self-guided',leadRef:state.submissionId,source:'aem-eds:/acs/cja-migration-assessment',",
      '{op:\'start\',assessment:ASSESSMENT,view:VIEW_PROFILE,leadRef:state.submissionId,source:SOURCE,'],
    [baseAnchor(master),
      `${baseLine(config)}
// every profile, response and answer from this page is stored as the facilitator-led assessment,
// with this page's view (executive or practitioner, from the link) on the response
const ASSESSMENT='facilitator-led';
const SOURCE='app-builder:/${file}';`],
    [' * Flow: profile form -> POST /assessments {op:create} -> POST /guided-discovery {op:start, leadRef}',
      " * Flow: profile form -> POST /assessments {op:create, assessment:'facilitator-led'}\n * -> POST /guided-discovery {op:start, assessment:'facilitator-led', view, leadRef}"]
  ]
  let html = master
  for (const [from, to] of edits) {
    if (from instanceof RegExp) {
      if (!from.test(html)) throw new Error(`no match: ${from}`)
      html = html.replace(from, to)
    } else {
      html = replaceOnce(html, from, to)
    }
  }
  if (/assessment:'self-guided'|assessment=self-guided/.test(html)) throw new Error('a self-guided API call is left')
  html = applyLiveQuestions(applyWrapUp(html, snippet), liveSeed())
  return { file, html }
}

function build (master, snippet, config = envs.CONFIG) {
  return [selfGuided(master, snippet, config), facilitator(master, snippet, config)]
}

// The AEM page carries its own App Builder block (API base, aem-sites keys); the build checks it, rewrites the API
// base line for the configured host and brings the wrap-up code up to date, with the guide's file name and the page that shows it adapted to this page.
const AEM_FILE = 'aem-facilitator.html'
const AEM_SNIPPET_EDITS = [
  ["'-Analytics-Modernization-Guide'", "'-Experience-Manager-Modernization-Guide'"],
  ["if (window.CURRENT_PAGE_ID === 'onepager') renderOnePager();", "if (window.CURRENT_PAGE_ID === 'summary') renderSummary();"]
]
function aemFacilitator (master, snippet, config = envs.CONFIG, seed = aemSeed()) {
  master = unixLines(master)
  const found = master.match(BASE_ANCHOR) || []
  if (found.length !== 1 || found[0].startsWith("const BASE='")) throw new Error(`pages-master/${AEM_FILE} must contain exactly once: the API base line (API_HOST_OUTSIDE_APP_BUILDER)`)
  for (const line of ["const ASSESSMENT='aem-sites';", `const SOURCE='app-builder:/${AEM_FILE}';`]) {
    if (master.split(line).length !== 2) throw new Error(`pages-master/${AEM_FILE} must contain exactly once: ${line.slice(0, 80)}`)
  }
  if (!master.includes(WRAP_START)) throw new Error(`pages-master/${AEM_FILE} has no wrap-up markers`)
  const html = replaceOnce(master, found[0], baseLine(config))
  const aemSnippet = AEM_SNIPPET_EDITS.reduce((text, [from, to]) => replaceOnce(text, from, to), snippet)
  const live = aemLiveSnippet()
  checkAemQuestions(html, seed, live)
  return { file: AEM_FILE, html: insertLiveBlock(applyWrapUp(html, aemSnippet), LIVE_AEM_START, live, scriptJson({ sections: seedSections(seed) })) }
}

// The facilitator page with attendees carries its own App Builder block like the AEM page. It belongs to the orgs with
// the feature: its API host outside App Builder is the first of them, and a guard (a script at the end of <head>, and
// a line after the API base that stops the App Builder code) keeps it from running on any other App Builder host.
const ATTENDEES_FEATURE = 'facilitator-attendees'
const MCP_FEATURE = 'content-mcp'
const ATTENDEES_FILE = 'facilitator-attendees.html'
const GUARD_START = '<!-- >>> app-builder availability guard: managed by scripts/build-pages.js from environments.json, do not edit here -->'
const GUARD_END = '<!-- <<< app-builder availability guard -->'
const GUARD_STOP = "if(window.__gdUnavailable)throw new Error('This assessment is not available in this environment.'); // app-builder availability guard"
const UNAVAILABLE = 'This assessment isn&rsquo;t available in this environment.'

function featureHosts (feature, config = envs.CONFIG) {
  return envs.environments(config).filter((e) => envs.hasFeature(e.org, feature, config)).map((e) => new URL(e.host).hostname)
}

function availabilityGuard (hosts) {
  return `${GUARD_START}
<script>
(function(){
  var h=location.hostname,ok=${JSON.stringify(hosts)};
  if(!/\\.adobeio-static\\.net$/.test(h)||ok.indexOf(h)!==-1)return;
  window.__gdUnavailable=true;
  function show(){document.body.innerHTML='<main role="alert" style="max-width:640px;margin:15vh auto;padding:0 24px;font:18px/1.5 system-ui,sans-serif;text-align:center"><h1 style="font-size:28px">${UNAVAILABLE}</h1><p>Ask your Adobe contact for the right link.</p></main>';}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',show);else show();
})();
</script>
${GUARD_END}`
}

function facilitatorAttendees (master, snippet, config = envs.CONFIG) {
  const where = `pages-master/${ATTENDEES_FILE}`
  const found = master.match(BASE_ANCHOR) || []
  if (found.length !== 1 || found[0].startsWith("const BASE='")) throw new Error(`${where} must contain exactly once: the API base line (API_HOST_OUTSIDE_APP_BUILDER)`)
  for (const line of ["const ASSESSMENT='facilitator-led';", `const SOURCE='app-builder:/${ATTENDEES_FILE}';`]) {
    if (master.split(line).length !== 2) throw new Error(`${where} must contain exactly once: ${line.slice(0, 80)}`)
  }
  if (!master.includes(WRAP_START)) throw new Error(`${where} has no wrap-up markers`)
  const org = envs.featureOrgs(ATTENDEES_FEATURE, config)[0] || config.primary
  let html = master.split(`\n${GUARD_STOP}`).join('')
  html = replaceOnce(html, baseAnchor(html), `${baseLine(config, org)}\n${GUARD_STOP}`)
  const guard = availabilityGuard(featureHosts(ATTENDEES_FEATURE, config))
  const a = html.indexOf(GUARD_START)
  if (a >= 0) {
    if (html.split(GUARD_START).length !== 2 || html.split(GUARD_END).length !== 2) throw new Error(`the availability guard markers in ${where} are not a single pair`)
    html = html.slice(0, a) + guard + html.slice(html.indexOf(GUARD_END) + GUARD_END.length)
  } else {
    html = replaceOnce(html, '\n</head>\n', `\n${guard}\n</head>\n`)
  }
  return { file: ATTENDEES_FILE, html: applyWrapUp(html, snippet) }
}

// The public landing page (web-src/index.html): one group of Stage and Production panels per org, between these
// markers. Every org's landing page is the same file, so a script keeps only the group of the org whose host serves
// the page; on any other host (localhost, landing.adobe.com, ...) it keeps the primary org. People can't pick an org.
const ENV_START = '<!-- >>> environments: built by scripts/build-pages.js from environments.json, do not edit here -->'
const ENV_END = '<!-- <<< environments -->'
const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"></path><path d="m7.5 10 4.5 4.5 4.5-4.5"></path><path d="M5 16v4h14v-4"></path></svg>'
const EXT = 'target="_blank" rel="noopener noreferrer"'
const TARGET_LABELS = { stage: 'Testing environment', production: 'Live environment' }

// one environment panel, indented by `pad` spaces
function environmentPanel (env, pad, config = envs.CONFIG) {
  const { host, name } = env
  // orgs with the attendees feature get the facilitator page with attendees instead of today's
  const withAttendees = envs.hasFeature(env.org, ATTENDEES_FEATURE, config)
  const fac = withAttendees ? 'facilitator-attendees' : 'facilitator'
  const api = host + API_PATH
  const id = `${env.primary ? '' : `${env.org}-`}${env.target}-heading`
  const shell = `https://experience.adobe.com/?devMode=true&amp;orgId=${env.shellOrg}#/@${env.shellOrg}/custom-apps/?localDevUrl=${encodeURIComponent(`${host}/admin.html`)}`
  const panel = `<section class="environment" aria-labelledby="${id}">
  <div class="environment-heading">
    <h2 id="${id}">${name}</h2>
    <span class="environment-label">${TARGET_LABELS[env.target]}</span>
  </div>
  <div class="environment-content">
    <h3 class="product-heading">AA-to-CJA</h3>
    <h4 class="assessment-label">Assessments</h4>
    <ul class="link-list">
      <li class="assessment-row"><a class="resource-link" href="${host}/self-guided.html" ${EXT}>
        <span class="resource-copy"><span class="resource-title">Self-guided assessment</span><span class="resource-description">Complete an assessment independently</span></span>
        <span class="resource-arrow" aria-hidden="true">›</span>
      </a><a class="download-link" href="${api}/assessment-download?form=self-guided" ${EXT} aria-label="Download the ${name} self-guided assessment HTML" title="Download HTML for hosting">
        ${DOWNLOAD_ICON}
      </a></li>
      <li class="facilitator-entry">
        <div class="resource-copy">
          <span class="resource-title">Facilitator-led assessment</span>
          <span class="resource-description">${withAttendees ? 'One form with attendees; choose a view' : 'One form; choose a view'}</span>
        </div>
        <div class="view-options" aria-label="Facilitator assessment views">
          <a class="view-option" href="${host}/${fac}.html?view=practitioner" ${EXT}>Practitioner view</a>
          <a class="view-option" href="${host}/${fac}.html?view=executive" ${EXT}>Executive view</a>
        </div>
        <a class="download-link" href="${api}/assessment-download?form=${fac}" ${EXT} aria-label="Download the ${name} facilitator-led assessment HTML" title="Download HTML for hosting">
          ${DOWNLOAD_ICON}
        </a>
      </li>
    </ul>
    <div class="product-group">
      <h3 class="product-heading">AEM Sites</h3>
      <h4 class="assessment-label">Assessments</h4>
      <ul class="link-list">
        <li class="facilitator-entry">
          <div class="resource-copy">
            <span class="resource-title">AEM Sites facilitator-led assessment</span>
            <span class="resource-description">Workshop review; choose a view</span>
          </div>
          <div class="view-options" aria-label="AEM Sites facilitator assessment views">
            <a class="view-option" href="${host}/aem-facilitator.html?view=practitioner" ${EXT}>Practitioner view</a>
            <a class="view-option" href="${host}/aem-facilitator.html?view=executive" ${EXT}>Executive view</a>
          </div>
          <a class="download-link" href="${api}/assessment-download?form=aem-facilitator" ${EXT} aria-label="Download the ${name} AEM Sites facilitator-led assessment HTML" title="Download HTML for hosting">
            ${DOWNLOAD_ICON}
          </a>
        </li>
      </ul>
    </div>
    <div class="endpoint-group">
      <h3>Form submission endpoint</h3>
      <p>For reference: where the assessment form posts its profile and answers (JSON).</p>
      <p class="endpoint-url"><span class="endpoint-method">POST</span><code>${api}/assessments</code></p>
    </div>
    <div class="admin-group">
      <h3>Administration</h3>
      <ul class="link-list">
        <li><a class="resource-link admin-link" href="${shell}" ${EXT}>
          <span class="resource-copy"><span class="resource-title">Open admin viewer</span><span class="resource-description">Profiles, questions, settings, and API reference · Sign-in required</span></span>
          <span class="resource-arrow" aria-hidden="true">↗</span>
        </a></li>
      </ul>
    </div>
  </div>
</section>`
  return panel.split('\n').map((l) => ' '.repeat(pad) + l).join('\n')
}

// How to add the content MCP server to GitHub Copilot, for orgs with the feature. Stage only: the
// server isn't in Production yet.
function copilotSection (env, pad) {
  const section = `<section class="environment copilot" aria-labelledby="${env.org}-copilot-heading">
  <div class="environment-heading">
    <h2 id="${env.org}-copilot-heading">Connect GitHub Copilot</h2>
    <span class="environment-label">Read only</span>
  </div>
  <div class="environment-content">
    <p class="copilot-intro">Add the Guided Discovery server to GitHub Copilot and sign in with your Adobe account. You can ask it to show the questions, skill, prompt, templates, and scoring, and to give you the questions as a spreadsheet. It can't change anything yet, and it never shows responses. You need to be on the Copilot access list, in the admin viewer's Settings.</p>
    <h3>Server details</h3>
    <dl class="server-details">
      <dt>Name</dt><dd><code>guided-discovery</code></dd>
      <dt>Type</dt><dd>HTTP</dd>
      <dt>URL</dt><dd><code>${env.host}${API_PATH}/mcp</code></dd>
    </dl>
    <div class="copilot-steps">
      <div>
        <h3 class="copilot-client">In the GitHub Copilot app</h3>
        <ol>
          <li>Open <strong>Customize</strong>, then <strong>Installed</strong>.</li>
          <li>Add an MCP server with the details above. Leave any client ID or secret blank.</li>
          <li>Choose <strong>Sign in</strong> next to the server and use your Adobe work account.</li>
        </ol>
      </div>
      <div>
        <h3 class="copilot-client">In Visual Studio Code</h3>
        <ol>
          <li>Open the Command Palette: <strong>Ctrl+Shift+P</strong>, or <strong>Cmd+Shift+P</strong> on a Mac.</li>
          <li>Run <strong>MCP: Add Server</strong>, choose <strong>HTTP</strong>, and enter the URL and name above.</li>
          <li>Trust the server when asked, then sign in with your Adobe work account.</li>
        </ol>
      </div>
    </div>
    <p class="copilot-check"><strong>Check that it works:</strong> start a new Copilot chat and ask, “Who am I signed in as in Guided Discovery?” Copilot should reply with your name and Adobe email.</p>
  </div>
</section>`
  return section.split('\n').map((l) => ' '.repeat(pad) + l).join('\n')
}

// keeps the org group whose hosts include this page's host, else the primary one (data-primary), and removes the rest
const ORG_SCRIPT = `<script>
  (function () {
    var groups = [].slice.call(document.querySelectorAll('.environments[data-org]'))
    var here = groups.filter(function (g) { return g.getAttribute('data-hosts').split(' ').indexOf(location.hostname) !== -1 })[0] ||
      groups.filter(function (g) { return g.hasAttribute('data-primary') })[0]
    groups.forEach(function (g) { if (g === here) g.hidden = false; else g.remove() })
  })()
</script>`

function environmentSections (config = envs.CONFIG) {
  const all = envs.environments(config)
  const groups = envs.orgKeys(config).map((org) => {
    const mine = all.filter((e) => e.org === org)
    const hosts = mine.map((e) => new URL(e.host).hostname).join(' ')
    const primary = org === config.primary
    const sections = mine.map((e) => environmentPanel(e, 8, config))
    if (envs.hasFeature(org, MCP_FEATURE, config)) sections.push(copilotSection(mine.find((e) => e.target === 'production'), 8))
    const panels = sections.join('\n')
    return `      <div class="environments" data-org="${org}" data-hosts="${hosts}"${primary ? ' data-primary' : ' hidden'}>\n${panels}\n      </div>`
  })
  return [...groups, ORG_SCRIPT.split('\n').map((l) => '      ' + l).join('\n')].join('\n')
}

function landing (html, config = envs.CONFIG) {
  if (html.split(ENV_START).length !== 2 || html.split(ENV_END).length !== 2 || html.indexOf(ENV_END) < html.indexOf(ENV_START)) {
    throw new Error('the environments markers in web-src/index.html are not a single pair')
  }
  const a = html.indexOf(ENV_START) + ENV_START.length
  const lineStart = html.lastIndexOf('\n', html.indexOf(ENV_END)) + 1
  return `${html.slice(0, a)}\n${environmentSections(config)}\n${html.slice(lineStart)}`
}

function write (file, html) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === html) return
  fs.writeFileSync(file, html)
  console.log(`wrote ${path.relative(ROOT, file)}`)
}

function main () {
  const masterPath = path.resolve(process.argv[2] || MASTER)
  const master = fs.readFileSync(masterPath, 'utf8')
  const snippet = fs.readFileSync(SNIPPET, 'utf8')
  const pages = build(master, snippet)
  const aem = aemFacilitator(fs.readFileSync(AEM_MASTER, 'utf8'), snippet)
  const attendees = facilitatorAttendees(unixLines(fs.readFileSync(ATTENDEES_MASTER, 'utf8')), snippet)
  for (const { file, html } of [...pages, aem, attendees]) write(path.join(ROOT, 'web-src', file), html)
  // the masters carry the current API base and wrap-up code too, so the copies handed over for hosting are current
  if (masterPath === MASTER) write(MASTER, pages[0].html)
  write(AEM_MASTER, aem.html)
  write(ATTENDEES_MASTER, attendees.html)
  write(LANDING, landing(fs.readFileSync(LANDING, 'utf8')))
}

if (require.main === module) main()
module.exports = {
  build, applyLiveQuestions, checkPageQuestions, checkAemQuestions, liveSeed, aemSeed, selfGuided, facilitator, aemFacilitator, facilitatorAttendees, landing, baseLine,
  MASTER, AEM_MASTER, ATTENDEES_MASTER, SNIPPET, LANDING, BASE_LINE, SYNC_END, WRAP_START, WRAP_END, LIVE_START, LIVE_END, ENV_START, ENV_END, GUARD_START, GUARD_END, GUARD_STOP
}
