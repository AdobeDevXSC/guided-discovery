// The question documents of an assessment as they are now, with who saved them and when. A list alone can be a moment old
// (see lib/db.js): a copy, a file or a form made from it would bring old words back. Only for orgs with a history.
const questions = require('./questions')
const { questionSetOf } = require('./question-sets')
const { createStore } = require('./versions')
const { cleanQuestion } = require('./versions-questions')
const { readOr, readOne, same } = require('./versions-util')

const READS = 25 // documents read at the same time
const byPlace = (a, b) => (a.sectionOrder - b.sectionOrder) || (a.order - b.order)

/**
 * In page order, retired ones included. The store knows what is live; only the documents that the list shows differently
 * are read again, so without a save a moment ago that is none.
 */
async function currentQuestions (client, key) {
  const assessment = questionSetOf(key)
  const { live } = await createStore(client).getState(assessment, 'questions')
  const now = new Map(((live.content && live.content.questions) || []).map((q) => [q.questionId, q]))
  const col = client.collection(questions.COLLECTION)
  const list = await readOr([], () => col.find({ assessment }).limit(1000).toArray())
  const docs = new Map(list.map((d) => [d.questionId, d]))
  const old = [...new Set([...docs.keys(), ...now.keys()])]
    .filter((id) => !docs.has(id) || !now.has(id) || !same(cleanQuestion(docs.get(id)), now.get(id)))
  for (let i = 0; i < old.length; i += READS) {
    await Promise.all(old.slice(i, i + READS).map(async (questionId) => {
      const doc = await readOne(col, { assessment, questionId })
      if (doc) docs.set(questionId, doc)
      else docs.delete(questionId)
    }))
  }
  return [...docs.values()].sort(byPlace)
}

/**
 * The same for showing them only: when the exact read fails, for example because the database refuses one of its
 * operators, this gives the plain list, which can be a moment old. Whatever saves what it reads uses currentQuestions.
 */
async function shownQuestions (client, key) {
  const assessment = questionSetOf(key)
  try {
    return await currentQuestions(client, assessment)
  } catch (e) {
    console.error(`could not read the current questions of ${assessment}, showing the list:`, e.name, e.httpStatusCode, e.message)
    const list = await readOr([], () => client.collection(questions.COLLECTION).find({ assessment }).limit(1000).toArray())
    return list.sort(byPlace)
  }
}

module.exports = { currentQuestions, shownQuestions }
