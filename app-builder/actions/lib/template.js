// The wrap-up document template. Claude writes only the personalized content as JSON; this fills it into
// a fixed HTML template (Handlebars syntax), so a run produces a few thousand tokens instead of a whole
// document. Text from Claude is always HTML-escaped; raw ({{{ }}} / {{& }}) output is not allowed.
//
//   {{headline}}                       a field Claude fills in
//   {{#each priorities}}{{title}}{{/each}}   a list of objects (inside the block, fields are the item's)
//   {{#each steps}}{{this}}{{/each}}   a list of plain strings
//   {{computed.readinessPct}}          computed from the scoring rules; Claude is not asked for these
//   {{add @index 1}}                   helper: numbers from 1
//   {{#if (eq status "proposed")}}    helper: compare a field with a word (case-insensitive)
//   {{!-- field status: "existing" or "proposed" --}}   a hint shown to Claude for that field (not in the output)
const vm = require('vm')
const Handlebars = require('handlebars/dist/cjs/handlebars').create()

Handlebars.registerHelper('add', (a, b) => Number(a) + Number(b))
// {{#if (eq status "proposed")}}: case-insensitive comparison of a field with a word
Handlebars.registerHelper('eq', (a, b) => typeof b === 'string' && String(a == null ? '' : a).trim().toLowerCase() === b.toLowerCase())

const MAX_TEMPLATE = 400000
const MAX_DEPTH = 10 // blocks inside blocks; each {{#each}} multiplies the work of the ones in it
const MAX_OUTPUT = 10000000 // characters
const FILL_MS = 10000

// Names that lead to the object every other object is based on: never a field.
const UNSAFE = new Set(['__proto__', 'prototype', 'constructor'])
const isUnsafe = (parts) => parts.some((p) => UNSAFE.has(p))
const isObject = (v) => typeof v === 'object' && v !== null
const HINT_COMMENT = /^\s*field\s+([\w.]+)\s*:\s*([\s\S]+?)\s*$/

