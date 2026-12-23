// Questions and options whose wording, layout or order the assessment pages partly control in their own code, for
// tools that edit the question bank to warn about. The page's version has priority for what is listed here;
// everything else about these questions follows the bank.
//
// kind: 'text'    text near the question is written by the page for the industry or focus; editing it in the bank has no effect
//       'layout'  custom layout: the wording follows the bank, the layout and what is said here about it do not
//       'order'   the page orders or filters it by the person's profile or focus
//       'rule'    the page uses the answer (by key): rewording is safe, but a changed meaning isn't noticed by it
// `option` is left out when it is about the whole question.
const S = 'self-guided'
const at = (path, kind, reason) => {
  const [section, question, option] = path.split('.')
  return { assessment: S, section, question, ...(option ? { option } : {}), kind, reason }
}

const CODE_CONTROLLED = [
  at('discovery.focus', 'layout', 'Focus cards: the card descriptions and the guided card\'s introduction are written in the page. The first question; its position can\'t change.'),
  at('discovery.focus.analysis', 'text', 'The page calls this focus "Understand Your Customers" in the needs introduction and the banners of later sections.'),
  at('discovery.focus.activation', 'text', 'The page calls this focus "Act on What You Know" in the needs introduction and the banners of later sections.'),
  at('discovery.focus', 'rule', 'The chosen focus filters needs, tracked items, segments and roles, and orders later questions. An added focus shows everything.'),
  at('discovery.needs', 'text', 'The help is replaced by an introduction that names the focus while the needs are filtered by it. Descriptions of the needs are written in the page.'),
  at('discovery.needs', 'layout', 'Cards and a yes/no swipe flow, always right after the focus.'),
  at('discovery.needs', 'order', 'Needs that match the focus come first; the others are optional.'),
  at('discovery.needs', 'rule', 'Each built-in need suggests capabilities in the summary. An added need suggests none.'),
  at('discovery.pain', 'order', 'Comes first among the open questions when the focus is analysis.'),
  at('discovery.success', 'order', 'Comes first among the open questions when the focus is activation.'),
  at('discovery.journey-dropoff', 'layout', 'Slider: the first four options are its stops, in the page\'s order, with captions written in the page. Added options become buttons below it.'),
  at('discovery.detection-speed', 'layout', 'Slider: the options are its stops, in the page\'s order. Added options become buttons below it.'),
  at('data-foundations.tracked', 'layout', 'Item list, filters and a swipe flow. Category, complexity and the Customer Journey Analytics mapping of each item are written in the page; an added item says it is to be mapped.'),
  at('data-foundations.tracked', 'order', 'In the swipe flow, items in the categories usual for the industry come first, otherwise those matching the focus. The hint for the role is written in the page.'),
  at('data-foundations.tracked.cross-device', 'rule', 'Suggests identity stitching in the summary.'),
  at('data-foundations.tracked.attribution', 'rule', 'Suggests attribution in the summary.'),
  at('data-foundations.tracked.anomaly', 'rule', 'Suggests experimentation in the summary.'),
  at('data-foundations.quantity', 'layout', 'Asked on each tracked item\'s mapping card; the choices One, Multiple and Not sure are written in the page. Always after the tracked items, and gone when that question is retired.'),
  at('segmentation.prioritized', 'text', 'The example of each segment is written in the page for the person\'s industry.'),
  at('segmentation.prioritized', 'layout', 'Pattern cards, a drop zone and a swipe flow; descriptions and container logic are written in the page.'),
  at('identity.identity-current', 'layout', 'A four-stage scale shared with the target question. On the shared cards the options use this question\'s wording. The order can\'t change; an added stage isn\'t part of the scale.'),
  at('identity.identity-target', 'layout', 'A four-stage scale shared with the current-state question. The order can\'t change; an added stage isn\'t part of the scale.'),
  at('identity.identity-target', 'text', 'The suggested target in the section\'s banner is written in the page for the focus.'),
  at('identity.identity-target', 'rule', 'The target can\'t be an earlier stage than today: the page raises it.'),
  at('governance.status', 'layout', 'Two zones and a swipe flow; the zone names (Gap for us, Already in place) and each control\'s description are written in the page.'),
  at('governance.status', 'rule', 'Controls marked as a gap suggest data transformations in the summary.'),
  at('roles.owners', 'layout', 'One card per role with an owner name and a follow-up mark; what changes for each role is written in the page.'),
  at('roles.owners', 'order', 'In the guided flow, roles that match the focus come first.'),
  at('strategy-adoption.strategy-blockers', 'order', 'The questions that match the focus come first in this section.'),
  at('strategy-adoption.strategy-ai', 'layout', 'Slider: the first three options are its stops, in the page\'s order, with captions written in the page. Added options become buttons below it.'),
  at('strategy-adoption.strategy-ai', 'order', 'The questions that match the focus come first in this section.'),
  at('strategy-adoption.strategy-ai', 'rule', 'The answers "Actively exploring" and "Not yet, but interested" suggest AI capabilities in the summary.'),
  at('strategy-adoption.ai-picks', 'layout', 'Cards that always come last in the section. Descriptions are written in the page.'),
  ...['graph-stitching', 'journey-mapping', 'attribution', 'content-analytics'].map((option) =>
    at(`strategy-adoption.ai-picks.${option}`, 'layout', 'The page doesn\'t offer this option here; its wording is used where the summary names the capability.'))
]

module.exports = { CODE_CONTROLLED }
