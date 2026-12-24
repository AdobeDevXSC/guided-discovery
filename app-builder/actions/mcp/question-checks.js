// What every tool that changes questions says about texts that read the same: the edit tools (tools/edit-questions.js) and the
// copy from Stage (stage/plan.js). Returns sentences.
const { pageHeading } = require('../lib/question-csv')
const { quote } = require('./describe')
const { inline } = require('./text')

const sameText = (a, b) => inline(a).toLowerCase() === inline(b).toLowerCase()
// by the title that is saved or the one that visitors see
const inSectionCalled = (q, title) => sameText(q.sectionTitle, title) || sameText(pageHeading(q.sectionTitle), title)

// Labels that more than one option would have, so that people couldn't tell them apart.
function repeatedLabels (labels) {
  const seen = new Set()
  const again = new Map()
  for (const label of labels) {
    const plain = inline(label).toLowerCase()
    if (plain && seen.has(plain)) again.set(plain, label)
    seen.add(plain)
  }
  return [...again.values()].map((l) => `There would be more than one option that reads ${quote(l)}.`)
}

// What to say when a question reads like one there is already.
function twinOf (content, title, exceptKey) {
  const twin = content.questions.find((x) => !x.retired && x.questionId !== exceptKey && sameText(x.title, title))
  return twin ? [`There is already a question that reads ${quote(title)} (key: ${twin.questionId}).`] : []
}

module.exports = { sameText, inSectionCalled, repeatedLabels, twinOf }
