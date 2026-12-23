// Questions and options whose wording, layout or order the assessment pages partly control in their own code, for
// tools that edit the question bank to warn about. The page's version has priority for what is listed here;
// everything else about these questions follows the bank.
//
// kind: 'text'    text near the question is written by the page for the industry or focus; editing it in the bank has no effect
//       'layout'  custom layout: the wording follows the bank, the layout and what is said here about it do not
//       'order'   the page orders or filters it by the person's profile or focus
//       'rule'    the page uses the answer (by key): rewording is safe, but a changed meaning isn't noticed by it
// `option` is left out when it is about the whole question. `reason` is shown to editors after the question's name, so it
// is written for people who aren't developers and starts in lower case.
const FIXED = 'fixed on the page and can\'t be changed here'
const at = (path, kind, reason) => {
  const [section, question, option] = path.split('.')
  return { section, question, ...(option ? { option } : {}), kind, reason }
}

// The self-guided and the facilitator page are built from one master, so these hold for both.
const SHARED = [
  at('discovery.focus', 'layout', `the answers are shown as cards. The descriptions on the cards are ${FIXED}. It is always the first question.`),
  at('discovery.focus.analysis', 'text', `later parts of the page call this focus "Understand Your Customers". That name is ${FIXED}.`),
  at('discovery.focus.activation', 'text', `later parts of the page call this focus "Act on What You Know". That name is ${FIXED}.`),
  at('discovery.focus', 'rule', 'the focus a person picks decides which needs, tracked items, segments and roles they see, and the order of later questions. Someone who picks a newly added focus sees everything.'),
  at('discovery.needs', 'text', `while the page shows only the needs that match the focus, an introduction takes the place of the help text. That introduction and the descriptions of the needs are ${FIXED}.`),
  at('discovery.needs', 'layout', `people go through the answers as cards and say yes or no to each. This layout, and its place right after the focus question, are ${FIXED}.`),
  at('discovery.needs', 'order', 'needs that match the focus come first. The others are optional.'),
  at('discovery.needs', 'rule', 'the original needs each suggest capabilities in the summary. A newly added need suggests none.'),
  at('discovery.pain', 'order', 'it comes first among the open questions for people who picked the first focus, "Understand Your Customers".'),
  at('discovery.success', 'order', 'it comes first among the open questions for people who picked the focus "Act on What You Know".'),
  at('discovery.journey-dropoff', 'layout', `it is a slider made of the first four options. Their order and the captions are ${FIXED}. Added options appear as buttons below the slider.`),
  at('discovery.detection-speed', 'layout', `it is a slider made of the original options. Their order is ${FIXED}. Added options appear as buttons below the slider.`),
  at('data-foundations.tracked', 'layout', `the category, the complexity and the match in Customer Journey Analytics shown for each item are ${FIXED}. A newly added item says that its match still has to be worked out.`),
  at('data-foundations.tracked', 'order', `when people go through the items one by one, those that fit their industry or focus come first. The hint for their role is ${FIXED}.`),
  at('data-foundations.tracked.cross-device', 'rule', 'choosing it suggests identity stitching in the summary, whatever its wording is.'),
  at('data-foundations.tracked.attribution', 'rule', 'choosing it suggests attribution in the summary, whatever its wording is.'),
  at('data-foundations.tracked.anomaly', 'rule', 'choosing it suggests experimentation in the summary, whatever its wording is.'),
  at('data-foundations.quantity', 'layout', `it is asked about each tracked item. The choices One, Multiple and Not sure are ${FIXED}. It always comes after the tracked items, and it disappears when that question is retired.`),
  at('segmentation.prioritized', 'text', `the example shown with each segment depends on the person's industry and is ${FIXED}.`),
  at('segmentation.prioritized', 'layout', `people sort the answers as cards. The descriptions and the explanations on the cards are ${FIXED}.`),
  at('identity.identity-current', 'layout', `it is shown on one scale of four stages together with the question about the target, and that scale uses this question's wording. The order of the stages is ${FIXED}. A newly added stage is offered, but isn't a step on the scale.`),
  at('identity.identity-target', 'layout', `it is shown on one scale of four stages together with the question about today. The order of the stages is ${FIXED}. A newly added stage is offered, but isn't a step on the scale.`),
  at('identity.identity-target', 'text', `the target that the page suggests at the top of the section depends on the focus and is ${FIXED}.`),
  at('identity.identity-target', 'rule', 'the target can\'t be an earlier stage than today. If someone picks an earlier one, the page moves it up.'),
  at('governance.status', 'layout', `people sort the answers into two groups. The names of the groups (Gap for us, Already in place) and the description of each answer are ${FIXED}.`),
  at('governance.status', 'rule', 'answers marked as a gap suggest data transformations in the summary.'),
  at('roles.owners', 'layout', `each role is a card where people add a name and can ask for a follow-up. The text about what changes for the role, and the heading that says "five roles", are ${FIXED}.`),
  at('roles.owners', 'order', 'in the guided version, roles that match the focus come first.'),
  at('strategy-adoption.strategy-blockers', 'order', 'questions that match the focus come first in this section.'),
  at('strategy-adoption.strategy-ai', 'layout', `it is a slider made of the first three options. Their order and the captions are ${FIXED}. Added options appear as buttons below the slider.`),
  at('strategy-adoption.strategy-ai', 'order', 'questions that match the focus come first in this section.'),
  at('strategy-adoption.strategy-ai', 'rule', 'the original answers "Actively exploring" and "Not yet, but interested" suggest AI capabilities in the summary, whatever their wording is.'),
  at('strategy-adoption.ai-picks', 'layout', `the answers are cards that always come last in the section. Their descriptions are ${FIXED}.`),
  ...['graph-stitching', 'journey-mapping', 'attribution', 'content-analytics'].map((option) =>
    at(`strategy-adoption.ai-picks.${option}`, 'layout', 'people can\'t choose this answer here. Its wording is used where the summary names the capability.'))
]

