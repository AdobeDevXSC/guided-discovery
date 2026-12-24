// An assessment's scoring in plain language. Everything here comes from the rules (scoring-config.json), the saved
// questions and the scoring functions themselves, which are run on sample answers, so it can't disagree with them.
const RULES = require('./scoring-rules')
const { matchCapabilities, headline, engagementSize, signalSize } = require('./scoring')
const { asQuestion } = require('./questions')

const list = (v) => (Array.isArray(v) ? v : [])
const line = (v) => String(v || '').replace(/\s+/g, ' ').trim()
// some labels already start with their key, for example "g1: …"
const named = (item, id) => {
  const label = line(item && item.label)
  if (!label) return id
  return label.startsWith(`${id}: `) ? label : `${label} (${id})`
}
const byId = (items, id) => list(items).find((x) => x.id === id)
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const range = (from, to) => (from === to ? String(from) : `${from} to ${to}`)
const percent = (share) => `${Math.round(share * 1000) / 10}%`

/** The saved questions as the scoring functions read them: { sectionId: { questions } }. */
function scoringDocs (bank) {
  const docs = {}
  for (const d of bank) (docs[d.section] = docs[d.section] || { questions: [] }).questions.push(asQuestion(d))
  return docs
}

// "Title" (key), and whether it is still asked
function questionName (q, key) {
  if (!q) return `${key} (not among the saved questions)`
  return `"${line(q.title)}" (${key})${q.retired === true ? ' [retired: no longer asked, saved answers still count]' : ''}`
}

/** Runs of equal values over 0..n: [{ from, to, value }]. */
function runs (n, valueAt) {
  const out = []
  for (let i = 0; i <= n; i++) {
    const value = valueAt(i)
    const last = out[out.length - 1]
    if (last && last.value === value) last.to = i
    else out.push({ from: i, to: i, value })
  }
  return out
}

// ---- Assessments scored on readiness and capabilities (self-guided, facilitator-led) ----

/** What each answer to one question unlocks: [{ option?, choice?, capabilities }], found by scoring that answer alone. */
function unlocks (rules, docs, section, q) {
  const unlocked = (answer) => matchCapabilities(rules, docs, { [section]: { answers: { [q.questionId]: [answer] } } }).map((c) => c.id)
  // these questions are answered "item:choice", and the choice alone decides; an owner answer is "option=name"
  if (list(q.choices).length) {
    const item = (list(q.options)[0] || { id: 'item' }).id
    return q.choices.map((choice) => ({ choice, capabilities: unlocked(`${item}:${choice.id}`) }))
  }
  return list(q.options).map((option) => ({ option, capabilities: unlocked(q.display === 'owner-cards' ? `${option.id}=name` : option.id) }))
}

const upgrades = (rules, q) => (rules.sections.includes(q.section) && q.upgradeFrom ? list(q.upgradeCapabilities).filter((id) => byId(rules.capabilities, id)) : [])

