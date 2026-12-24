// Readable differences between two versions of a content item. Pure functions, no database.
const { same, plural } = require('./versions-util')

const MAX_LINES = 400 // lines listed per text, unchanged context included
const MAX_LINE_CHARS = 500
const MAX_CELLS = 4000000 // size of the comparison table; larger changes are listed as one block
const CONTEXT = 2

const linesOf = (text) => (text ? String(text).split('\n') : [])

// Steps from a to b, one per line: { op: 'same' | 'removed' | 'added', text, before?, after? } (line numbers from 1).
function steps (a, b) {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  const n = a.length - start - end
  const m = b.length - start - end
  const out = []
  const keep = (i, j) => out.push({ op: 'same', text: a[i], before: i + 1, after: j + 1 })
  const drop = (i) => out.push({ op: 'removed', text: a[i], before: i + 1 })
  const add = (j) => out.push({ op: 'added', text: b[j], after: j + 1 })

  for (let i = 0; i < start; i += 1) keep(i, i)
  if (n * m > MAX_CELLS) {
    for (let i = 0; i < n; i += 1) drop(start + i)
    for (let j = 0; j < m; j += 1) add(start + j)
  } else {
    // longest common subsequence; common(i, j) counts the shared lines from i and j onwards
    const width = m + 1
    const table = new Uint32Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        table[i * width + j] = a[start + i] === b[start + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        keep(start + i, start + j)
        i += 1
        j += 1
      } else if (j >= m || (i < n && table[(i + 1) * width + j] >= table[i * width + j + 1])) {
        drop(start + i)
        i += 1
      } else {
        add(start + j)
        j += 1
      }
    }
  }
  for (let i = 0; i < end; i += 1) keep(a.length - end + i, b.length - end + i)
  return out
}

/** What changed from one text to another, as [{ start, end, lines }]: the lines start to end (from 0, end not included) of the first text became `lines`. */
function hunksOf (before, after) {
  const out = []
  let at = 0
  let open = null
  for (const s of steps(linesOf(before), linesOf(after))) {
    if (s.op === 'same') {
      open = null
      at += 1
      continue
    }
    if (!open) out.push(open = { start: at, end: at, lines: [] })
    if (s.op === 'added') open.lines.push(s.text)
    else open.end = at += 1
  }
  return out
}

/**
 * Line differences: { same, added, removed, lines, truncated }. `lines` holds the changed lines with
 * two unchanged lines around them; `truncated` is true when some were left out or cut short.
 */
function diffText (before, after, maxLines = MAX_LINES) {
  if (before === after) return { same: true, added: 0, removed: 0, lines: [], truncated: false }
  const all = steps(linesOf(before), linesOf(after))
  const near = new Array(all.length).fill(false)
  all.forEach((s, i) => {
    if (s.op !== 'same') for (let k = Math.max(0, i - CONTEXT); k <= Math.min(all.length - 1, i + CONTEXT); k += 1) near[k] = true
  })
  const shown = all.filter((s, i) => near[i])
  let truncated = shown.length > maxLines
  const lines = shown.slice(0, maxLines).map((s) => {
    if (s.text.length <= MAX_LINE_CHARS) return s
    truncated = true
    return { ...s, text: `${s.text.slice(0, MAX_LINE_CHARS)}…` }
  })
  const count = (op) => all.filter((s) => s.op === op).length
  return { same: false, added: count('added'), removed: count('removed'), lines, truncated }
}

const textSummary = (label, d) => (d.same ? '' : `${label}: ${plural(d.added, 'line')} added, ${plural(d.removed, 'line')} removed`)

// What every diff says about "nothing saved" on either side.
const presence = (before, after) => ({
  ...(before === null && after !== null ? { created: true } : {}),
  ...(before !== null && after === null ? { deleted: true } : {})
})

/** Template: { kind, same, summary, text }. */
function diffTemplate (before, after) {
  const text = diffText((before || {}).text || '', (after || {}).text || '')
  return { kind: 'template', same: same(before, after), ...presence(before, after), summary: textSummary('Template', text) || 'No changes', text }
}

const nameChange = (before, after) => {
  const a = (before || {}).name || ''
  const b = (after || {}).name || ''
  return a === b ? null : { before: a, after: b }
}

/** Prompt: { kind, same, summary, name: { before, after } | null, text }. */
function diffPrompt (before, after) {
  const name = nameChange(before, after)
  const text = diffText((before || {}).text || '', (after || {}).text || '')
  const other = !same(before, after) && !name && text.same ? 'A different saved prompt with the same words' : ''
  const summary = [name && 'Name changed', textSummary('Prompt', text), other].filter(Boolean).join('. ') || 'No changes'
  return { kind: 'prompt', same: same(before, after), ...presence(before, after), summary, name, text }
}

