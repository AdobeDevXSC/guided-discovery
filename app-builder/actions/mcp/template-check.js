// Checks a wrap-up template the way it is used: as the admin viewer does when it is saved, then by filling it with made-up
// data. Problems come back as sentences.
const catalog = require('../lib/assessment-catalog')
const settings = require('../lib/settings')
const template = require('../lib/template')
const { computedFacts } = require('../lib/ai')
const SCORING = require('../lib/scoring-rules')
const { inline } = require('./text')

function sampleFacts (assessment) {
  const rules = SCORING[assessment] || SCORING['self-guided']
  const idOf = (list) => (list && list[0] ? list[0].id : undefined)
  return computedFacts({
    assessment,
    profile: { organization: 'Example Company', firstName: 'Sam', lastName: 'Sample', email: 'sam@example.com', jobTitle: 'Analyst' },
    response: {
      completedAt: '2026-01-15T12:00:00Z',
      attendees: [{ firstName: 'Alex', lastName: 'Example', role: 'Sponsor' }],
      ...(!catalog.partsOf(assessment) && { result: {
        engagement: idOf(rules.sizes),
        headline: Array.isArray(rules.headlines) ? idOf(rules.headlines) : Object.keys(rules.headlines || {})[0],
        readinessPct: 0.6,
        matchedCapabilities: (rules.capabilities || []).slice(0, 3).map(({ id }) => ({ id }))
      } })
    }
  })
}

function inWords (message) {
  if (message === 'required') return 'The template can\'t be empty.'
  if (message.startsWith('at most')) return `The template is too long: ${message}.`
  if (message.startsWith('raw output')) return 'It has a field in three curly brackets ({{{field}}}) or with & ({{&field}}). Only two curly brackets are allowed: {{field}}.'
  if (message.startsWith('partials')) return 'It uses a kind of placeholder that isn\'t supported here: "{{>", "{{#*", "lookup" or "log".'
  if (message.startsWith('the names __proto__')) return 'It uses "__proto__", "prototype" or "constructor" as the name of a field. Those names can\'t be used; pick another one.'
  if (message.startsWith('blocks can be')) return `Its blocks ({{#each}}, {{#if}} and so on) are placed inside each other too deeply: ${message.replace('blocks can be ', '')} is allowed.`
  if (message === 'the template takes too long to fill') return 'It takes too long. Look for a list ({{#each}}) that is repeated inside itself.'
  if (message === 'the filled template is too large') return 'The result is far too large. Look for a list ({{#each}}) that is repeated inside itself.'
  const line = /on line (\d+)/.exec(message)
  if (line) return `There is a mistake in the placeholders near line ${line[1]}: something in curly brackets isn't written or closed correctly. Every {{#each ...}} needs an {{/each}} and every {{#if ...}} an {{/if}}.`
  const unmatched = /template error: (\S+) doesn't match (\S+)(?: - (\d+))?/.exec(message)
  if (unmatched) return `A block that opens with {{#${unmatched[1]}}} is closed with {{/${unmatched[2]}}}${unmatched[3] ? `, near line ${unmatched[3]}` : ''}. They must have the same name.`
  const helper = /Missing helper: "([^"]+)"/.exec(message)
  if (helper) return `It uses "${helper[1]}" as an instruction, which isn't known here. Only each, if, unless, with, add and eq can be used.`
  if (/requires exactly one argument|Must pass iterator/.test(message)) return 'An instruction such as {{#each}} or {{#with}} doesn\'t say which field it is about. Write for example {{#each priorities}}.'
  return `The placeholders in it can't be read: ${inline(message.replace(/^template error: /, ''))}.`
}

// The fields Claude is asked for, by name: "headline", "title in priorities".
function fieldNames (shape, within = '') {
  return Object.entries(shape).flatMap(([name, value]) => {
    const inner = Array.isArray(value) ? value[0] : value
    return inner && typeof inner === 'object' ? fieldNames(inner, `${name}${within ? ` in ${within}` : ''}`) : [`${name}${within ? ` in ${within}` : ''}`]
  })
}
function fieldsOf (text) {
  try { return fieldNames(template.skeleton(text)) } catch (e) { return [] }
}

