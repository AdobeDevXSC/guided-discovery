// Questions and options whose wording, layout or order the assessment pages partly control in their own code, for
// tools that edit the question bank to warn about. The page's version has priority for what is listed here;
// everything else about these questions follows the bank.
//
// kind: 'text'    text near the question is written by the page for the industry or focus; editing it in the bank has no effect
//       'layout'  custom layout: the wording follows the bank, the layout and what is said here about it do not
//       'order'   the page orders or filters it by the person's profile or focus
//       'required' the page decides itself whether it must be answered
//       'rule'    the page uses the answer (by key): rewording is safe, but a changed meaning isn't noticed by it
// `option` is left out when it is about the whole question. `reason` is shown to editors after the question's name, so it
// is written for people who aren't developers and starts in lower case. It names a page or a view only when the others don't do it.
const feedback = require('../../scripts/facilitator-feedback-questions.json')

const FIXED = 'fixed on the page and can\'t be changed here'
const at = (path, kind, reason) => {
  const [section, question, option] = path.split('.')
  return { section, question, ...(option ? { option } : {}), kind, reason }
}

// These hold for every page about Customer Journey Analytics. Where the audiences share one set of questions, the list to
// use is the one of the assessment the set is stored under (facilitator-led).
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
  at('roles.owners', 'order', 'roles that match the focus come first.'),
  at('strategy-adoption.strategy-blockers', 'order', 'questions that match the focus come first in this section.'),
  at('strategy-adoption.strategy-ai', 'layout', `it is a slider made of the first three options. Their order and the captions are ${FIXED}. Added options appear as buttons below the slider.`),
  at('strategy-adoption.strategy-ai', 'order', 'questions that match the focus come first in this section.'),
  at('strategy-adoption.strategy-ai', 'rule', 'the original answers "Actively exploring" and "Not yet, but interested" suggest AI capabilities in the summary, whatever their wording is.'),
  at('strategy-adoption.ai-picks', 'layout', `the answers are cards that always come last in the section. Their descriptions are ${FIXED}.`),
  ...['graph-stitching', 'journey-mapping', 'attribution', 'content-analytics'].map((option) =>
    at(`strategy-adoption.ai-picks.${option}`, 'layout', 'people can\'t choose this answer here. Its wording is used where the summary names the capability.'))
]

const NOT_EXECUTIVE = 'it isn\'t asked in the executive view of the facilitator page. That view doesn\'t have this section, so questions added to the section don\'t show there either.'
const FACILITATOR = [
  ...['data-foundations.tracked', 'data-foundations.quantity', 'segmentation.prioritized', 'identity.identity-current', 'identity.identity-target', 'governance.status',
    ...feedback.questions.filter((q) => ['identity', 'governance'].includes(q.section)).map((q) => `${q.section}.${q.questionId}`)]
    .map((path) => at(path, 'layout', NOT_EXECUTIVE))
]

// The facilitator page with attendees, and the self-guided page made from it, add these answers for some industries,
// business types or Customer Journey Analytics stages. The question bank doesn't have them, so they were never saved. The build (scripts/build-pages.js)
// stops when the page offers another answer the bank lacks.
const ATTENDEES_PAGE_ONLY = {
  'discovery.metrics-suggested': [
    'Trial or self-serve sign-up conversion',
    'Content engagement by account',
    'Known consumers as a share of all buyers',
    'Partner lead-to-sale conversion'
  ],
  'discovery.success': [
    'A shared view with sales',
    'Stronger peak-season performance',
    'Winning internal support',
    'A clear go or no-go from the proof of concept',
    'Retiring Adobe Analytics',
    'Meeting compliance and audit expectations'
  ],
  'discovery.pain': [
    'Marketing and sales data live in separate systems',
    'Online and in-store data aren\'t connected',
    'I cannot get others to see the value',
    'The proof of concept is not answering the questions we need',
    'Reports do not match Adobe Analytics',
    'Teams are not adopting CJA',
    'No view of what happens after the partner makes the sale',
    'Online and branch data aren\'t connected',
    'Online, clinic and call center data aren\'t connected',
    'Online and venue or property data aren\'t connected',
    'Online and call center data aren\'t connected',
    'Online, dealer and field sales data aren\'t connected'
  ],
  'discovery.stakeholders': [
    'Sales or revenue operations',
    'Merchandising and stores',
    'Whoever holds the budget',
    'Whoever runs the proof of concept',
    'Channel or partner management',
    'Channel sales',
    'Risk, compliance and legal',
    'Privacy, compliance and clinical or medical leadership',
    'Editorial or content',
    'Revenue management',
    'Product and growth',
    'Customer care or contact center',
    'Procurement, records and privacy officers',
    'Sales and dealer or channel network'
  ],
  'discovery.urgency': [
    'A pipeline or revenue target this quarter',
    'A peak season is coming',
    'A leadership mandate',
    'The proof of concept ends soon and a decision is due',
    'A date to retire Adobe Analytics',
    'A peak season or launch is coming',
    'An audit, regulator or policy deadline',
    'A fiscal-year or grant deadline'
  ],
  'identity.tp-tools': [
    'Event or webinar platform (e.g. ON24, Zoom)',
    'Sales engagement (e.g. Outreach, Salesloft)',
    'Customer success or product usage (e.g. Gainsight, Pendo)',
    'Support ticketing (e.g. Zendesk, ServiceNow)',
    'Partner portal or channel management tool',
    'Distributor or retailer sell-through data',
    'Warranty or product registration'
  ],
  'strategy-adoption.strategy-model': [
    'Marketing and sales analytics sit in different teams today',
    'Shared with partners'
  ],
  'strategy-adoption.strategy-change': [
    'We would also need to train partners',
    'Compliance review is needed before any change',
    'Formal approval or procurement review is needed'
  ],
  'strategy-adoption.strategy-blockers': [
    'Sales does not act on what we send',
    'Parity gaps with Adobe Analytics reports',
    'Partners cannot or will not use what we share',
    'Compliance or privacy review slows execution'
  ]
}