const NOT_EXECUTIVE = 'it is only asked in the practitioner view. The executive view doesn\'t have this section, so questions added to the section don\'t show there either.'
const FACILITATOR = [
  ...['data-foundations.tracked', 'data-foundations.quantity', 'segmentation.prioritized', 'identity.identity-current', 'identity.identity-target', 'governance.status']
    .map((path) => at(path, 'layout', NOT_EXECUTIVE))
]

// The AEM Sites page has its own master and its own rules.
const both = (path, reason, ...kinds) => kinds.map((kind) => at(path, kind, reason))
const signal = (path, names) => at(path, 'rule', `some of its original answers count toward ${names} on the "Service prescription" page, which only Adobe sees. That keeps working when an answer is reworded, but the page doesn't notice when its meaning changes. A newly added answer doesn't count toward anything there.`)
const AEM = [
  ...both('business-drivers.q1-version', `people don't see this as a question. The page fills it in with the version chosen at the start or in the link. The names of the versions on the page are ${FIXED}.`, 'text', 'layout', 'rule'),
  ...[['q1-v1', 'Approved but stuck'], ['q1-v2', 'Cost under pressure'], ['q1-v3', 'Not sold yet'], ['q1-v4', 'Underused']].flatMap(([key, version]) =>
    both(`business-drivers.${key}`, `it is only asked when the version "${version}" is chosen, and always at the end of the Discovery step.`, 'text', 'order')),
  // the "Needs another owner" checkbox under each question
  ...['estate', 'business-drivers', 'current-platform', 'cloud-readiness', 'content-authoring',
    'performance-delivery', 'edge-delivery', 'integrations-compliance', 'team-operations', 'migration-approach'].flatMap((section, n) =>
    both(`${section}.flags-${n}`, `people don't see this as a question. It keeps which questions of this section someone marked with "Needs another owner", and that text is ${FIXED}. Only questions listed in its answers can be marked, so add a new question here if people should be able to mark it.`, 'text', 'layout', 'rule')),
  ...['estate.q0-9-name', 'team-operations.q8-1-name'].flatMap((path) =>
    both(path, 'it is shown as a small text field under the question about the same topic, with the help text inside the field. It has no place of its own, and it disappears together with that question.', 'text', 'order', 'rule')),
  // also answered one by one as cards
  ...['business-drivers.q1-4', 'current-platform.q2-9', 'content-authoring.q4-5', 'performance-delivery.q5-3',
    'performance-delivery.q5-8', 'edge-delivery.q6-4', 'edge-delivery.q6-6', 'edge-delivery.q6-8', 'edge-delivery.q6-9',
    'integrations-compliance.q7-7', 'team-operations.q8-6', 'team-operations.q8-7', 'team-operations.q8-10', 'migration-approach.q9-5'].flatMap((path) => [path, `${path}.yes`, `${path}.no`]).map((path) =>
    at(path, 'layout', `people can also answer it on a card with the two buttons Yes and No, which are ${FIXED}. An added answer can only be chosen in the list of questions.`)),
  ...['content-authoring.q4-2', 'performance-delivery.q5-2', 'edge-delivery.q6-1',
    'edge-delivery.q6-7', 'integrations-compliance.q7-4', 'integrations-compliance.q7-5'].map((path) =>
    at(path, 'layout', `it is a slider made of the original answers. Their order is ${FIXED}. Added answers appear as buttons below the slider.`)),
  ...[
    ['estate.q0-10', '"Performance and SEO are a business problem" and "End-of-support or contract deadline"'],
    ['estate.q0-11', '"Platform-level authorization required (FedRAMP or equivalent)"'],
    ['business-drivers.q1-3', '"Performance and SEO are a business problem"'],
    ['current-platform.q2-1', '"Heavily customized, legacy Maven, mixed mutable/immutable" and "Reasonably clean, archetype-aligned code base"'],
    ['current-platform.q2-2', '"Heavily customized, legacy Maven, mixed mutable/immutable"'],
    ['current-platform.q2-3', '"Classic UI, static templates, foundation components"'],
    ['current-platform.q2-4', '"Classic UI, static templates, foundation components"'],
    ['current-platform.q2-5', '"Classic UI, static templates, foundation components"'],
    ['current-platform.q2-6', '"Weak internal DevOps or cloud skills"'],
    ['current-platform.q2-9', '"Reasonably clean, archetype-aligned code base"'],
    ['cloud-readiness.q3-1', '"Heavily customized, legacy Maven, mixed mutable/immutable"'],
    ['cloud-readiness.q3-2', '"Heavily customized, legacy Maven, mixed mutable/immutable" and "Reasonably clean, archetype-aligned code base"'],
    ['cloud-readiness.q3-9', '"Heavily customized, legacy Maven, mixed mutable/immutable" and "Reasonably clean, archetype-aligned code base"'],
    ['cloud-readiness.q3-12', '"Heavily customized, legacy Maven, mixed mutable/immutable" and "Reasonably clean, archetype-aligned code base"'],
    ['performance-delivery.q5-1', '"Performance and SEO are a business problem"'],
    ['performance-delivery.q5-2', '"Performance and SEO are a business problem"'],
    ['performance-delivery.q5-3', '"Performance and SEO are a business problem"'],
    ['performance-delivery.q5-8', '"Heavy back-end (Java) processing or third-party-sourced content"'],
    ['edge-delivery.q6-6', '"Wants a simpler code base and has a small developer team"'],
    ['edge-delivery.q6-8', '"Heavy back-end (Java) processing or third-party-sourced content"'],
    ['edge-delivery.q6-9', '"Heavy back-end (Java) processing or third-party-sourced content"'],
    ['integrations-compliance.q7-7', '"Platform-level authorization required (FedRAMP or equivalent)"'],
    ['team-operations.q8-2', '"Wants a simpler code base and has a small developer team"'],
    ['team-operations.q8-4', '"Weak internal DevOps or cloud skills"'],
    ['team-operations.q8-5', '"Weak internal DevOps or cloud skills"'],
    ['team-operations.q8-6', '"Weak internal DevOps or cloud skills"'],
    ['migration-approach.q9-1', '"End-of-support or contract deadline"']
  ].map(([path, names]) => signal(path, names))
]

const CODE_CONTROLLED = [
  ...SHARED.map((entry) => ({ assessment: 'self-guided', ...entry })),
  ...[...SHARED, ...FACILITATOR].map((entry) => ({ assessment: 'facilitator-led', ...entry })),
  ...AEM.map((entry) => ({ assessment: 'aem-sites', ...entry }))
]

module.exports = { CODE_CONTROLLED }