/** Skill: { kind, same, summary, name, text, files: { added:[path], removed:[path], changed:[{ path, text }], reordered } }. */
function diffSkill (before, after) {
  const name = nameChange(before, after)
  const text = diffText((before || {}).text || '', (after || {}).text || '')
  const a = new Map(((before || {}).files || []).map((f) => [f.path, f.text]))
  const b = new Map(((after || {}).files || []).map((f) => [f.path, f.text]))
  const kept = [...b.keys()].filter((p) => a.has(p))
  const files = {
    added: [...b.keys()].filter((p) => !a.has(p)),
    removed: [...a.keys()].filter((p) => !b.has(p)),
    changed: kept.filter((p) => a.get(p) !== b.get(p)).map((p) => ({ path: p, text: diffText(a.get(p), b.get(p), 100) })),
    reordered: !same(kept, [...a.keys()].filter((p) => b.has(p)))
  }
  const summary = [
    name && 'Name changed',
    textSummary('Instructions', text),
    files.added.length && `${plural(files.added.length, 'file')} added`,
    files.removed.length && `${plural(files.removed.length, 'file')} removed`,
    files.changed.length && `${plural(files.changed.length, 'file')} changed`,
    files.reordered && 'File order changed'
  ].filter(Boolean).join('. ') || 'No changes'
  return { kind: 'skill', same: same(before, after), ...presence(before, after), summary, name, text, files }
}

const ASSESSMENT_FIELDS = { name: 'Name', title: 'Title', intro: 'Introduction', guideOutput: 'Guide output' }

/** Name and texts of an added assessment: { kind, same, summary, fields: [{ field, label, before, after }] }. */
function diffAssessment (before, after) {
  const fields = Object.entries(ASSESSMENT_FIELDS)
    .map(([field, label]) => ({ field, label, before: (before || {})[field] || '', after: (after || {})[field] || '' }))
    .filter((f) => f.before !== f.after)
  const summary = before === null ? 'New assessment' : fields.map((f) => `${f.label} changed`).join('. ') || 'No changes'
  return { kind: 'assessment', same: same(before, after), ...presence(before, after), summary, fields }
}

// The smallest set of items that moved between two orders of the same items.
function movedItems (before, after) {
  const at = new Map(before.map((id, i) => [id, i]))
  const seq = after.map((id) => at.get(id))
  // longest run that kept its relative order; everything outside it moved
  const best = seq.map(() => 1)
  const from = seq.map(() => -1)
  let last = -1
  seq.forEach((v, i) => {
    for (let j = 0; j < i; j += 1) if (seq[j] < v && best[j] + 1 > best[i]) { best[i] = best[j] + 1; from[i] = j }
    if (last < 0 || best[i] > best[last]) last = i
  })
  const stayed = new Set()
  for (let i = last; i >= 0; i = from[i]) stayed.add(after[i])
  return after.filter((id) => !stayed.has(id))
}

// Options (or choices): what was added, relabelled, removed, reordered, or had other settings changed.
function diffOptions (field, before, after) {
  const a = before || []
  const b = after || []
  if (same(a, b)) return null
  const old = new Map(a.map((o) => [o.id, o]))
  const now = new Set(b.map((o) => o.id))
  const kept = b.filter((o) => old.has(o.id))
  const bare = ({ label, ...rest }) => rest
  return {
    field,
    added: b.filter((o) => !old.has(o.id)).map((o) => ({ key: o.id, label: o.label })),
    removed: a.filter((o) => !now.has(o.id)).map((o) => ({ key: o.id, label: o.label })),
    relabelled: kept.filter((o) => o.label !== old.get(o.id).label).map((o) => ({ key: o.id, before: old.get(o.id).label, after: o.label })),
    reordered: !same(kept.map((o) => o.id), a.filter((o) => now.has(o.id)).map((o) => o.id)),
    settingsChanged: kept.filter((o) => !same(bare(o), bare(old.get(o.id)))).map((o) => o.id)
  }
}

const PLACE = ['questionId', 'order', 'sectionOrder', 'retired', 'sectionTitle']

function changedFields (a, b) {
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => !PLACE.includes(f))
  return names.map((field) => {
    if (field === 'options' || field === 'choices') return diffOptions(field, a[field], b[field])
    const before = a[field]
    const after = b[field]
    if (same(before, after)) return null
    return { field, before: before === undefined ? null : before, after: after === undefined ? null : after }
  }).filter(Boolean)
}

// a missing number counts as before all others
const placeOf = (n) => (Number.isFinite(n) ? n : -1)
const inPageOrder = (list) => [...list].sort((a, b) => (placeOf(a.sectionOrder) - placeOf(b.sectionOrder)) || (placeOf(a.order) - placeOf(b.order)) ||
  (a.questionId < b.questionId ? -1 : a.questionId > b.questionId ? 1 : 0))

const sectionsIn = (list) => [...new Set(list.map((q) => q.section))]
const brief = (q) => ({ question: q.questionId, title: q.title || '', section: q.section })