function capabilityModel (rules, bank) {
  const docs = scoringDocs(bank)
  const capability = (id) => named(byId(rules.capabilities, id), id)
  const [readySection, readyQuestion] = rules.readinessFrom.split('.')
  const ready = bank.find((q) => q.section === readySection && q.questionId === readyQuestion)
  const items = list(ready && ready.options).length
  const isReady = (q) => q === ready

  function questionLines (q) {
    const out = []
    if (isReady(q)) out.push(`- Readiness: each option picked adds the same share, 1 of ${items} (${percent(1 / items)}). It doesn't matter which ones.`)
    for (const { option, choice, capabilities } of unlocks(rules, docs, q.section, q)) {
      if (!capabilities.length) continue
      const answer = choice ? `Choosing "${line(choice.label)}" (${choice.id}) for anything in the question` : `"${line(option.label)}" (${option.id})`
      out.push(`- ${answer} counts towards: ${capabilities.map(capability).join(', ')}`)
    }
    const up = upgrades(rules, q)
    if (up.length) {
      const from = bank.find((x) => x.section === q.section && x.questionId === q.upgradeFrom)
      out.push(`- An answer further down the list than the answer to ${questionName(from, q.upgradeFrom)} counts towards: ${up.map(capability).join(', ')}`)
    }
    for (const later of bank.filter((x) => x.section === q.section && x.upgradeFrom === q.questionId && upgrades(rules, x).length)) {
      out.push(`- It is compared with ${questionName(later, later.questionId)}, where an answer further down the list counts towards: ${upgrades(rules, later).map(capability).join(', ')}`)
    }
    return out
  }

  function overview () {
    const counted = bank.map((q) => ({ q, lines: questionLines(q) })).filter((x) => x.lines.length)
    const total = rules.capabilities.length
    const out = [
      'HOW IT WORKS',
      'There are no points or weights. Two things are worked out from the answers: a readiness percentage, and which capabilities the person needs. Together they give the result.',
      '',
      '1. READINESS',
      items
        ? `Readiness is the share of the options picked in ${questionName(ready, rules.readinessFrom)}. It has ${count(items, 'option')}, so each adds ${percent(1 / items)}.`
        : `Readiness comes from ${rules.readinessFrom}, but that question has no saved options, so readiness is always 0%.`,
      'The stage shown:'
    ]
    const stage = (id) => named(byId(rules.headlines, id), id)
    for (const h of [...rules.headlines].sort((a, b) => b.minReadiness - a.minReadiness)) out.push(`- ${named(h, h.id)}: readiness of ${percent(h.minReadiness)} or more`)
    if (items) out.push(`In picks: ${runs(items, (n) => headline(rules, n / items)).map((r) => `${range(r.from, r.to)} = ${stage(r.value)}`).join('; ')}`)

    out.push('', '2. CAPABILITIES', `There are ${total}. A capability is needed as soon as one answer counts towards it. More answers for the same capability don't count again.`)
    for (const c of rules.capabilities) out.push(`- ${named(c, c.id)}: ${line(c.description)}`)

    out.push('', '3. RECOMMENDED ENGAGEMENT', 'It depends on how many capabilities are needed and how many readiness options are picked:')
    const size = (id) => named(byId(rules.sizes, id), id)
    const row = (caps) => (items
      ? runs(items, (n) => engagementSize(rules, caps, n / items)).map((r) => (r.from === 0 && r.to === items ? `always ${size(r.value)}` : `${range(r.from, r.to)} picked = ${size(r.value)}`)).join('; ')
      : `always ${size(engagementSize(rules, caps, 0))}`)
    for (const r of runs(total, row)) out.push(`- ${range(r.from, r.to)} ${r.to === 1 ? 'capability' : 'capabilities'}: ${r.value}`)
    out.push('What each one is:')
    for (const s of rules.sizes) out.push(`- ${named(s, s.id)}: ${line(s.title)}${s.duration ? `, ${line(s.duration)}` : ''}`)

    out.push('', `QUESTIONS THAT COUNT (${counted.length} of ${bank.length} saved questions; the others don't affect the result)`)
    for (const { q, lines } of counted) out.push('', questionName(q, q.questionId), ...lines)
    return out.join('\n')
  }

  return { overview, questionLines }
}

// ---- Assessments scored on signals (aem-sites) ----

