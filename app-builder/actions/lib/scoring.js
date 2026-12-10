/*
 * Recommendation scoring for assessment responses. Pure functions over the scoring rules
 * (scoring-config.json), the question bank and the stored answers; the guided-discovery action
 * runs it at complete and again when a completed response is edited.
 *
 *   summary  - one assessment's rules from scoring-config.json (thresholds, sizes, capabilities)
 *   docs     - { sectionId: { questions } } from the question bank, for summary.sections
 *   sections - the response's sections: { "<sectionId>": { answers: { questionId: [...] } } }
 *
 * Capabilities come from the content: an answered option or choice unlocks its `capabilities`,
 * and a question with `upgradeFrom` unlocks `upgradeCapabilities` when its pick sits further along
 * than the referenced question's pick. Reasons are returned as IDs, so labels come from the bank.
 */

const list = (v) => (Array.isArray(v) ? v : []);
const optionsOf = (q) => list(q && q.options);

/** The stored answer list for "sectionId.questionId". */
function answersFor(sections, ref) {
  const [sectionId, questionId] = String(ref || '').split('.');
  return list((((sections || {})[sectionId] || {}).answers || {})[questionId]);
}

const questionFor = (docs, ref) => {
  const [sectionId, questionId] = String(ref || '').split('.');
  return list((docs[sectionId] || {}).questions).find((q) => q.id === questionId) || null;
};

/** Share of the readinessFrom question's options that were picked (0..1). */
function readiness(summary, docs, sections) {
  const q = questionFor(docs, summary.readinessFrom);
  const ids = optionsOf(q).map((o) => o.id);
  if (!ids.length) return 0;
  const picked = new Set(answersFor(sections, summary.readinessFrom));
  return ids.filter((id) => picked.has(id)).length / ids.length;
}

/** Capabilities unlocked by the answers, in the summary's authored order. */
function matchCapabilities(summary, docs, sections) {
  const matches = new Map();
  const add = (capId, reason) => {
    if (!matches.has(capId)) matches.set(capId, []);
    matches.get(capId).push(reason);
  };

  list(summary.sections).forEach((sectionId) => {
    const questions = list((docs[sectionId] || {}).questions);
    questions.forEach((q) => {
      const ref = `${sectionId}.${q.id}`;
      const answers = answersFor(sections, ref);
      const options = optionsOf(q);
      answers.forEach((answer) => {
        // "item:choice" (per-item, sort) unlocks the choice's capabilities; a plain id the option's
        const [optId, choiceId] = answer.split(':');
        if (answer.includes('=')) return; // owner names
        if (choiceId !== undefined) {
          const choice = list(q.choices).find((c) => c.id === choiceId);
          list(choice && choice.capabilities).forEach((cap) => add(cap, {
            section: sectionId, question: q.id, option: optId, choice: choiceId,
          }));
          return;
        }
        const option = options.find((o) => o.id === optId);
        list(option && option.capabilities).forEach((cap) => add(cap, {
          section: sectionId, question: q.id, option: optId,
        }));
      });
      if (q.upgradeFrom && list(q.upgradeCapabilities).length) {
        const fromQ = questions.find((x) => x.id === q.upgradeFrom);
        const at = (qq, a) => optionsOf(qq).findIndex((o) => o.id === a[0]);
        const to = at(q, answers);
        const from = at(fromQ, answersFor(sections, `${sectionId}.${q.upgradeFrom}`));
        if (from >= 0 && to > from) {
          q.upgradeCapabilities.forEach((cap) => add(cap, {
            section: sectionId, question: q.id, option: answers[0], upgrade: true,
          }));
        }
      }
    });
  });

  const known = list(summary.capabilities).map((c) => c.id);
  return known.filter((id) => matches.has(id)).map((id) => ({ id, reasons: matches.get(id) }));
}

/** The highest headline whose minReadiness the score reaches (or the lowest one). */
function headline(summary, pct) {
  const sorted = [...list(summary.headlines)].sort((a, b) => b.minReadiness - a.minReadiness);
  const hit = sorted.find((hl) => pct >= hl.minReadiness) || sorted[sorted.length - 1];
  return hit ? hit.id : null;
}

