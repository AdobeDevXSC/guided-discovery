// Puts the current questions of the question bank into a built assessment page. The page's own code
// (web-src/live-questions.snippet.js) shows them over its built-in ones; without data it changes nothing.
//
// Injected data:
//   { v: 1, assessment, version, date, preview?: true,
//     sections: [{ section, title, questions: [{ question, text, help, display, required, options: [{ key, label }] }] }],
//     retired: ['section.question'] }
// Sections and questions are in display order. `version` is a hash of the questions, `date` when they were read.
const crypto = require('crypto')
const { ID_RE, sectionsOf } = require('./questions')

// The one place in a page where the data goes; build-pages.js makes sure it is there.
// The deploy reformats inline scripts, so what is served may have spaces in it.
const SLOT = /\/\*\s*live-questions-data\s*\*\/\s*null\s*\/\*\s*end-live-questions-data\s*\*\//
// Web actions can return 1 MB. The body is counted as JSON text, where quotes and line breaks take two bytes each.
const MAX_BYTES = 1000 * 1000
const READ_MS = 4000 // a person waits no longer than this for the questions; then the page's own are used

const UNSAFE = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' }
/** JSON that is safe inside an inline script: no text can close the script or break a line. */
const scriptJson = (value) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => UNSAFE[c])

const text = (value, what) => {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error(`${what} is not text`)
  return value
}
const id = (value, what) => {
  if (typeof value !== 'string' || !ID_RE.test(value)) throw new Error(`${what} has an invalid id`)
  return value
}
const needed = (value, what) => {
  if (!text(value, what).trim()) throw new Error(`${what} is empty`)
  return value
}

/**
 * The data to inject, from the sections of the bank (the Map `sectionsOf` returns, or a draft in the same shape).
 * `skip`: a Set of keys, 'section.question' or 'section.question.option', that the page leaves out.
 * Throws when they can't be shown, so a page never shows half of a broken set. `mayBeEmpty`: having none in use is fine.
 */
function liveData (assessment, sections, { preview = false, mayBeEmpty = false, skip = new Set(), now = new Date() } = {}) {
  const retired = []
  const out = []
  for (const { data } of sections.values()) {
    const section = id(data.sectionId, 'a section')
    const questions = []
    for (const q of data.questions) {
      const at = `${section}.${id(q.id, `a question of ${section}`)}`
      if (skip.has(at)) continue
      if (q.retired === true) { retired.push(at); continue }
      questions.push({
        question: q.id,
        text: needed(q.title, at),
        help: text(q.help, `${at} help`),
        display: needed(q.display, `${at} display`),
        required: q.required === true,
        options: (q.options || []).filter((o) => !skip.has(`${at}.${o.id}`)).map((o) => ({ key: id(o.id, `an option of ${at}`), label: needed(o.label, `${at}.${o.id}`) }))
      })
    }
    out.push({ section, title: text(data.eyebrow, `${section} title`), questions })
  }
  if (!mayBeEmpty && !out.some((s) => s.questions.length)) throw new Error('no questions')
  const version = crypto.createHash('sha256').update(JSON.stringify([out, retired])).digest('hex').slice(0, 16)
  return { v: 1, assessment, version, date: now.toISOString(), ...(preview ? { preview: true } : {}), sections: out, retired }
}

/** The page with the data in its slot and the content version in its source. */
function insertLive (html, data) {
  if (html.split(SLOT).length !== 2) throw new Error('the page has no place for live questions')
  const note = `<!-- assessment content: ${data.assessment}, version ${data.version}, ${data.date}${data.preview ? ', draft' : ''} -->`
  const out = html.replace(SLOT, () => scriptJson(data)).replace(/^\s*(<!doctype[^>]*>)?/i, (doctype) => `${doctype}\n${note}`)
  if (Buffer.byteLength(JSON.stringify(out)) > MAX_BYTES) throw new Error('the page with its questions is larger than a web action can return')
  return out
}

/** The published questions. A draft preview supplies its own function with this signature. */
function publishedQuestions (params, assessment) {
  const { withDb } = require('./db') // only here: build-pages.js uses this file without a database
  return withDb(params, (client) => sectionsOf(client, assessment))
}

/** `promise`, or an error after `ms`. The slower one is ignored, also when it fails later. */
function within (ms, promise) {
  let timer
  const late = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms) })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/**
 * { html, live }: the page with the current questions, or as it is (live: null) when they can't be read or shown.
 * The person still gets the assessment; the reason goes to the log.
 */
async function withLiveQuestions (html, params, assessment, { questions = publishedQuestions, preview, skip } = {}) {
  try {
    const live = liveData(assessment, await within(READ_MS, questions(params, assessment)), { preview, skip })
    return { html: insertLive(html, live), live }
  } catch (error) {
    console.error(`Live questions unavailable for ${assessment}, using the page's built-in questions:`, error)
    return { html, live: null }
  }
}

module.exports = { SLOT, MAX_BYTES, READ_MS, within, scriptJson, liveData, insertLive, withLiveQuestions }