// Runs fn, which can't be stopped from the outside while it loops, and throws `message` when it takes longer than ms.
// (vm is built into Node, so unlike a worker's file it is still there when the action is bundled.)
function within (ms, message, fn) {
  try {
    return vm.runInNewContext('fn()', { fn }, { timeout: ms })
  } catch (e) {
    if (e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new Error(message)
    throw e
  }
}

// What the blocks of the template being filled have produced so far (filling is synchronous, so there is only ever one).
let produced = 0
const counted = (fn) => typeof fn !== 'function' ? fn : (...args) => {
  const out = fn(...args)
  produced += String(out).length
  if (produced > MAX_OUTPUT) throw new Error('the filled template is too large')
  return out
}
for (const name of ['each', 'with', 'if', 'unless', 'blockHelperMissing']) {
  const helper = Handlebars.helpers[name]
  Handlebars.registerHelper(name, function (...args) {
    const options = args.pop()
    return helper.call(this, ...args, { ...options, fn: counted(options.fn), inverse: counted(options.inverse) })
  })
}

const RULES = /^(blocks can be at most|the names __proto__|raw output|partials, lookup and log)/

const RAW_OUTPUT = 'raw output ({{{ }} or {{& }}) is not allowed; use {{field}}'
const BANNED_HELPERS = new Set(['lookup', 'log'])
// The name Handlebars looks a helper up by: the first part of the path, or a literal such as "log" itself.
const calledName = ({ type, path }) => /^(MustacheStatement|BlockStatement|SubExpression)$/.test(type) ? (path.parts ? path.parts[0] : String(path.original)) : null

// Refuses raw output, partials, decorators and the helpers lookup and log anywhere in the parsed template.
function checkAllowed (node) {
  if (!isObject(node)) return
  if (/^(Partial|Decorator)/.test(node.type) || BANNED_HELPERS.has(calledName(node))) throw new Error('partials, lookup and log are not supported')
  if (node.escaped === false) throw new Error(RAW_OUTPUT)
  Object.values(node).forEach(checkAllowed)
}

// Refuses unsafe names and too much nesting anywhere in the parsed template.
function checkTree (ast) {
  const paths = (node, depth) => {
    if (!node) return
    if (depth > MAX_DEPTH) throw new Error(`blocks can be at most ${MAX_DEPTH} levels deep`)
    if (node.type === 'PathExpression' && isUnsafe(node.parts)) throw new Error('the names __proto__, prototype and constructor cannot be used')
    if (node.type === 'SubExpression') expression(node, depth + 1)
  }
  const expression = (node, depth) => {
    paths(node.path, depth)
    for (const param of node.params || []) paths(param, depth)
    for (const pair of (node.hash && node.hash.pairs) || []) paths(pair.value, depth)
  }
  const walk = (program, depth) => {
    if (!program) return
    if (depth > MAX_DEPTH) throw new Error(`blocks can be at most ${MAX_DEPTH} levels deep`)
    for (const st of program.body) {
      if (st.type === 'CommentStatement') {
        const hint = String(st.value).match(HINT_COMMENT)
        if (hint && isUnsafe(hint[1].split('.'))) throw new Error('the names __proto__, prototype and constructor cannot be used')
      } else if (st.type === 'MustacheStatement' || st.type === 'BlockStatement') {
        expression(st, 0)
        walk(st.program, depth + 1)
        // {{else if}} is written as a chain, not as nesting
        walk(st.inverse, st.inverse && st.inverse.chained ? depth : depth + 1)
      }
    }
  }
  walk(ast, 0)
}

/** Throws an Error with a short message when the template cannot be used. */
function check (text) {
  return parse(text, true)
}

// strict: also the rules for names and nesting, for a template being saved. One saved before those existed is still read,
// without what is unsafe in it. What checkAllowed refuses is never read.
function parse (text, strict) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('required')
  if (text.length > MAX_TEMPLATE) throw new Error(`at most ${MAX_TEMPLATE.toLocaleString('en-US')} characters`)
  if (text.includes('{{{{')) throw new Error(RAW_OUTPUT) // a raw block, which looks like any other block once parsed
  let ast
  try {
    ast = Handlebars.parse(text)
    checkAllowed(ast)
    if (strict) checkTree(ast)
    within(FILL_MS, 'it has too many blocks', () => Handlebars.precompile(text))
  } catch (e) {
    if (RULES.test(e.message)) throw e
    if (e instanceof RangeError) throw new Error(`blocks can be at most ${MAX_DEPTH} levels deep`)
    throw new Error(`template error: ${String(e.message).split('\n')[0].slice(0, 200)}`)
  }
  return ast
}

const HINT = (path) => `<${path[path.length - 1]}>`

function setPath (obj, parts) {
  let cur = obj
  parts.forEach((p, i) => {
    if (i === parts.length - 1) { if (!Object.hasOwn(cur, p)) cur[p] = HINT(parts); return }
    cur = inside(cur, p)
  })
}

// The object in obj under its own name `p`, made when there is none.
function inside (obj, p) {
  if (!Object.hasOwn(obj, p) || !isObject(obj[p])) obj[p] = {}
  return obj[p]
}

