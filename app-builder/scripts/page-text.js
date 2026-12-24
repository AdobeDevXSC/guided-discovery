// The text a page can show: in its HTML, and in the strings of its scripts.
const { parseSync, traverse } = require('@babel/core')

const ATTRIBUTES = /\s(?:alt|title|aria-label|placeholder)="([^"]*)"/g
/** The text and the readable attributes of HTML, one piece per element. */
function htmlText (html) {
  const tags = /<\/?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi
  const inTags = (html.match(tags) || []).flatMap((tag) => [...tag.matchAll(ATTRIBUTES)].map((m) => m[1]))
  return [...html.replace(/<\/?(?:b|i|em|strong|span|a)\b[^>]*>/gi, '').split(tags), ...inTags]
}

// code for the other views, which someone alone never sees
const onlyOthers = (test) => /^\(?VIEW_PROFILE\s*!==?\s*['"]selfguided['"]/.test(test) || /^\(?EXPERT_MODE\b/.test(test)
const leaves = (code, node) => node && /^\{?\s*return\b/.test(code.slice(node.start, node.end))

function scriptText (code, unseen) {
  const found = []
  const named = (node) => node && unseen.includes((/^(?:window\.)?([\w$]+)/.exec(code.slice(node.start, node.end)) || [])[1])
  traverse(parseSync(code, { babelrc: false, configFile: false, sourceType: 'script' }), {
    'FunctionDeclaration|VariableDeclarator' (path) { if (named(path.node.id)) path.skip() },
    AssignmentExpression (path) { if (named(path.node.left)) path.skip() },
    CallExpression (path) { if (/^console\./.test(code.slice(path.node.start, path.node.end))) path.skip() },
    IfStatement (path) {
      const test = code.slice(path.node.test.start, path.node.test.end)
      if (test === '!EXPERT_MODE' && leaves(code, path.node.consequent)) path.getFunctionParent().stop()
      else if (onlyOthers(test) && !path.node.alternate) path.skip()
    },
    ObjectProperty (path) { if (!path.node.computed) path.skipKey('key') },
    StringLiteral (path) { found.push(path.node.value) },
    TemplateLiteral (path) { found.push(path.node.quasis.map((q) => q.value.cooked).join('…')) }
  })
  return found.filter((text) => /\s/.test(text.trim())).flatMap(htmlText)
}

/** `unseen`: names of functions and variables whose text is not looked at. */
function shownText (html, unseen = []) {
  const scripts = []
  const rest = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (all, attributes, code) => {
    if (code.trim() && !/type="(?!text\/javascript|module)/.test(attributes)) scripts.push(code)
    return ' '
  }).replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
  return [...htmlText(rest), ...scripts.flatMap((code) => scriptText(code, unseen))].filter((text) => text.trim())
}

module.exports = { shownText }
