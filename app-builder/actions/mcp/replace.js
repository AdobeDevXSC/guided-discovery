// Small edits to a long text, so that it doesn't have to be sent again in full.
const { inline } = require('./text')

const EDITS_MAX = 50

const editsArgument = (max) => ({
  type: 'array',
  minItems: 1,
  maxItems: EDITS_MAX,
  description: 'Small changes, made in this order. Each `find` must be copied exactly from the saved text, with the same capitals, spaces and line breaks, and be in it exactly once: include a few words around the change when needed. `replace` takes its place; leave it empty to delete.',
  items: {
    type: 'object',
    properties: {
      find: { type: 'string', minLength: 1, maxLength: max, description: 'The exact text to change.' },
      replace: { type: 'string', maxLength: max, description: 'The new text.' }
    },
    required: ['find', 'replace'],
    additionalProperties: false
  }
})

const lines = (text) => String(text).replace(/\r\n/g, '\n')
const loose = (text) => text.toLowerCase().replace(/[‘’]/g, '\'').replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim()

function count (text, find) {
  let n = 0
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + 1)) n += 1
  return n
}

/** Makes the edits: { text, problems }. Without problems every edit was made exactly once. */
function applyEdits (text, edits) {
  let now = lines(text)
  const problems = []
  edits.forEach((e, i) => {
    const find = lines(e.find)
    const short = inline(find).slice(0, 80)
    const which = `Change ${i + 1} ("${short}${inline(find).length > 80 ? '…' : ''}")`
    const found = count(now, find)
    if (found === 1) {
      const at = now.indexOf(find)
      now = now.slice(0, at) + lines(e.replace) + now.slice(at + find.length)
    } else if (found > 1) {
      problems.push(`${which}: this text is there ${found} times, so it isn't clear which one to change. Include more of the words around it.`)
    } else if (loose(find) && loose(now).includes(loose(find))) {
      problems.push(`${which}: this text is there, but with different capitals, spaces, line breaks or quotation marks. Copy it exactly as it is saved.`)
    } else {
      problems.push(`${which}: this text isn't there. Read the saved text and copy the part to change exactly.`)
    }
  })
  return { text: now, problems }
}

module.exports = { applyEdits, editsArgument }
