// Just enough of a browser to run the built pages' own scripts in a test: a tree of elements, HTML in and out, the
// selectors the pages use, and events. There is no layout, no CSS and no loading of anything.
const vm = require('vm')
const { decodeHTML } = require('entities')

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
const RAW = new Set(['script', 'style', 'textarea', 'title'])
const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const camel = (s) => s.replace(/-(\w)/g, (m, c) => c.toUpperCase())
const kebab = (s) => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())

class Node {
  constructor (doc) { this.ownerDocument = doc; this.parentNode = null; this.childNodes = []; this.listeners = {} }
  get parentElement () { return this.parentNode instanceof Element ? this.parentNode : null }
  get firstChild () { return this.childNodes[0] || null }
  get lastChild () { return this.childNodes.at(-1) || null }
  get children () { return this.childNodes.filter((n) => n instanceof Element) }
  get firstElementChild () { return this.children[0] || null }
  get lastElementChild () { return this.children.at(-1) || null }
  get childElementCount () { return this.children.length }
  get isConnected () { return this.ownerDocument.contains(this) }
  beside (step) { const all = this.parentNode ? this.parentNode.childNodes : []; return all[all.indexOf(this) + step] || null }
  get nextSibling () { return this.beside(1) }
  get previousSibling () { return this.beside(-1) }
  get nextElementSibling () { let n = this.nextSibling; while (n && !(n instanceof Element)) n = n.nextSibling; return n }
  get previousElementSibling () { let n = this.previousSibling; while (n && !(n instanceof Element)) n = n.previousSibling; return n }
  get textContent () { return this.childNodes.filter((n) => !(n instanceof Comment)).map((n) => n.textContent).join('') }
  set textContent (v) { this.replaceChildren(...(v == null || v === '' ? [] : [String(v)])) }
  get innerText () { return this.textContent }
  set innerText (v) { this.textContent = v }
  insertAt (index, nodes) {
    const list = nodes.flatMap((n) => n instanceof Fragment ? [...n.childNodes] : [n instanceof Node ? n : new Text(this.ownerDocument, String(n))])
    const next = this.childNodes[index]
    for (const n of list) n.remove()
    const at = next && !list.includes(next) ? this.childNodes.indexOf(next) : Math.min(index, this.childNodes.length)
    this.childNodes.splice(at, 0, ...list)
    for (const n of list) n.parentNode = this
  }
  append (...nodes) { this.insertAt(this.childNodes.length, nodes) }
  prepend (...nodes) { this.insertAt(0, nodes) }
  appendChild (n) { this.append(n); return n }
  insertBefore (n, ref) { if (n !== ref) this.insertAt(ref ? this.childNodes.indexOf(ref) : this.childNodes.length, [n]); return n }
  removeChild (n) { n.remove(); return n }
  replaceChildren (...nodes) { for (const n of [...this.childNodes]) n.remove(); this.append(...nodes) }
  before (...nodes) { this.parentNode.insertAt(this.parentNode.childNodes.indexOf(this), nodes) }
  after (...nodes) { this.parentNode.insertAt(this.parentNode.childNodes.indexOf(this) + 1, nodes) }
  replaceWith (...nodes) { this.before(...nodes); if (!nodes.includes(this)) this.remove() }
  remove () { if (this.parentNode) this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1); this.parentNode = null }
  contains (n) { for (; n; n = n.parentNode) if (n === this) return true; return false }
  * walk () { for (const c of this.childNodes) if (c instanceof Element) { yield c; yield * c.walk() } }
  querySelectorAll (selector) { const test = compile(selector); return [...this.walk()].filter((e) => test(e, this)) }
  querySelector (selector) { const test = compile(selector); for (const e of this.walk()) if (test(e, this)) return e; return null }
  getElementsByTagName (tag) { return this.querySelectorAll(tag) }
  getElementsByClassName (name) { return this.querySelectorAll('.' + name) }
  addEventListener (type, fn) { (this.listeners[type] ||= []).push(fn) }
  removeEventListener (type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn) }
  dispatchEvent (event) {
    event.target ||= this
    for (let n = this; n && !event.stopped; n = event.bubbles === false ? null : n.parentNode) {
      const inline = n instanceof Element && n.getAttribute('on' + event.type)
      if (inline) vm.runInContext(`(function(event){${inline}\n})`, this.ownerDocument.context).call(n, event)
      for (const fn of n.listeners[event.type] || []) fn.call(n, event)
    }
    return true
  }
}
class Text extends Node {
  constructor (doc, data) { super(doc); this.data = data; this.nodeType = 3 }
  get textContent () { return this.data }
  set textContent (v) { this.data = String(v) }
  get nodeValue () { return this.data }
  set nodeValue (v) { this.data = String(v) }
  cloneNode () { return new Text(this.ownerDocument, this.data) }
  get outerHTML () { return this.parentNode && ['script', 'style'].includes(this.parentNode.localName) ? this.data : escapeText(this.data) }
}
class Comment extends Text { get outerHTML () { return `<!--${this.data}-->` } }
class Fragment extends Node {
  get innerHTML () { return this.childNodes.map((n) => n.outerHTML).join('') }
  set innerHTML (html) { this.replaceChildren(); parse(this.ownerDocument, String(html), this) }
  cloneNode (deep) { const f = new Fragment(this.ownerDocument); if (deep) f.append(...this.childNodes.map((n) => n.cloneNode(true))); return f }
}