const SCORE_FIELDS = ['readinessPct', 'band', 'engagement', 'capabilities', 'capabilityCount']
const COMMENT = /\{\{~?!--[\s\S]*?--~?\}\}|\{\{~?![^}]*\}\}/g
const factsUsed = (text) => [...new Set([...text.replace(COMMENT, '').matchAll(/\{\{[^}]*\}\}/g)].flatMap(([tag]) => [...tag.matchAll(/\bcomputed\.(\w+)/g)].map((m) => m[1])))]
/** What a template takes from the score, in words, or '' when it takes nothing from it or the assessment has a score. */
function scoreWarning (text, assessment) {
  const used = catalog.partsOf(assessment) ? factsUsed(text).filter((f) => SCORE_FIELDS.includes(f)) : []
  return used.length ? `This assessment has no score, so ${used.map((f) => `computed.${f}`).join(', ')} in the template always ${used.length > 1 ? 'stay' : 'stays'} empty. Take ${used.length > 1 ? 'these places' : 'that place'} out of the template.` : ''
}

const ITEM = 0 // stands for "each entry of" in a full path, which no field can be called

/**
 * The fields a template repeats ({{#each}}) and those it places as text, as Maps of full path -> as written. The same name
 * in another block is another field. What isn't certain is left out: ../, @ and block parameters, and everything inside
 * a block whose content can't be told.
 */
function placesOf (text) {
  const [lists, texts] = [new Map(), new Map()]
  const walk = (program, scope, params) => {
    if (!program) return
    const named = new Set([...params, ...(program.blockParams || [])])
    const full = (p) => scope && p && p.type === 'PathExpression' && !p.data && p.depth === 0 && p.parts.length && !named.has(p.parts[0]) ? [...scope, ...p.parts] : null
    for (const st of program.body) {
      if (st.type === 'MustacheStatement' && !st.params.length && !st.hash) {
        const path = full(st.path)
        if (path) texts.set(JSON.stringify(path), st.path.original)
      } else if (st.type === 'BlockStatement') {
        const name = st.path.original
        const path = st.params.length === 1 ? full(st.params[0]) : null
        if (name === 'each' && path) lists.set(JSON.stringify(path), st.params[0].original)
        const inner = { each: path && [...path, ITEM], with: path, if: scope, unless: scope }
        const known = Object.hasOwn(inner, name)
        walk(st.program, known ? inner[name] : null, named)
        walk(st.inverse, known ? scope : null, named)
      }
    }
  }
  walk(template.check(text), [], [])
  return { lists, texts }
}

/** Lists that are placed as if they were one text: their entries then run together. */
function listWarnings (text, facts) {
  const { lists, texts } = placesOf(text)
  const isList = (path) => {
    const [first, fact, ...rest] = JSON.parse(path)
    return first === 'computed' ? !rest.length && Array.isArray(facts[fact]) : lists.has(path)
  }
  return [...texts].filter(([path]) => isList(path)).map(([, written]) => inline(written))
    .map((f) => `"${f}" is a list, but {{${f}}} places it as one text, so its entries run together. Put the part to repeat between {{#each ${f}}} and {{/each}}.`)
}

/** Checks `text`, which replaces `before` ('' when there was none): { text, problems, warnings }. */
function checkTemplate (text, before, assessment) {
  const checked = settings.validateTemplate({ text })
  if (Object.keys(checked.errors).length) return { text: checked.text, problems: [inWords(checked.errors.text)], warnings: [] }
  const facts = sampleFacts(assessment)
  try {
    template.render(checked.text, template.skeleton(checked.text), facts, { timeout: 2000 })
  } catch (e) {
    return { text: checked.text, problems: [`Filling the template with example data failed. ${inWords(e.message)}`], warnings: [] }
  }

  const noScore = scoreWarning(checked.text, assessment)
  const unknown = factsUsed(checked.text).filter((f) => !Object.hasOwn(facts, f) && !(noScore && SCORE_FIELDS.includes(f)))
  const [was, now] = [fieldsOf(before), fieldsOf(checked.text)]
  const added = now.filter((f) => !was.includes(f))
  const gone = was.filter((f) => !now.includes(f))
  const warnings = [
    ...(noScore ? [noScore] : []),
    ...(catalog.partsOf(assessment) ? listWarnings(checked.text, facts) : []),
    ...unknown.map((f) => `The automatic fact "computed.${f}" doesn't exist, so that place always stays empty. The facts are: ${Object.keys(facts).join(', ')}.`),
    ...(!now.length ? ['The template has no fields for Claude to write, so every wrap-up guide gets the same text apart from the automatic facts.'] : []),
    ...(before && now.length && added.length ? [`Claude is now also asked to write: ${added.join(', ')}. Check that the skill says what belongs there.`] : []),
    ...(before && gone.length ? [`Claude is no longer asked to write: ${gone.join(', ')}.`] : [])
  ]
  return { text: checked.text, problems: [], warnings }
}

module.exports = { checkTemplate, scoreWarning, sampleFacts, inWords }
