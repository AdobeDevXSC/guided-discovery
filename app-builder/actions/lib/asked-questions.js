// What the page of one response asked. In orgs with the "shared-questions" feature both CJA audiences use the set stored under
// `facilitator-led`, but a page from before asks only what the old `self-guided` set has: the person never saw the rest, so
// the guide and the viewer must not count it as left open. Every page sends a fixed name when an assessment starts, wherever
// it is hosted. Only the pages named here ask the whole set; any other or missing name is taken for an old page.
const questions = require('./questions')
const { enabled, questionSetOf } = require('./question-sets')

// by set: the set the older pages ask, still stored as it was, and the names of the pages that ask everything
const OLDER_PAGES = {
  'facilitator-led': {
    asked: 'self-guided',
    askAll: ['app-builder:/self-guided-shared.html', 'app-builder:/facilitator-attendees.html', 'app-builder:/standard-assessment.html']
  }
}

/** The questions an old page showed, plus everything this person answered or picked. Same shape as `sections`. */
function onlyAsked (sections, older, response) {
  const known = new Map([...older.values()].flatMap(({ data }) => data.questions).filter((q) => !q.retired).map((q) => [q.id, q]))
  return new Map([...sections].map(([id, { data, ...rest }]) => {
    const given = ((response.sections || {})[id] || {}).answers || {}
    // the options someone picked: "option", "option:choice", "option=name", and per item in a question about this one's options
    const pickedIn = (q) => new Set(data.questions
      .filter((x) => x.id === q.id || x.itemsFrom === q.id)
      .flatMap((x) => given[x.id] || [])
      .map((v) => String(v).split(/[:=]/)[0]))
    const asked = data.questions
      .filter((q) => known.has(q.id) || (given[q.id] || []).length)
      .map((q) => {
        if (!known.has(q.id) || !q.options) return q
        const had = new Set((known.get(q.id).options || []).map((o) => o.id))
        const picked = pickedIn(q)
        return { ...q, options: q.options.filter((o) => had.has(o.id) || picked.has(o.id)) }
      })
    return [id, { data: { ...data, questions: asked }, ...rest }]
  }))
}

/** questions.sectionsOf for one response: without what its page never asked. Not for scoring, which uses the whole set. */
async function askedSectionsOf (client, response) {
  const sections = await questions.sectionsOf(client, response.assessment)
  const pages = enabled() && OLDER_PAGES[questionSetOf(response.assessment)]
  if (!pages || pages.askAll.includes((response.source || {}).source)) return sections
  return onlyAsked(sections, await questions.storedSectionsOf(client, pages.asked), response)
}

module.exports = { askedSectionsOf }