// The AEM Sites page has its own master and its own rules.
const both = (path, reason, ...kinds) => kinds.map((kind) => at(path, kind, reason))
const signal = (path, names) => at(path, 'rule', `some of its original answers count toward ${names} on the "Service prescription" page, which only Adobe sees. That keeps working when an answer is reworded, but the page doesn't notice when its meaning changes. A newly added answer doesn't count toward anything there.`)
const PAGE_ONLY = `people in some industries, business types and stages also get answers that the page adds itself. They are ${FIXED}, and they are not saved.`
const VARIES = 'some answers are worded differently for the person\'s industry, business type or stage with Customer Journey Analytics. An answer you reword here shows your words for everyone.'
const TEXT_FIELD = (above) => `it is a small text field under the question about ${above}. It disappears together with that question.`
// These hold for the facilitator page with attendees and for the self-guided page made from it, which ask the same.
// The lists that use them are only for orgs that have those pages.
const ATTENDEES = [
  at('discovery.business-segment', 'required', 'everyone has to answer it, whatever is set here.'),
  at('discovery.business-segment', 'rule', 'the answer decides which wording and which answers people see in later questions.'),
  at('discovery.cja-experience', 'rule', 'the answer decides which later questions people get about Customer Journey Analytics, and how some of them are worded.'),
  at('discovery.cja-poc', 'rule', 'the answer decides which later questions people get about Customer Journey Analytics, and how some of them are worded.'),
  ...['text', 'order'].map((kind) => at('discovery.cja-estate', kind, `only people whose organization already uses Customer Journey Analytics in production get it. That is ${FIXED}.`)),
  at('identity.cja-source-count', 'order', `only people whose organization is testing Customer Journey Analytics or already uses it in production get it. That is ${FIXED}.`),
  at('identity.cja-source-count', 'text', 'it is worded for the stage a person is in. A wording you write here shows at every stage.'),
  at('discovery.participant-team', 'order', 'it is a field in the form at the start.'),
  at('discovery.participant-team', 'required', 'it is a field in the form at the start, and it can\'t be made required there.'),
  at('discovery.metrics-suggested', 'layout', 'people see the answers for their business type, and those for their industry come first. A newly added answer shows for everyone.'),
  at('roles.owners', 'layout', 'the page shows at most eight roles, picked by industry and business type, with the Executive Sponsor first. A newly added role shows for everyone.'),
  at('identity.tp-tools', 'layout', 'the answers that fit the person\'s industry and business type come first.'),
  at('roles.budget-owner', 'rule', 'picking "No, someone else holds the budget" opens a text field for the name. That happens whatever the answer is called.'),
  at('discovery.metrics-custom', 'layout', TEXT_FIELD('suggested metrics')),
  at('identity.tp-tools-other', 'layout', TEXT_FIELD('other tools')),
  at('identity.id-stitch-notes', 'layout', TEXT_FIELD('how identities are joined')),
  at('roles.budget-owner-name', 'layout', TEXT_FIELD('who owns the budget')),
  at('governance.gov-regulation-notes', 'order', `it is only asked in industries with strict rules. Which industries these are is ${FIXED}.`),
  ...Object.keys(ATTENDEES_PAGE_ONLY).map((path) => at(path, 'text', PAGE_ONLY)),
  ...['discovery.pain', 'discovery.stakeholders', 'discovery.journey-dropoff', 'discovery.segment-dropoff', 'discovery.detection-speed',
    'identity.tp-tools', 'identity.id-stitch-method', 'identity.identity-current', 'roles.budget-source', 'strategy-adoption.strategy-model',
    'strategy-adoption.strategy-change'].map((path) => at(path, 'text', VARIES))
]

const AEM = [
  ...both('business-drivers.q1-version', `people don't see this as a question. The page fills it in with the version chosen at the start or in the link. The names of the versions on the page are ${FIXED}.`, 'text', 'layout', 'rule'),
  ...[['q1-v1', 'Approved but stuck'], ['q1-v2', 'Cost under pressure'], ['q1-v3', 'Not sold yet'], ['q1-v4', 'Underused']].flatMap(([key, version]) =>
    both(`business-drivers.${key}`, `it is only asked when the version "${version}" is chosen, and then it is always the first question of the Discovery step.`, 'text', 'order')),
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

// What holds for every question of an assessment, for tools to say when an edit runs into it:
// `notSure` is the text of the button the page adds below every question itself.
const PAGE_RULES = {
  'aem-sites': { notSure: 'Not sure yet' }
}

const CODE_CONTROLLED = [
  ...SHARED.map((entry) => ({ assessment: 'self-guided', ...entry })),
  ...[...SHARED, ...FACILITATOR, ...ATTENDEES].map((entry) => ({ assessment: 'facilitator-led', ...entry })),
  ...AEM.map((entry) => ({ assessment: 'aem-sites', ...entry }))
]

module.exports = { CODE_CONTROLLED, ATTENDEES_PAGE_ONLY, PAGE_RULES }
