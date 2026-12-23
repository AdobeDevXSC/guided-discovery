// Fills a wrap-up template with made-up text, without Claude, to show how it looks.
const template = require('../lib/template')
const { sampleFacts } = require('./template-check')

const FILL_MS = 2000

const words = (name) => String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()

/** One made-up value: a word the template's own hint offers in quotes where it does, otherwise "Sample <field>". */
function valueFor (name, hint, i) {
  const text = typeof hint === 'string' ? hint : ''
  const offered = [...text.matchAll(/"([^"]{1,40})"/g)].map((m) => m[1])
  if (offered.length) return offered[i % offered.length]
  if (/single digit/i.test(text)) return String((i % 5) + 1)
  return `Sample ${words(name)}${i ? ` ${i + 1}` : ''}`
}

/** The template's fields (template.skeleton) with made-up values. Lists get two items. */
function sampleData (shape, name = 'text', i = 0) {
  if (Array.isArray(shape)) return [0, 1].map((n) => sampleData(shape[0], name, n))
  if (shape && typeof shape === 'object') return Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, sampleData(v, k, i)]))
  return valueFor(name, shape, i)
}

/** Throws what template.render throws. */
const fillWithSamples = (text, assessment) =>
  template.render(text, sampleData(template.skeleton(text)), sampleFacts(assessment), { timeout: FILL_MS })

module.exports = { fillWithSamples }
