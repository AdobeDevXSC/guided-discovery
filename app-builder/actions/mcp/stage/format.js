// What the Stage and Production servers of one org say to each other (export.js answers on Stage, client.js asks on
// Production), and which parts of an assessment can be copied. The two can run different versions of this code, so every
// request and reply carries FORMAT, and a different number is refused. Raise it when the shape or the meaning changes.
//
//   request   { format, code, item?: { kind, key } }. code: see code.js
//   reply     { format, sharing, assessments: [{ id, name, offline }], unpublished: [name], items: [item] }, or
//             { format, sharing, item: { ...item, content, names? } } when one was asked for
//   item      { kind, key, none, hash, updatedAt, by, draft: null | { by, at } }. none: nothing published of its own. When
//             the shared skill or template is used instead, that is said nowhere as content, so it can't become a copy.
//   refusal   { error: 'format' | 'invalid_code' | 'expired_code' | 'no_access' | … }
const catalog = require('../../lib/assessment-catalog')
const { hashOf } = require('../../lib/versions')
const { ID_RE } = require('../../lib/questions')
const { MAX_QUESTIONS } = require('../../lib/versions-questions')
const { ASSESSMENTS, ADMIN_ASSESSMENT_IDS, enabled, titleOf } = require('../content')

const FORMAT = 2
const PATH = '/export'
const MAX_REPLY_BYTES = 950000 // an action can return at most 1 MB
const KINDS = ['questions', 'skill', 'template', 'prompt', 'assessment']
const SHARED_CONTENT = 'shared_content' // no key of an assessment has an underscore

/* ---- parts ---- */

const partsOfAdded = (id) => {
  const key = `${id}-facilitator-led`
  return [{ part: 'name_and_texts', kind: 'assessment', key: id }, ...['questions', 'skill', 'template'].map((kind) => ({ part: kind, kind, key }))]
}

/** The assessments that are part of the app, each with the parts it has, and what several of them share. */
function fixedGroups () {
  const shared = { id: SHARED_CONTENT, title: 'What several assessments share', parts: ['prompt', 'skill', 'template'].map((kind) => ({ part: kind, kind, key: '' })) }
  const groups = enabled()
    ? ASSESSMENTS.map((a) => ({
      id: a.id,
      title: `${a.name} assessment`,
      parts: [
        { part: 'questions', kind: 'questions', key: a.questions },
        ...['skill', 'template'].flatMap((kind) => a.audiences.map(({ id, type }) => ({ part: a.audiences.length > 1 ? `${kind}_${type.replace(/-/g, '_')}` : kind, kind, key: id })))
      ]
    }))
    : ADMIN_ASSESSMENT_IDS.map((id) => ({ id, title: titleOf(id), parts: ['questions', 'skill', 'template'].map((kind) => ({ part: kind, kind, key: id })) }))
  return [...groups, shared]
}
const addedGroup = ({ id, name }) => ({ id, title: `${name} assessment`, added: true, parts: partsOfAdded(id) })

/* ---- hashes ---- */

/** Content as it is compared. The key of the saved prompt isn't part of it: each environment gave it its own. */
const comparable = (kind, content) => (kind === 'prompt' && content ? { name: content.name, text: content.text } : content)
const hashFor = (kind, content) => hashOf(comparable(kind, content))

/* ---- checking a reply ---- */

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isText = (v, max) => typeof v === 'string' && v.length <= max
const isList = (v, max, check) => Array.isArray(v) && v.length <= max && v.every(check)
const isKey = (v) => v === '' || (isText(v, 100) && /^[a-z0-9-]+$/.test(v))
const HASH = /^[0-9a-f]{64}$/
const isWho = (v) => isText(v, 320)
const isWhen = (v) => v === '' || (isText(v, 40) && !isNaN(new Date(v)))
const isId = (v) => isText(v, 200) && ID_RE.test(v)
const isOrder = (v) => v === undefined || (Number.isInteger(v) && Math.abs(v) < 1e9)

const isQuestion = (q) => isObject(q) && isId(q.questionId) && isId(q.section) && isText(q.title, 5000) && isText(q.display, 100) &&
  (q.sectionTitle === undefined || isText(q.sectionTitle, 1000)) && (q.help === undefined || isText(q.help, 10000)) &&
  (q.required === undefined || typeof q.required === 'boolean') && (q.retired === undefined || q.retired === true) &&
  isOrder(q.order) && isOrder(q.sectionOrder) &&
  (q.options === undefined || isList(q.options, 1000, (o) => isObject(o) && isId(o.id) && isText(o.label, 2000)))

const CONTENT = {
  questions: (c) => isList(c.questions, MAX_QUESTIONS, isQuestion) && new Set(c.questions.map((q) => q.questionId)).size === c.questions.length &&
    c.questions.every((q) => new Set((q.options || []).map((o) => o.id)).size === (q.options || []).length),
  skill: (c) => isText(c.name, 1000) && isText(c.text, 200000) && isList(c.files, 100, (f) => isObject(f) && isText(f.path, 500) && isText(f.text, 500000)),
  template: (c) => isText(c.text, 5000000),
  prompt: (c) => isText(c.name, 1000) && isText(c.text, 200000),
  assessment: (c) => isText(c.name, 200) && isText(c.title, 1000) && isText(c.intro, 20000) && catalog.GUIDE_OUTPUTS.includes(c.guideOutput)
}

const isItem = (i) => isObject(i) && KINDS.includes(i.kind) && isKey(i.key) && typeof i.none === 'boolean' && (i.none ? i.hash === null : HASH.test(i.hash)) &&
  isWhen(i.updatedAt) && isWho(i.by) && (i.draft === null || (isObject(i.draft) && isWho(i.draft.by) && isWhen(i.draft.at)))

const isAssessment = (a) => isObject(a) && catalog.isId(a.id) && isText(a.name, 200) && a.name.trim() !== '' && typeof a.offline === 'boolean'

const isOverview = (r) => isObject(r) && typeof r.sharing === 'boolean' && isList(r.assessments, 1000, isAssessment) &&
  isList(r.unpublished, 1000, (n) => isText(n, 200)) && isList(r.items, 5000, isItem) &&
  new Set(r.items.map((i) => `${i.kind}|${i.key}`)).size === r.items.length

/** Whether this is the item that was asked for, with content that has the right form and is what its hash says. */
const isWholeItem = (r, { kind, key }) => isObject(r) && typeof r.sharing === 'boolean' && isItem(r.item) && r.item.kind === kind && r.item.key === key &&
  (r.item.none ? r.item.content === null : isObject(r.item.content) && CONTENT[kind](r.item.content) && hashFor(kind, r.item.content) === r.item.hash) &&
  (r.item.names === undefined || isList(r.item.names, 50, (n) => isText(n, 200)))

const FORBIDDEN = ['__proto__', 'constructor', 'prototype']
/** JSON.parse that refuses names which could change how objects work. */
const parse = (text) => JSON.parse(text, (name, value) => {
  if (FORBIDDEN.includes(name)) throw new SyntaxError('a name that isn\'t allowed')
  return value
})

module.exports = { FORMAT, PATH, MAX_REPLY_BYTES, KINDS, SHARED_CONTENT, fixedGroups, addedGroup, hashFor, isObject, isKey, isOverview, isWholeItem, parse }