/**
 * The moves that turn `was` into `is` (all items in use, before and after) as [{ id, from, to }], places from 1.
 * More than one set of moves can explain a new order. An item that keeps its place number is never listed, and one that
 * only shifted because of added or retired items is left out when the items that changed sides with it can be listed.
 */
function movesIn (was, is) {
  const places = (list) => new Map(list.map((x, i) => [x, i + 1]))
  const [from, to] = [was, is].map(places)
  const shared = is.filter((x) => from.has(x))
  const old = was.filter((x) => to.has(x))
  const [sharedFrom, sharedTo] = [old, shared].map(places)
  const stays = (x) => from.get(x) === to.get(x)
  const shifted = (x) => sharedFrom.get(x) === sharedTo.get(x)
  const passed = (x) => shared.filter((y) => (from.get(y) < from.get(x)) !== (to.get(y) < to.get(x)))
  const ids = new Set(movedItems(old, shared))
  for (const id of [...ids]) {
    if (!stays(id) && !(shifted(id) && !passed(id).some(stays))) continue
    ids.delete(id)
    passed(id).forEach((x) => ids.add(x))
  }
  return shared.filter((x) => ids.has(x)).map((id) => ({ id, from: from.get(id), to: to.get(id) }))
}

/**
 * Questions: { kind, same, summary, added, removed, changed:[{ question, title, section, fields }],
 * moved:[{ …, from, to }] (positions in the section, from 1, counting only questions in use), retired, unretired,
 * sections: { added, moved, renamed }, renumbered }. In `fields`, options and choices list their own
 * added / removed / relabelled entries; every other field has before and after.
 */
function diffQuestions (before, after) {
  const a = inPageOrder((before && before.questions) || [])
  const b = inPageOrder((after && after.questions) || [])
  const old = new Map(a.map((q) => [q.questionId, q]))
  const now = new Map(b.map((q) => [q.questionId, q]))
  const kept = b.filter((q) => old.has(q.questionId))

  const inUse = [a, b].map((list) => list.filter((q) => !q.retired))
  const moved = []
  for (const section of sectionsIn(b)) {
    const ids = (list) => list.filter((q) => q.section === section).map((q) => q.questionId)
    movesIn(...inUse.map(ids)).forEach(({ id, from, to }) => moved.push({ ...brief(now.get(id)), from, to }))
  }
  const wasSections = sectionsIn(a)
  const isSections = sectionsIn(b)
  const titleOf = (list, section) => (list.find((q) => q.section === section) || {}).sectionTitle || section
  const [wasUsed, isUsed] = inUse.map(sectionsIn)
  const both = isSections.filter((s) => wasSections.includes(s))
  const sections = {
    added: isSections.filter((s) => !wasSections.includes(s)).map((s) => ({ section: s, title: titleOf(b, s) })),
    moved: movesIn(wasUsed, isUsed).map(({ id, from, to }) => ({ section: id, title: titleOf(b, id), from, to })),
    // questions of one section can have different names for it: say the one that changed
    renamed: both.flatMap((s) => {
      const q = kept.find((x) => x.section === s && (x.sectionTitle || '') !== (old.get(x.questionId).sectionTitle || ''))
      return q ? [{ section: s, before: old.get(q.questionId).sectionTitle || s, after: q.sectionTitle || s }] : []
    })
  }
  const out = {
    added: b.filter((q) => !old.has(q.questionId)).map(brief),
    removed: a.filter((q) => !now.has(q.questionId)).map(brief),
    changed: kept.map((q) => ({ ...brief(q), fields: changedFields(old.get(q.questionId), q) })).filter((c) => c.fields.length),
    moved,
    retired: kept.filter((q) => q.retired && !old.get(q.questionId).retired).map(brief),
    unretired: kept.filter((q) => !q.retired && old.get(q.questionId).retired).map(brief),
    sections
  }
  const isSame = same(a, b)
  const unasked = out.added.filter((q) => now.get(q.question).retired).length
  const count = (n, words) => n && `${plural(n, 'question')} ${words}`
  const parts = [
    count(out.added.length - unasked, 'added'), count(unasked, 'added but already retired'), count(out.changed.length, 'changed'), count(out.moved.length, 'moved'),
    count(out.retired.length, 'retired'), count(out.unretired.length, 'brought back'), count(out.removed.length, 'not in this version'),
    sections.added.length && `${plural(sections.added.length, 'section')} added`,
    sections.moved.length && `${plural(sections.moved.length, 'section')} moved`,
    sections.renamed.length && `${plural(sections.renamed.length, 'section')} renamed`
  ].filter(Boolean)
  // the stored order numbers differ but the page order doesn't
  const renumbered = !isSame && !parts.length
  return { kind: 'questions', same: isSame, summary: isSame ? 'No changes' : parts.join(', ') || 'Order numbers changed, page order unchanged', ...out, renumbered }
}

module.exports = { hunksOf, diffText, diffTemplate, diffPrompt, diffSkill, diffQuestions, diffAssessment, inPageOrder }