/** The JSON shape Claude is asked for: the fields the template uses, minus computed.* */
function skeleton (text, notes = []) {
  const ast = parse(text, false)
  const root = {}
  const hints = []
  const addPath = (obj, p) => {
    if (p && p.type === 'SubExpression') { (p.params || []).forEach((q) => addPath(obj, q)); return }
    if (!p || p.type !== 'PathExpression' || p.data || p.depth > 0 || p.original === 'this') return
    if (p.parts[0] === 'computed' || isUnsafe(p.parts)) return
    setPath(obj, p.parts)
  }
  const walk = (program, obj) => {
    if (!program) return
    for (const st of program.body) {
      if (st.type === 'CommentStatement') {
        const m = String(st.value).match(HINT_COMMENT)
        if (m && !isUnsafe(m[1].split('.'))) hints.push({ obj, parts: m[1].split('.'), text: m[2].replace(/\s+/g, ' ') })
      } else if (st.type === 'MustacheStatement') {
        if (!st.params.length && !(st.hash && st.hash.pairs && st.hash.pairs.length)) addPath(obj, st.path) // with params, the path is a helper name
        st.params.forEach((p) => addPath(obj, p))
      } else if (st.type === 'BlockStatement') {
        const name = st.path.original
        const param = st.params[0]
        if (param && param.type === 'PathExpression' && isUnsafe(param.parts)) {
          if (name !== 'each' && name !== 'with') walk(st.program, obj)
          walk(st.inverse, obj)
        } else if (name === 'each' && param && param.type === 'PathExpression' && !param.data && param.depth === 0 && param.parts[0] !== 'computed') {
          let owner = obj
          param.parts.slice(0, -1).forEach((p) => { owner = inside(owner, p) })
          const last = param.parts[param.parts.length - 1]
          const item = {}
          walk(st.program, item)
          // an item with no fields of its own ({{this}}) is a plain string
          owner[last] = [Object.keys(item).length ? item : HINT(param.parts)]
        } else if (name === 'with' && param && param.type === 'PathExpression' && param.parts[0] !== 'computed') {
          setPath(obj, param.parts)
          let inner = obj
          param.parts.forEach((p) => { inner = inside(inner, p) })
          walk(st.program, inner)
        } else {
          addPath(obj, param)
          walk(st.program, obj)
          walk(st.inverse, obj)
        }
      }
    }
  }
  walk(ast, root)
  // hints replace the generic <name> placeholder of a plain field
  for (const h of hints) {
    let cur = h.obj
    let applied = false
    h.parts.forEach((p, i) => {
      if (Array.isArray(cur)) cur = cur[0] // inside a list: the hint is for its items
      if (!isObject(cur)) return
      if (!Object.hasOwn(cur, p)) { cur = undefined; return }
      if (i === h.parts.length - 1) {
        if (typeof cur[p] === 'string') { cur[p] = h.text; applied = true } else if (Array.isArray(cur[p]) && typeof cur[p][0] === 'string') { cur[p] = [h.text]; applied = true }
      } else cur = cur[p]
    })
    // a hint for a list or an object (how many items, what they are) goes into the notes
    if (!applied) notes.push(`${h.parts.join('.')}: ${h.text}`)
  }
  return root
}

/**
 * Fills the template: Claude's fields plus the computed facts (which cannot be overridden). Throws when that takes longer
 * than `timeout` milliseconds or the result gets far larger than any document.
 */
function render (text, data, computed, { timeout = FILL_MS } = {}) {
  parse(text, false)
  const context = Object.assign({}, data && typeof data === 'object' ? data : {}, { computed: computed || {} })
  produced = 0
  return within(timeout, 'the template takes too long to fill', () => Handlebars.compile(text, { strict: false })(context))
}

/** Claude's reply as an object: plain JSON, or JSON inside a code fence or after a sentence. */
function extractJson (reply) {
  let t = String(reply || '').trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) t = fence[1].trim()
  const a = t.indexOf('{')
  const b = t.lastIndexOf('}')
  if (a < 0 || b <= a) throw new Error('the reply is not a JSON object')
  let obj
  try { obj = JSON.parse(t.slice(a, b + 1)) } catch (e) { throw new Error('the reply is not valid JSON') }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('the reply is not a JSON object')
  return obj
}

/** What to add to the skill's system prompt so Claude answers with the JSON the template needs. `scored`: whether there is a score. */
function outputInstructions (text, { scored = true } = {}) {
  const notes = []
  const shape = skeleton(text, notes)
  return '\n\n## Output format\n' +
    'These rules replace any earlier instruction about the output format or the document structure.\n' +
    'Do not write the finished document. Reply with ONE JSON object and nothing else: no code fences, no commentary. ' +
    'A template places your text into the finished document, so every value is plain text (no HTML or Markdown), ' +
    'and a list holds as many items as the content needs. Use exactly these fields:\n\n' +
    JSON.stringify(shape, null, 2) +
    (notes.length ? '\n\nNotes on the fields:\n' + notes.map((n) => `- ${n}`).join('\n') : '') +
    `\n\nFacts such as the company name${scored ? ', readiness score, matched capabilities and recommended engagement' : ', the name of the assessment and the date'} are filled in for you; do not include them.`
}

module.exports = { check, skeleton, render, extractJson, outputInstructions, MAX_TEMPLATE }
