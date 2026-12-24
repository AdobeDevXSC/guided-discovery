// What to say when a tool gets something that can't be changed here, instead of the name of an unknown argument.
// Nothing is allowed because of this: validate() refuses the call either way.
const catalog = require('../lib/assessment-catalog')
const { inline } = require('./text')

const FIXED = [
  [/^(scores?|scoring|points?|weights?|weighting|capabilit(y|ies)|maturity|levels?)$/, 'Scoring can\'t be changed here.'],
  [/^(new)?(key|keys|id|questionid|questionkey|optionid|optionkey|optionkeys|sectionkey|assessmentkey)$/, 'Keys never change, because saved answers use them. The wording can be changed.'],
  [/^(new)?(type|display|answertype|questiontype)$/, 'The answer type of a saved question can\'t be changed. Retire the question and add a new one with the right type.']
]

/** The plain refusal for an argument a tool doesn't have, or undefined when its name says nothing about what was meant. */
const fixedPart = (name) => (FIXED.find(([words]) => words.test(name.slice(0, 60).toLowerCase().replace(/[_-]/g, ''))) || [])[1]

const shown = (text) => inline(text.slice(0, 64))

/** "There is no assessment called ...", with those that exist. `entries`: [[key, name]]. */
const noAssessment = (asked, entries) => `There is no assessment called "${shown(asked)}". There are: ${entries.map(([key, name]) => `${inline(name)} (${key})`).join(', ')}.`

/** `keys` are the assessment keys a tool takes. */
function unknownAssessment (asked, keys) {
  const names = new Map(catalog.all().flatMap((a) => [[a.id, a.fullName || a.name], ...(a.audiences || []).map((x) => [x.id, x.title || x.name])]))
  return noAssessment(asked, keys.map((key) => [key, names.get(key) || key]))
}

module.exports = { fixedPart, noAssessment, unknownAssessment, shown }