/** The first size whose rules hold; a size without rules always matches. */
function engagementSize(summary, matchedCount, pct) {
  const sizes = list(summary.sizes);
  const hit = sizes.find((s) => {
    const rules = [];
    if (typeof s.maxCapabilities === 'number') rules.push(matchedCount <= s.maxCapabilities);
    if (typeof s.maxReadiness === 'number') rules.push(pct < s.maxReadiness);
    if (!rules.length) return true;
    return s.match === 'any' ? rules.some(Boolean) : rules.every(Boolean);
  }) || sizes[sizes.length - 1];
  return hit ? hit.id : null;
}

/*
 * Signal scoring ("model": "signals", the AEM Sites assessment), ported from the facilitator page's
 * detectSignals() and roughSize(). Each signal lists `any` answers ({ section, question, option });
 * it applies when at least `min` of them are picked, or every one of them with `all`. A signal with
 * `notIf` is dropped when the named signal applies (checked in authored order, as the page does).
 * `size` is a sizeOrder entry (medium < medium-to-large < large) or an adjustment: add-to-size,
 * add-on, to-be-determined. The engagement is the highest matched size, starting from medium;
 * medium-to-large becomes large when an add-to-size signal also applies and medium otherwise. With
 * no sized signal it is noMatchSize (small). The headline is the matched size's headline, or
 * no-signals when nothing applies.
 */
const PROMOTES_SIZE = 'add-to-size';
const ADJUSTMENTS = ['add-to-size', 'add-on'];
const CHECKS = ['to-be-determined'];

function matchSignals(summary, sections) {
  const signals = list(summary.capabilities);
  const hits = {};
  signals.forEach((s) => {
    const matched = list(s.any).filter((ref) => answersFor(sections, `${ref.section}.${ref.question}`).includes(ref.option));
    const on = s.all ? matched.length === list(s.any).length : matched.length >= s.min;
    hits[s.id] = on ? matched : null;
  });
  signals.forEach((s) => { if (s.notIf && hits[s.notIf]) hits[s.id] = null; });
  return signals.filter((s) => hits[s.id]).map((s) => ({ signal: s, matched: hits[s.id] }));
}

function signalSize(summary, matched) {
  const order = list(summary.sizeOrder);
  const base = matched.filter((m) => order.includes(m.signal.size));
  if (!base.length) return summary.noMatchSize || null;
  const top = base.reduce((a, m) => (order.indexOf(m.signal.size) > order.indexOf(a) ? m.signal.size : a), order[0]);
  if (top !== order[1]) return top;
  return matched.some((m) => m.signal.size === PROMOTES_SIZE) ? order[2] : order[0];
}

function computeSignals(summary, sections) {
  const matched = matchSignals(summary, sections || {});
  const engagement = signalSize(summary, matched);
  const size = list(summary.sizes).find((s) => s.id === engagement);
  const ids = (pred) => matched.filter((m) => pred(m.signal.size)).map((m) => m.signal.id);
  return {
    model: 'signals',
    headline: matched.length ? (size && size.headline) || null : 'no-signals',
    engagement,
    matchedCapabilities: matched.map((m) => ({ id: m.signal.id, reasons: m.matched.map((r) => ({ ...r })) })),
    motions: ids((sz) => list(summary.sizeOrder).includes(sz)),
    adjustments: ids((sz) => ADJUSTMENTS.includes(sz)),
    checks: ids((sz) => CHECKS.includes(sz)),
  };
}

function computeSummary(summary, docs, sections) {
  if (!summary) return null;
  if (summary.model === 'signals') return computeSignals(summary, sections);
  const pct = readiness(summary, docs || {}, sections || {});
  const matchedCapabilities = matchCapabilities(summary, docs || {}, sections || {});
  return {
    readinessPct: Math.round(pct * 1000) / 1000,
    headline: headline(summary, pct),
    matchedCapabilities,
    engagement: engagementSize(summary, matchedCapabilities.length, pct),
  };
}

module.exports = {
  answersFor, readiness, matchCapabilities, headline, engagementSize, matchSignals, signalSize, computeSummary
}