const styleOf = (element) => {
  const read = () => Object.fromEntries((element.getAttribute('style') || '').split(';').map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]).filter(([k]) => k))
  const write = (o) => element.setAttribute('style', Object.entries(o).filter(([, v]) => v !== '').map(([k, v]) => `${k}:${v}`).join(';'))
  const own = {
    setProperty: (k, v) => write({ ...read(), [k]: String(v) }),
    getPropertyValue: (k) => read()[k] || '',
    removeProperty: (k) => write({ ...read(), [k]: '' })
  }
  return new Proxy({}, {
    get: (t, k) => own[k] || (k === 'cssText' ? element.getAttribute('style') || '' : read()[kebab(String(k))] || ''),
    set: (t, k, v) => { if (k === 'cssText') element.setAttribute('style', v); else own.setProperty(kebab(k), v == null ? '' : v); return true }
  })
}

class Element extends Node {
  constructor (doc, tag) { super(doc); this.localName = tag; this.tagName = tag.toUpperCase(); this.nodeType = 1; this.attrs = new Map(); this.style = styleOf(this) }
  getAttribute (k) { return this.attrs.has(k) ? this.attrs.get(k) : null }
  setAttribute (k, v) { this.attrs.set(k, String(v)) }
  setAttributeNS (ns, k, v) { this.setAttribute(k, v) }
  removeAttribute (k) { this.attrs.delete(k) }
  hasAttribute (k) { return this.attrs.has(k) }
  toggleAttribute (k, on = !this.attrs.has(k)) { if (on) this.attrs.set(k, ''); else this.attrs.delete(k); return on }
  get attributes () { return [...this.attrs].map(([name, value]) => ({ name, value })) }
  get classList () {
    const read = () => this.className.split(/\s+/).filter(Boolean)
    const write = (list) => { this.className = [...new Set(list)].join(' ') }
    return {
      contains: (c) => read().includes(c),
      add: (...c) => write([...read(), ...c]),
      remove: (...c) => write(read().filter((x) => !c.includes(x))),
      toggle: (c, on = !read().includes(c)) => { write(on ? [...read(), c] : read().filter((x) => x !== c)); return on },
      replace: (a, b) => write(read().map((x) => x === a ? b : x)),
      [Symbol.iterator]: () => read()[Symbol.iterator]()
    }
  }
  get dataset () {
    return new Proxy({}, {
      get: (t, k) => typeof k === 'string' ? this.attrs.get('data-' + kebab(k)) : undefined,
      set: (t, k, v) => { this.setAttribute('data-' + kebab(k), v); return true },
      has: (t, k) => this.attrs.has('data-' + kebab(k)),
      deleteProperty: (t, k) => { this.removeAttribute('data-' + kebab(k)); return true },
      ownKeys: () => [...this.attrs.keys()].filter((k) => k.startsWith('data-')).map((k) => camel(k.slice(5))),
      getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true })
    })
  }
  get content () { if (!this.inner) { this.inner = new Fragment(this.ownerDocument); this.inner.append(...this.childNodes) } return this.inner }
  get innerHTML () { return (this.inner || this).childNodes.map((n) => n.outerHTML).join('') }
  set innerHTML (html) { this.replaceChildren(); this.inner = null; parse(this.ownerDocument, String(html), this) }
  get outerHTML () {
    const attrs = [...this.attrs].map(([k, v]) => ` ${k}="${v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('')
    return `<${this.localName}${attrs}>${VOID.has(this.localName) ? '' : `${this.innerHTML}</${this.localName}>`}`
  }
  set outerHTML (html) { const f = new Fragment(this.ownerDocument); f.innerHTML = html; this.replaceWith(f) }
  insertAdjacentHTML (where, html) { const f = new Fragment(this.ownerDocument); f.innerHTML = html; this.insertAdjacentElement(where, f) }
  insertAdjacentElement (where, n) { ({ beforebegin: () => this.before(n), afterbegin: () => this.prepend(n), beforeend: () => this.append(n), afterend: () => this.after(n) })[where](); return n }
  matches (selector) { return compile(selector)(this) }
  closest (selector) { const test = compile(selector); for (let n = this; n instanceof Element; n = n.parentNode) if (test(n)) return n; return null }
  cloneNode (deep) {
    const copy = new Element(this.ownerDocument, this.localName)
    for (const [k, v] of this.attrs) copy.attrs.set(k, v)
    if (deep) copy.append(...this.childNodes.map((n) => n.cloneNode(true)))
    return copy
  }
  get options () { return this.querySelectorAll('option') }
  get text () { return this.textContent.trim() }
  get selectedOptions () { return this.options.filter((o) => o.value === this.value) }
  get selectedIndex () { return this.options.findIndex((o) => o.value === this.value) }
  set selectedIndex (i) { this.value = (this.options[i] || {}).value || '' }
  get value () {
    if (this.current !== undefined) return this.current
    if (this.localName === 'select') { const o = this.options.find((x) => x.hasAttribute('selected')) || this.options[0]; return o ? o.value : '' }
    if (this.localName === 'textarea') return this.textContent
    return this.getAttribute('value') ?? (this.localName === 'option' ? this.textContent : '')
  }
  set value (v) { this.current = String(v ?? '') }
  get checked () { return this.on ?? this.hasAttribute('checked') }
  set checked (v) { this.on = !!v }
  click () { if (!this.disabled) this.dispatchEvent(makeEvent('click')) }
  focus () { this.ownerDocument.activeElement = this }
  blur () { this.ownerDocument.activeElement = this.ownerDocument.body }
  getBoundingClientRect () { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 } }
}
for (const name of ['id', 'className', 'type', 'name', 'href', 'title', 'placeholder', 'htmlFor', 'src', 'role', 'tabIndex', 'maxLength', 'rows', 'download', 'rel', 'target', 'lang', 'onclick', 'oninput', 'onchange']) {
  const attr = { className: 'class', htmlFor: 'for' }[name] || name.toLowerCase()
  Object.defineProperty(Element.prototype, name, {
    get () { return this.handlers?.[name] ?? this.getAttribute(attr) ?? '' },
    set (v) {
      if (typeof v !== 'function') return this.setAttribute(attr, v ?? '')
      this.handlers = { ...this.handlers, [name]: v }
      this.addEventListener(name.slice(2), (e) => this.handlers[name] === v && v.call(this, e))
    }
  })
}
for (const name of ['disabled', 'hidden', 'readOnly', 'selected', 'open', 'required']) {
  Object.defineProperty(Element.prototype, name, { get () { return this.hasAttribute(name.toLowerCase()) }, set (v) { this.toggleAttribute(name.toLowerCase(), !!v) } })
}
for (const name of ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight', 'scrollTop', 'scrollLeft', 'offsetTop', 'offsetLeft']) Element.prototype[name] = 0
for (const name of ['scrollIntoView', 'scrollTo', 'select', 'setPointerCapture', 'releasePointerCapture', 'setSelectionRange']) Element.prototype[name] = () => {}

const PART = /([#.])([\w-]+)|\[([\w-]+)(?:([\^$*~]?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]|:not\(((?:[^()"']|"[^"]*"|'[^']*')*)\)|:([\w-]+)(?:\(([^)]*)\))?|(\*|[\w-]+)/y
const compiled = new Map()
function compile (selector) {
  if (!compiled.has(selector)) compiled.set(selector, compileNew(selector))
  return compiled.get(selector)
}
function compileNew (selector) {
  const groups = [[]]
  let i = 0
  const s = selector.trim()
  let joined = ' '
  while (i < s.length) {
    const gap = /\s*([>+~,])\s*|\s+/y
    gap.lastIndex = i
    const g = gap.exec(s)
    if (g) { i = gap.lastIndex; joined = g[1] || ' '; if (joined === ',') { groups.push([]); joined = ' ' } continue }
    const tests = []
    for (;;) {
      PART.lastIndex = i
      const m = PART.exec(s)
      if (!m) break
      i = PART.lastIndex
      tests.push(partTest(m))
    }
    if (!tests.length) throw new Error(`mini-dom: selector not supported: ${selector}`)
    groups.at(-1).push({ joined, test: (e, scope) => tests.every((t) => t(e, scope)) })
    joined = ' '
  }
  const upTo = (e, steps, at, scope) => {
    if (!(e instanceof Element) || !steps[at].test(e, scope)) return false
    if (!at) return steps[0].joined !== '>' || e.parentNode === scope
    const how = steps[at].joined
    if (how === '>') return upTo(e.parentNode, steps, at - 1, scope) || (e.parentNode === scope && at === 1 && steps[0].test(scope, scope))
    if (how === '+') return upTo(e.previousElementSibling, steps, at - 1, scope)
    for (let n = how === '~' ? e.previousElementSibling : e.parentNode; n; n = how === '~' ? n.previousElementSibling : n.parentNode) if (upTo(n, steps, at - 1, scope)) return true
    return false
  }
  return (e, scope) => groups.some((steps) => upTo(e, steps, steps.length - 1, scope))
}
function partTest ([whole, mark, name, attr, op, a, b, c, not, pseudo, , tag]) {
  if (mark === '#') return (e) => e.getAttribute('id') === name
  if (mark === '.') return (e) => e.classList.contains(name)
  if (attr) {
    const want = a ?? b ?? c
    const ok = { '=': (v) => v === want, '^=': (v) => v.startsWith(want), '$=': (v) => v.endsWith(want), '*=': (v) => v.includes(want), '~=': (v) => v.split(/\s+/).includes(want) }[op] || (() => true)
    return (e) => e.hasAttribute(attr) && ok(e.getAttribute(attr))
  }
  if (not !== undefined) { const test = compile(not); return (e, scope) => !test(e, scope) }
  if (tag) return (e) => tag === '*' || e.localName.toLowerCase() === tag.toLowerCase()
  const known = {
    scope: (e, scope) => e === scope,
    checked: (e) => e.checked || (e.localName === 'option' && e.parentNode.value === e.value),
    disabled: (e) => e.disabled,
    empty: (e) => !e.childNodes.length,
    'first-child': (e) => !e.previousElementSibling,
    'last-child': (e) => !e.nextElementSibling,
    'first-of-type': (e) => e.parentNode.children.find((x) => x.localName === e.localName) === e,
    'last-of-type': (e) => e.parentNode.children.findLast((x) => x.localName === e.localName) === e
  }[pseudo]
  if (!known) throw new Error(`mini-dom: selector not supported: ${whole}`)
  return known
}

const TOKEN = /<!--([\s\S]*?)-->|<!doctype[^>]*>|<\/([\w:-]+)\s*>|<([a-zA-Z][\w:-]*)((?:\s+|\/(?!>)|[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/gi
const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
function parse (doc, html, root) {
  let into = root
  let last = 0
  const text = (to) => { if (to > last) into.append(new Text(doc, decodeHTML(html.slice(last, to)))) }
  TOKEN.lastIndex = 0
  for (let m; (m = TOKEN.exec(html));) {
    const next = TOKEN.lastIndex
    text(m.index)
    last = next
    if (m[1] !== undefined) into.append(new Comment(doc, m[1]))
    else if (m[2]) {
      let n = into
      while (n !== root && n.localName !== m[2].toLowerCase()) n = n.parentNode
      if (n !== root) into = n.parentNode
    } else if (m[3]) {
      const tag = m[3].toLowerCase()
      if (into !== root && ((tag === 'li' && into.localName === 'li') || (tag === 'option' && into.localName === 'option') || (into.localName === 'p' && /^(p|div|ul|ol|section|h\d)$/.test(tag)))) into = into.parentNode
      const e = new Element(doc, tag)
      for (const [, k, x, y, z] of m[4].matchAll(ATTR)) if (!e.attrs.has(k.toLowerCase())) e.attrs.set(k.toLowerCase(), decodeHTML(x ?? y ?? z ?? ''))
      into.append(e)
      if (RAW.has(tag)) {
        const end = html.toLowerCase().indexOf(`</${tag}`, next)
        const raw = html.slice(next, end < 0 ? html.length : end)
        if (raw) e.append(new Text(doc, tag === 'textarea' || tag === 'title' ? decodeHTML(raw) : raw))
        last = TOKEN.lastIndex = end < 0 ? html.length : html.indexOf('>', end) + 1
      } else if (!VOID.has(tag) && !m[5]) into = e
    }
  }
  text(html.length)
}

const makeEvent = (type, more = {}) => ({
  type,
  bubbles: true,
  preventDefault () { this.defaultPrevented = true },
  stopPropagation () { this.stopped = true },
  stopImmediatePropagation () { this.stopped = true },
  ...more
})
const storage = (data = {}) => ({ data, getItem: (k) => k in data ? data[k] : null, setItem: (k, v) => { data[k] = String(v) }, removeItem: (k) => { delete data[k] } })

/** Opens a page and runs its scripts. `run(code)` runs more code in the page, `errors` has what the page logged as an error. */
function openPage (html, { url = 'https://pages.example/page.html', fetch, localStorage = {} } = {}) {
  const doc = new Fragment(null)
  doc.ownerDocument = doc
  const errors = []
  const timers = []
  const location = new URL(url)
  const window = {
    document: doc,
    location: { ...Object.fromEntries(['href', 'search', 'hash', 'hostname', 'host', 'origin', 'pathname', 'protocol'].map((k) => [k, location[k]])), reload () {}, assign () {}, replace () {} },
    history: { state: null, pushState (s) { this.state = s }, replaceState (s) { this.state = s }, back () {} },
    navigator: { userAgent: 'mini-dom', clipboard: { writeText: async (t) => { window.copied = t } }, mediaDevices: {} },
    localStorage: storage(localStorage),
    sessionStorage: storage(),
    console: { ...console, log () {}, info () {}, warn () {}, error: (...a) => errors.push(a.map((x) => x && x.stack ? x.stack : String(x)).join(' ')) },
    // nothing runs on its own: a test decides when with `tick`
    setTimeout: (fn, ms, ...a) => timers.push({ fn: () => fn(...a), ms }),
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null },
    setInterval: () => 0,
    clearInterval () {},
    requestAnimationFrame: (fn) => timers.push({ fn: () => fn(0), ms: 0 }),
    cancelAnimationFrame () {},
    getComputedStyle: (e) => e.style,
    matchMedia: () => ({ matches: false, addEventListener () {}, addListener () {} }),
    scrollTo () {},
    print () {},
    alert () {},
    confirm: () => true,
    open: () => null,
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    MutationObserver: class { observe () {} disconnect () {} },
    ResizeObserver: class { observe () {} disconnect () {} },
    IntersectionObserver: class { observe () {} disconnect () {} },
    Event: function (type, o) { return makeEvent(type, o) },
    CustomEvent: function (type, o) { return makeEvent(type, o) },
    Node, Element, HTMLElement: Element, Blob, URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, AbortSignal, structuredClone, fetch, TypeError,
    crypto: globalThis.crypto
  }
  const bus = new Fragment(doc)
  for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) window[k] = bus[k].bind(bus)
  Object.assign(window, { window, self: window, top: window, parent: window })
  doc.context = vm.createContext(window)
  Object.assign(doc, {
    defaultView: window,
    readyState: 'loading',
    visibilityState: 'visible',
    cookie: '',
    createElement: (t) => new Element(doc, t.toLowerCase()),
    createElementNS: (ns, t) => new Element(doc, t),
    createTextNode: (t) => new Text(doc, String(t)),
    createDocumentFragment: () => new Fragment(doc),
    getElementById: (id) => { for (const e of doc.walk()) if (e.attrs.get('id') === String(id)) return e; return null },
    execCommand: () => true,
    write () {},
    open () {},
    close () {}
  })
  for (const [name, find] of [['documentElement', 'html'], ['head', 'head'], ['body', 'body']]) Object.defineProperty(doc, name, { get: () => doc.querySelector(find) })
  Object.defineProperty(doc, 'title', { get: () => (doc.querySelector('title') || {}).textContent || '', set () {} })
  parse(doc, html, doc)
  doc.activeElement = doc.body
  const run = (code) => vm.runInContext(code, doc.context)
  for (const s of doc.querySelectorAll('script')) if (!s.getAttribute('src') && /^$|javascript/.test(s.type)) { try { run(s.textContent) } catch (e) { errors.push(e.stack) } }
  doc.readyState = 'complete'
  for (const target of [doc, window]) for (const type of ['DOMContentLoaded', 'load']) target.dispatchEvent(makeEvent(type))
  const tick = async () => {
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      const due = timers.filter((t) => t.fn && t.ms <= 1000).map((t) => { const { fn } = t; t.fn = null; return fn })
      for (const fn of due) fn()
    }
  }
  return { document: doc, window, run, errors, tick }
}

module.exports = { openPage }
