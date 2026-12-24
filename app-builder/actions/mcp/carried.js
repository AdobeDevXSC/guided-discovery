// Whether a draft already contains what changed live since it was started. Someone merging the two needs to know that for
// each change: the list of live changes alone stays the same until the merge is confirmed.
const { same } = require('../lib/versions-util')
const { hunksOf } = require('../lib/versions-diff')
const { plural } = require('./text')

const HAS = 'The draft already has this change.'
const DIFFERS = 'The draft still differs here: publishing it would undo this change.'
const KEPT = 'The draft doesn\'t have this yet, but publishing keeps it.'

const listOf = (content) => (content && content.questions) || []
const byId = (content) => new Map(listOf(content).map((q) => [q.questionId, q]))
const orderOf = (list) => [...list].filter((q) => !q.retired).sort((a, b) => a.sectionOrder - b.sectionOrder || a.order - b.order)

// The order of the items both have.
function sameOrder (a, b) {
  const [inA, inB] = [new Set(a), new Set(b)]
  return same(a.filter((x) => inB.has(x)), b.filter((x) => inA.has(x)))
}

/** The state of each kind of change, for questionsText(). `live` and `draft` are the contents; all return one of the sentences above. */
function questionStates (live, draft) {
  const [now, mine] = [live, draft].map(byId)
  const inSection = (content, section) => orderOf(listOf(content)).filter((q) => q.section === section).map((q) => q.questionId)
  const sectionsIn = (content) => [...new Set(orderOf(listOf(content)).map((q) => q.section))]
  const titlesOf = (content, section) => [...new Set(listOf(content).filter((q) => q.section === section).map((q) => q.sectionTitle || section))]
  const pair = (id, test, missing = DIFFERS) => {
    const [a, b] = [now.get(id), mine.get(id)]
    return a && b ? (test(a, b) ? HAS : DIFFERS) : a ? missing : DIFFERS
  }
  const plain = ({ order, sectionOrder, sectionTitle, ...rest }) => rest
  const options = (f, a, b) => {
    const [is, own] = [a[f.field] || [], b[f.field] || []].map((list) => new Map(list.map((o) => [o.id, o])))
    const wrong = [...f.relabelled.map((o) => o.key), ...f.settingsChanged].some((id) => own.has(id) && !same(own.get(id), is.get(id))) ||
      f.added.some((o) => own.has(o.key) && own.get(o.key).label !== o.label) || f.removed.some((o) => own.has(o.key)) ||
      (f.reordered && !sameOrder([...is.keys()], [...own.keys()]))
    if (wrong) return DIFFERS
    return [...f.added, ...f.relabelled].some((o) => !own.has(o.key)) ? KEPT : HAS
  }
  return {
    added: (id) => pair(id, (a, b) => same(plain(a), plain(b)), KEPT),
    retired: (id) => pair(id, (a, b) => Boolean(a.retired) === Boolean(b.retired), KEPT),
    field: (id, f) => {
      const [a, b] = [now.get(id), mine.get(id)]
      if (!a || !b) return a ? KEPT : DIFFERS
      if (f.field === 'options' || f.field === 'choices') return options(f, a, b)
      const value = (q) => (q[f.field] === undefined ? null : q[f.field])
      return same(value(a), value(b)) ? HAS : DIFFERS
    },
    order: (section) => (sameOrder(inSection(live, section), inSection(draft, section)) ? HAS : DIFFERS),
    newSection: (section) => (titlesOf(draft, section).length ? HAS : KEPT),
    sectionTitle: (section) => (titlesOf(live, section).some((t) => titlesOf(draft, section).includes(t)) ? HAS : DIFFERS),
    sectionOrder: () => (sameOrder(sectionsIn(live), sectionsIn(draft)) ? HAS : DIFFERS),
    // taken out of the live content, which only happens outside this assistant
    removed: (id) => (mine.has(id) ? DIFFERS : HAS)
  }
}

const times = (text, line) => String(text || '').split('\n').filter((l) => l === line).length
// Whether the draft's change `mine` contains the live change `live` next to an edit of its own. Only when that is certain:
// every new line is found nowhere else, so it can't be another line with the same text, it is at the same end, and no extra
// line could be a reworded one that the live change took out.
function within (live, mine, texts) {
  const gone = live.end - live.start
  const more = mine.lines.length - live.lines.length
  if (!live.lines.length || mine.start > live.start || mine.end < live.end || more < 0) return false
  if (gone && more > mine.end - mine.start - gone) return false
  const place = (mine.end === live.end && same(mine.lines.slice(more), live.lines)) ||
    (mine.start === live.start && same(mine.lines.slice(0, live.lines.length), live.lines))
  return place &&
    live.lines.every((l) => l.trim() && !times(texts.base, l) && times(texts.live, l) === 1 && times(texts.draft, l) === 1) &&
    texts.base.split('\n').slice(live.start, live.end).every((l) => !times(texts.draft, l))
}

/**
 * The state of a changed text. `base` is what the draft was started from. The live change is in the draft when putting it
 * there would change nothing: each part of it was made in the draft too, at the same place. If in doubt it isn't.
 */
function textState (base, live, draft) {
  if (live === draft) return HAS
  if (typeof base !== 'string' || typeof live !== 'string' || typeof draft !== 'string') return DIFFERS
  const own = hunksOf(base, draft)
  return hunksOf(base, live).every((h) => own.some((o) => same(o, h) || within(h, o, { base, live, draft }))) ? HAS : DIFFERS
}

/** What all of these states together mean, as one sentence. */
function overall (states) {
  const undone = states.filter((s) => s === DIFFERS).length
  const many = states.length > 1
  if (undone) return `The draft still differs ${undone === states.length ? (many ? 'in all of these changes' : 'here') : `in ${undone} of these ${plural(states.length, 'change')}`}. Under each change is what that means for it.`
  return `${states.includes(KEPT) ? 'Publishing the draft keeps' : 'The draft already has'} ${many ? 'all of these changes' : 'this change'}.`
}

module.exports = { HAS, DIFFERS, KEPT, questionStates, textState, overall }
