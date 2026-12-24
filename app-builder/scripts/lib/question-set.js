// Scripts that change questions name the stored set themselves. In a workspace where the audiences of an assessment share
// one set, the sets no longer used are kept only to be able to go back, so changing one would do nothing people can see.
const { assessmentOf, enabled, questionSetOf } = require('../../actions/lib/question-sets')

/** Throws when this workspace reads the questions of `key` from another set. */
function checkSetInUse (key, namespace) {
  const set = questionSetOf(key, namespace)
  if (set !== key) throw new Error(`${namespace} doesn't use the questions stored under "${key}". The ${assessmentOf(key).name} assessment has one set of questions there, stored under "${set}". Use that key.`)
}

/** Throws when a copy would overwrite the questions of a workspace where they are shared, unless that was asked for by name. */
function checkQuestionCopy ({ questions, update, overwriteShared }, namespace) {
  if (!questions || !update || overwriteShared || !enabled(namespace)) return
  throw new Error(`${namespace} has one set of questions for all audiences, edited and published there. --questions with --update would overwrite it with the source's. Leave out --questions, or add --overwrite-shared-questions if that is really what you want.`)
}

module.exports = { checkSetInUse, checkQuestionCopy }
