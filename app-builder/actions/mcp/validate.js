// Checks tool arguments against a tool's inputSchema. It supports only the JSON Schema keywords below;
// checkSchema refuses a schema that uses any other, so a rule can't be declared and then silently not applied.
const { badChoice, fixedPart, shown, unknownAssessment } = require('./plain-refusals')

const TYPES = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  array: (v) => Array.isArray(v)
}
const KEYWORDS = {
  any: ['type', 'title', 'description', 'enum'],
  string: ['minLength', 'maxLength'],
  number: ['minimum', 'maximum'],
  integer: ['minimum', 'maximum'],
  boolean: [],
  object: ['properties', 'required', 'additionalProperties'],
  array: ['items', 'minItems', 'maxItems']
}
const LIMITS = ['minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems']
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)

/** Throws when a schema uses something validate doesn't check, or leaves the size of the input open. */
function checkSchema (schema, at = 'inputSchema') {
  const bad = (why) => { throw new Error(`${at}: ${why}`) }
  if (!TYPES.object(schema) || typeof schema.type !== 'string' || !has(TYPES, schema.type)) bad(`type must be one of ${Object.keys(TYPES).join(', ')}`)
  for (const k of Object.keys(schema)) {
    if (!KEYWORDS.any.includes(k) && !KEYWORDS[schema.type].includes(k)) bad(`"${k}" is not supported for type ${schema.type}`)
    if (LIMITS.includes(k) && !TYPES.number(schema[k])) bad(`${k} must be a number`)
  }
  if (has(schema, 'enum') && (!Array.isArray(schema.enum) || !schema.enum.length)) bad('enum must be a list of values')
  if (schema.type === 'string' && !schema.enum && !has(schema, 'maxLength')) bad('needs maxLength or enum')
  if (schema.type === 'array') {
    if (!has(schema, 'maxItems')) bad('needs maxItems')
    checkSchema(schema.items, `${at}.items`)
  }
  if (schema.type === 'object') {
    if (schema.additionalProperties !== false) bad('needs additionalProperties: false')
    const properties = schema.properties || {}
    const required = schema.required || []
    if (!Array.isArray(required) || !required.every((k) => has(properties, k))) bad('required must list declared properties')
    for (const [k, s] of Object.entries(properties)) checkSchema(s, `${at}.${k}`)
  }
}

/**
 * The problems with a value, as readable sentences; empty when it is valid. The people who read them aren't developers, so
 * what is often asked for but fixed gets a refusal in plain words.
 */
function validate (schema, value, at = '') {
  const name = at || 'The arguments'
  if (!TYPES[schema.type](value)) return [`${name} must be ${/^[aio]/.test(schema.type) ? 'an' : 'a'} ${schema.type}.`]
  if (schema.enum && !schema.enum.includes(value) && (at === 'assessment' || at === 'from') && value) return [unknownAssessment(value, schema.enum)]
  if (schema.enum && !schema.enum.includes(value)) return [badChoice(name, schema.enum) || `${name} must be one of: ${schema.enum.join(', ')}.`]
  const problems = []
  const size = (n, min, max, unit) => {
    if (min !== undefined && n < min) problems.push(`${name} must be at least ${min}${unit}.`)
    if (max !== undefined && n > max) problems.push(`${name} must be at most ${max}${unit}.`)
  }
  if (schema.type === 'string') size(value.length, schema.minLength, schema.maxLength, ' characters')
  if (schema.type === 'number' || schema.type === 'integer') size(value, schema.minimum, schema.maximum, '')
  if (schema.type === 'array') {
    size(value.length, schema.minItems, schema.maxItems, ' items')
    if (!problems.length) value.forEach((v, i) => problems.push(...validate(schema.items, v, `${at}[${i}]`)))
  }
  if (schema.type === 'object') {
    const path = (k) => (at ? `${at}.${k}` : k)
    const properties = schema.properties || {}
    for (const k of schema.required || []) if (!has(value, k)) problems.push(`${path(k)} is required.`)
    for (const k of Object.keys(value)) {
      if (has(properties, k)) problems.push(...validate(properties[k], value[k], path(k)))
      else problems.push(fixedPart(k) || `${path(shown(k.slice(0, 60)))} is not a known argument.`)
    }
  }
  return problems
}

module.exports = { checkSchema, validate }
