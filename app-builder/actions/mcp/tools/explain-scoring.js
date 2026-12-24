const { explain, sameRules } = require('../../lib/scoring-explain')
const { errorResult } = require('../messages')
const { assessmentOf, assessmentArgument, bankName, bothAudiences, enabled, nameOf, questionSetOf, pageArgument, showQuestions } = require('../content')
const { block, inline, paragraphs, pick, splitText } = require('../text')

const FIXED = 'Scoring can\'t be changed here.'

module.exports = {
  name: 'explain_scoring',
  title: 'Explain the scoring of an assessment',
  description: 'Explains in plain language how the result of one assessment is worked out from the answers: which questions and options count, and the thresholds. Give `question` to see how one question counts. Scoring can\'t be changed with this server.',
  inputSchema: {
    type: 'object',
    properties: {
      assessment: assessmentArgument,
      question: { type: 'string', maxLength: 100, description: 'Key of a question, to explain only how that question counts.' },
      page: pageArgument
    },
    required: ['assessment'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true },
  async handler ({ client, args }) {
    // the audiences of an assessment that are scored alike are one here
    const set = questionSetOf(args.assessment)
    const sameAs = sameRules(args.assessment)
    const forAll = enabled() && assessmentOf(args.assessment).audiences.every((a) => a.id === args.assessment || sameAs.includes(a.id))
    const name = forAll ? bankName(set) : nameOf(args.assessment)
    const others = sameAs.filter((id) => !forAll || assessmentOf(id) !== assessmentOf(args.assessment))
    const alsoFor = [
      forAll && bothAudiences(set) && `It is the same for both audiences: ${bothAudiences(set)}.`,
      others.length && `The same rules are used for ${others.map((id) => (enabled() ? `the ${nameOf(id)}` : id)).join(', ')}.`
    ].filter(Boolean).join(' ')
    const docs = await showQuestions(client, args.assessment)
    const scoring = explain(args.assessment, docs)
    if (!scoring) return `The ${name} has no scoring. Its answers are saved, but no result is worked out from them. ${FIXED}`

    let heading = `Scoring of the ${name}.`
    let text
    if (args.question) {
      const q = docs.find((d) => d.questionId === args.question)
      if (!q) return errorResult(`There is no question "${inline(args.question)}" in the ${name}. The question keys are:\n${block('keys', docs.map((d) => d.questionId).join(', ') || 'none yet')}`)
      const lines = scoring.questionLines(q)
      heading = lines.length
        ? `How this question counts in the scoring of the ${name}. Answers that aren't mentioned don't affect the result.`
        : `This question doesn't affect the result of the ${name}.`
      text = [`"${inline(q.title)}" (${q.questionId})`, ...(q.retired === true ? ['Retired: no longer asked, but saved answers still count.'] : []), ...lines].join('\n')
    } else {
      text = scoring.overview()
    }
    const page = pick(splitText(text), args.page)
    if (page.problem) return errorResult(page.problem)
    return paragraphs(
      [heading, alsoFor, page.label].filter(Boolean).join(' '),
      block('scoring', page.text),
      page.more,
      FIXED
    )
  }
}