function signalModel (rules, bank) {
  const signals = list(rules.capabilities)
  const label = (s) => named(s, s.id)
  const size = (id) => named(byId(rules.sizes, id), id)
  const find = (ref) => bank.find((q) => q.section === ref.section && q.questionId === ref.question)
  const sizeOf = (...sizes) => signalSize(rules, sizes.map((x) => ({ signal: { size: x } })))
  const extras = [...new Set(signals.map((s) => s.size))].filter((x) => !rules.sizeOrder.includes(x))
  // the extra signals that change what a sized signal leads to
  const raises = (x) => rules.sizeOrder.filter((s) => sizeOf(s, x) !== sizeOf(s))
  const raising = extras.filter((x) => raises(x).length)

  const needs = (s) => (s.all ? `all of these ${s.any.length} answers` : `at least ${s.min} of these ${s.any.length} answers`)
  function effect (s) {
    if (rules.sizeOrder.includes(s.size)) {
      const alone = sizeOf(s.size)
      const raised = raising.filter((x) => sizeOf(s.size, x) !== alone)
      const others = signals.filter((o) => raised.includes(o.size)).map((o) => o.id)
      return `leads to ${size(alone)}${others.length ? `, or ${size(sizeOf(s.size, raised[0]))} when ${others.join(' or ')} applies too` : ''}`
    }
    const lifted = raises(s.size)
    const note = `doesn't set a size of its own (marked ${s.size})`
    return lifted.length ? `${note}, but can raise the size set by ${signals.filter((o) => lifted.includes(o.size)).map((o) => o.id).join(', ')}` : note
  }

  function questionLines (q) {
    const out = []
    for (const o of list(q.options)) {
      for (const s of signals) {
        if (!list(s.any).some((r) => r.section === q.section && r.question === q.questionId && r.option === o.id)) continue
        out.push(`- "${line(o.label)}" (${o.id}) counts towards signal ${label(s)}, which needs ${needs(s).replace('these', 'its')}`)
      }
    }
    return out
  }

  // the most signals that can apply together, given the ones that rule each other out
  const most = (left) => {
    const s = left.find((x) => left.some((y) => y.id === x.notIf))
    return s ? Math.max(most(left.filter((x) => x !== s)), most(left.filter((x) => x.id !== s.notIf))) : left.length
  }

  function overview () {
    const counted = new Set(signals.flatMap((s) => s.any.map(find)).filter(Boolean))
    const headlineOf = (id) => named(byId(rules.headlines, id), id)
    const out = [
      'HOW IT WORKS',
      `There are no points or weights. Certain answers are looked for, and together they switch on signals. There are ${signals.length} signals, and at most ${most(signals)} can apply at once${signals.some((s) => s.notIf) ? ` (${signals.filter((s) => s.notIf).map((s) => `${s.id} never applies together with ${s.notIf}`).join('; ')})` : ''}. The signals that apply give the size of the engagement and the result shown.`,
      `${counted.size} of ${bank.length} saved questions count towards a signal. The others don't affect the result.`,
      '',
      'SIZE',
      'When several signals apply, the largest size counts.',
      `- No signal that sets a size: ${size(sizeOf())}`
    ]
    for (const s of signals) out.push(`- ${s.id} ${effect(s)}`)
    out.push('', `RESULT SHOWN${rules.headlineName ? ` (${line(rules.headlineName)})` : ''}`)
    for (const s of rules.sizes) out.push(`- ${named(s, s.id)}: ${headlineOf(s.headline)}. ${line(s.title)}.`)
    out.push(`- No signals at all: ${headlineOf('no-signals')}`)
    out.push('', 'SIGNALS')
    for (const s of signals) {
      out.push('', label(s), `Means: ${line(s.description)}`, `Applies with ${needs(s)}${s.notIf ? `, and only if ${s.notIf} doesn't apply` : ''}:`)
      for (const r of s.any) {
        const q = find(r)
        const o = byId(q && q.options, r.option)
        out.push(`- ${o ? `"${line(o.label)}"` : 'an option that is not saved'} (${r.option}) in ${questionName(q, r.question)}`)
      }
    }
    return out.join('\n')
  }

  return { overview, questionLines }
}

/** The other assessments scored with the same rules. */
const sameRules = (assessment) => Object.keys(RULES).filter((id) => id !== assessment && RULES[id] === RULES[assessment])

/**
 * The scoring of an assessment, given its saved question documents: { overview(), questionLines(question), sameAs }.
 * questionLines is empty for a question that doesn't count; sameAs lists the assessments scored with the same rules.
 * Null when the assessment isn't scored.
 */
function explain (assessment, bank) {
  const rules = RULES[assessment]
  if (!rules) return null
  return { sameAs: sameRules(assessment), ...(rules.model === 'signals' ? signalModel(rules, bank) : capabilityModel(rules, bank)) }
}

module.exports = { explain, sameRules, isScored: (assessment) => Boolean(RULES[assessment]) }
