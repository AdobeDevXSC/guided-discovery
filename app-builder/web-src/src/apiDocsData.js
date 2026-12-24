// Content for the API reference page (ApiDocs.js). Plain data: edit here, not in the component.
// Source of truth is the action code under app-builder/actions/; keep this in step with it.
//
// Shapes:
//   section: { id, title, action, intro: [text], notes?: [text], ops: [op], placeholder?: bool }
//   op:      { id, title, method, summary, fields?: [[name, type, required, notes]], fieldsLabel?,
//              success: { status, body }, errors: [{ status, when, body }], curl, fetch, notes?: [text] }
// Text strings may contain `code` spans (backticks), rendered as <code>.

import { environments } from '../../environments';

// Every deployed environment (app-builder/environments.json), the primary org's first: Stage, Production, then the
// standby org's (e.g. Marketing Stage, Marketing Production). The reference shows the API of the one this admin app
// is served from (anywhere else, e.g. local development: the primary org's Stage).
export const ENVIRONMENTS = environments();
const here = typeof window !== 'undefined' ? window.location.origin : '';
const APP_ENV = ENVIRONMENTS.find((e) => e.host === here) || ENVIRONMENTS[0];
const APP_HOST = APP_ENV.host;
const API_PATH = '/api/v1/web/marketingprototype';
export const ENV_NAME = APP_ENV.name;
export const BASE_URL = APP_HOST + API_PATH;

const json = (v) => JSON.stringify(v, null, 2);
const indent = (s, n) => s.split('\n').map((l, i) => (i ? ' '.repeat(n) + l : l)).join('\n');

// curl / fetch examples are generated from the same request so the two never drift apart.
const curlPost = (action, body, extraHeaders = []) => [
  `curl -X POST "$BASE/${action}" \\`,
  ...extraHeaders.map((h) => `  -H "${h}" \\`),
  "  -H 'Content-Type: application/json' \\",
  `  -d '${json(body)}'`,
].join('\n');

const curlGet = (action, query, extraHeaders = []) => [
  `curl "$BASE/${action}?${query}"${extraHeaders.length ? ' \\' : ''}`,
  ...extraHeaders.map((h, i) => `  -H "${h}"${i < extraHeaders.length - 1 ? ' \\' : ''}`),
].join('\n');

const fetchPost = (action, body, extraHeaders = '') => [
  `const res = await fetch(BASE + '/${action}', {`,
  "  method: 'POST',",
  `  headers: { ${extraHeaders}'Content-Type': 'application/json' },`,
  `  body: JSON.stringify(${indent(json(body), 2)}),`,
  '});',
  'const data = await res.json(); // { ok: true, ... } or { ok: false, error | errors }',
].join('\n');

const fetchGet = (action, query, extraHeaders = '') => [
  `const res = await fetch(BASE + '/${action}?${query}'${extraHeaders ? `, {\n  headers: { ${extraHeaders} },\n}` : ''});`,
  'const data = await res.json();',
].join('\n');

const fetchGetExpr = (urlExpr) => `const res = await fetch(${urlExpr});\nconst data = await res.json();`;

const ADMIN_CURL_HEADERS = ['Authorization: Bearer $IMS_TOKEN', 'x-gw-ims-org-id: $IMS_ORG'];
const ADMIN_FETCH_HEADERS = "Authorization: 'Bearer ' + token, 'x-gw-ims-org-id': imsOrg";

// ---------- sample values (valid against options.json and the published questions) ----------

const PROFILE = {
  firstName: 'Jordan',
  lastName: 'Rivera',
  email: 'jordan.rivera@example.com',
  phone: '+1 555 0100',
  jobTitle: 'Analytics Lead',
  department: 'Marketing',
  organization: 'Example Retail Co',
  country: 'United States',
  state: 'California',
  postalCode: '94105',
  primaryProduct: 'Customer Journey Analytics',
  industry: 'Retail',
};
const SOURCE = {
  source: 'self-guided-page',
  pageUrl: APP_HOST + '/self-guided.html',
  referrer: '',
  utm: { campaign: 'cja-migration' },
};
const NOW = '2026-10-22T18:30:00.000Z';
const RESULT = {
  readinessPct: 0.75,
  headline: '<headline id>',
  engagement: '<size id>',
  matchedCapabilities: [{
    id: 'graph-stitching',
    reasons: [{ section: 'identity', question: 'identity-target', option: 'unified-graph', upgrade: true }],
  }],
  computedAt: NOW,
};
// the result as the answers APIs return it: the stored IDs plus labels (actions/lib/result.js)
const LABELLED_RESULT = {
  readinessPct: 0.292,
  headline: 'building-your-case',
  engagement: 'medium',
  matchedCapabilities: [{
    id: 'data-transformations',
    label: 'Data Transformations',
    description: 'Reshape, correct, or enrich data at report time, without waiting on a re-implementation.',
    reasons: [{
      section: 'governance', question: 'status', option: 'consent', choice: 'gap', sectionTitle: 'Governance & Access', questionText: 'Sort each control', optionLabel: 'Consent & Identity Governance', choiceLabel: 'Gap for us',
    }],
  }],
  computedAt: NOW,
  readinessLabel: '29%',
  headlineLabel: 'Building Your Case',
  nextSteps: [{ title: 'Continue the data foundations inventory', text: 'A short working session to finish cataloging your current Adobe Analytics setup so we can map what carries over to CJA.' }, { '...': 'one per step' }],
  engagementDetail: {
    label: 'Medium', title: 'Modernization + Roadmap Development', duration: '4-12 weeks', model: 'Ultimate Success with Integrated Services', text: 'A Modernization activation to assess your current Adobe Analytics implementation…',
  },
};

// ---------- overview ----------

export const OVERVIEW = {
  intro: [
    'Three App Builder web actions back the assessment: `assessments` stores the person (the profile and consent form), `guided-discovery` stores their answers, and `assessments-admin` is the authenticated read and delete API used by this viewer.',
    'Every action takes and returns JSON. POST bodies are JSON objects with an `op` field that picks the operation; GET calls take query parameters.',
  ],
  auth: [
    '`assessments` and `guided-discovery` are public. They are gated by unguessable IDs instead: a random `submissionId` (profile) or `responseId` (answers) handed back on create/start. Anyone holding the ID can read and update that record, so treat it like a password.',
    '`assessments-admin` requires an Adobe IMS user access token from this project\'s org, sent as `Authorization: Bearer <token>` and `x-gw-ims-org-id: <org id>`. The App Builder gateway rejects requests without a valid token before the action runs.',
    'Public actions have a hidden honeypot field, `website`. Any request where it is non-empty gets `200 {"ok": true}` and is dropped without storing anything.',
  ],
  cors: {
    intro: 'The public actions accept browser calls only from these origins:',
    origins: [
      '`https://landing.adobe.com`',
      '`' + APP_HOST + '` (this app, e.g. the public `self-guided.html` page; each environment allows its own host)',
      '`http://localhost:<port>` (local development)',
      '`http://127.0.0.1:<port>` (local development)',
    ],
    rules: [
      'A request with an allowed `Origin` gets `Access-Control-Allow-Origin` echoed back. Allowed methods are GET, POST and OPTIONS; the only allowed request header is `Content-Type`. Preflight answers are cached for 600 seconds.',
      'A request with any other `Origin` gets `400 {"ok": false, "error": "origin not allowed"}`, and a preflight from it gets an empty `400`. (The action does not return 403, because the CDN rewrites 403 into 503.)',
      'Requests without an `Origin` header (curl, server-to-server) are not browser traffic and pass through. CORS does not protect against them.',
      '`assessments-admin` has no CORS handling; it is called from this viewer and authorized by the IMS token.',
    ],
  },
  errors: [
    'Every response body has `ok`. A failure is `{"ok": false, "error": "<message>"}` for a single problem, or `{"ok": false, "errors": {"<field>": "<reason>"}}` for validation errors, with one entry per bad field.',
  ],
  errorExample: json({ ok: false, errors: { email: 'invalid email', country: 'not an allowed value', consent: 'consent required' } }),
  statuses: [
    ['200', 'OK. Read, update, or a no-op (honeypot).'],
    ['201', 'Created: a new profile (`create`) or response (`start`).'],
    ['204', 'Preflight (OPTIONS) from an allowed origin.'],
    ['400', 'Bad request: invalid op, ID, field or value, or a disallowed origin. Check `error` / `errors`.'],
    ['401', 'Admin only: missing or invalid IMS token (returned by the gateway, not the action).'],
    ['404', 'No record with that ID.'],
    ['405', 'Method other than GET or POST.'],
    ['409', 'Conflict: the profile is already completed (`section`), or a section save used a stale `rev`.'],
    ['500', '`{"error": "internal error"}`: database or platform failure. Safe to retry.'],
  ],
  setup: 'BASE=' + BASE_URL,
  setupFetch: "const BASE = '" + BASE_URL + "';",
};

// ---------- profile API ----------

const PROFILE_FIELDS_ROWS = [
  ['firstName', 'string', 'yes', 'Up to 100 characters.'],
  ['lastName', 'string', 'yes', 'Up to 100 characters.'],
  ['email', 'string', 'yes', 'Valid email, up to 254 characters. Stored lowercase; identifies the person (`userId`).'],
  ['phone', 'string', 'yes', 'Digits, spaces and `+ ( ) - .`, 5 to 30 characters.'],
  ['jobTitle', 'string', 'yes', 'Up to 150 characters.'],
  ['department', 'string', 'yes', 'Up to 150 characters.'],
  ['organization', 'string', 'yes', 'Up to 200 characters.'],
  ['country', 'enum', 'yes', 'One of `options.json` countries, e.g. `United States`, or `Other`.'],
  ['countryOther', 'string', 'if country is Other', 'Up to 100 characters.'],
  ['state', 'string', 'yes', 'Up to 100 characters.'],
  ['postalCode', 'string', 'yes', 'Up to 20 characters.'],
  ['primaryProduct', 'enum', 'yes', 'One of 40 Adobe products in `options.json`, e.g. `Customer Journey Analytics`.'],
  ['industry', 'enum', 'yes', 'One of 30 industries in `options.json`, e.g. `Retail`.'],
];

const createBody = { op: 'create', profile: PROFILE, consent: true, source: SOURCE };
const sectionBody = {
  op: 'section',
  submissionId: '<submissionId>',
  section: 'migration-goals',
  answers: { 'top-goal': 'faster-insights', 'report-suites': 3, 'has-sdk': true, channels: ['web', 'app'] },
};
const completeProfileBody = { op: 'complete', submissionId: '<submissionId>', summary: { readinessPct: 0.75, engagement: '<size id>' } };

const profileApi = {
  id: 'profiles',
  title: 'Profiles API',
  action: 'assessments',
  intro: [
    'The person and their consent, captured by the assessment\'s first form. Collection `cja_assessments`, one document per submission. Each submission also gets the person\'s `userId`, which is the same for every submission with the same email (collection `cja_users`).',
    'Use the returned `submissionId` as `leadRef` when you start a response, so the answers are linked to this profile.',
  ],
  ops: [
    {
      id: 'profiles-create',
      title: 'Create a profile',
      method: 'POST',
      summary: '`op: "create"`. Validates the profile and consent and creates a submission with status `started`.',
      fields: [
        ['op', '"create"', 'yes', ''],
        ['profile', 'object', 'yes', 'The fields in the next table.'],
        ['consent', 'boolean', 'yes', 'Must be `true` (marketing contact consent). Anything else fails with `errors.consent`.'],
        ['assessment', 'string', 'no', 'Which assessment: `self-guided` (default), `facilitator-led` or `aem-sites`. Unknown values fail with `errors.assessment`. Start the response with the same value, or it won\'t link to this profile.'],
        ['source', 'object | string', 'no', '`{ source, pageUrl, referrer, utm: { source, medium, campaign, term, content } }`. A plain string is taken as `source.source`. `source.source` must match `[\\w.:/\\- ]{0,100}` or it is stored empty; other values are truncated (500 / 100 characters).'],
        ['website', 'string', 'no', 'Honeypot. Leave it out.'],
      ],
      extraTables: [{ label: 'profile fields', rows: PROFILE_FIELDS_ROWS }],
      success: { status: 201, body: json({ ok: true, submissionId: '<submissionId>', userId: '<userId>' }) },
      errors: [
        { status: 400, when: 'Validation failed (one entry per field)', body: json({ ok: false, errors: { phone: 'required', industry: 'not an allowed value', consent: 'consent required' } }) },
        { status: 400, when: 'Unknown op', body: json({ ok: false, error: 'op must be create, section or complete' }) },
      ],
      curl: curlPost('assessments', createBody),
      fetch: fetchPost('assessments', createBody),
      notes: ['Field values are trimmed. Field errors read `required`, `max N chars`, `not an allowed value`, `invalid email` or `invalid phone number`.'],
    },
    {
      id: 'profiles-section',
      title: 'Save a profile section',
      method: 'POST',
      summary: '`op: "section"`. Stores (replaces) one free-form section of answers on the profile and sets status `in_progress`. Guided Discovery answers use the Responses API instead; this is for extra profile-level sections.',
      fields: [
        ['op', '"section"', 'yes', ''],
        ['submissionId', 'uuid', 'yes', 'From create.'],
        ['section', 'string', 'yes', 'Section key: letters, digits, `_` and `-`, up to 64 characters, starting with a letter or digit.'],
        ['answers', 'object', 'yes', '`{ questionId: value }`, up to 200 entries. Question IDs follow the section key rule. A value is a string (up to 5000 characters), number, boolean, `null`, or an array of up to 100 strings/numbers.'],
      ],
      success: { status: 200, body: json({ ok: true }) },
      errors: [
        { status: 400, when: 'Bad or missing submissionId', body: json({ ok: false, error: 'invalid submissionId' }) },
        { status: 400, when: 'Bad section key or value', body: json({ ok: false, errors: { section: 'invalid section key', 'answers.channels': 'invalid value' } }) },
        { status: 404, when: 'No such submission', body: json({ ok: false, error: 'not found' }) },
        { status: 409, when: 'The profile is already completed', body: json({ ok: false, error: 'already completed' }) },
      ],
      curl: curlPost('assessments', sectionBody),
      fetch: fetchPost('assessments', sectionBody),
    },
    {
      id: 'profiles-complete',
      title: 'Complete a profile',
      method: 'POST',
      summary: '`op: "complete"`. Sets status `completed` and stores an optional summary.',
      fields: [
        ['op', '"complete"', 'yes', ''],
        ['submissionId', 'uuid', 'yes', ''],
        ['summary', 'object', 'no', 'Free-form (recommendation, capabilities, size...). Stored as `null` if missing, not an object, or 50,000+ characters as JSON.'],
      ],
      success: { status: 200, body: json({ ok: true }) },
      errors: [
        { status: 400, when: 'Bad or missing submissionId', body: json({ ok: false, error: 'invalid submissionId' }) },
        { status: 404, when: 'No such submission', body: json({ ok: false, error: 'not found' }) },
      ],
      curl: curlPost('assessments', completeProfileBody),
      fetch: fetchPost('assessments', completeProfileBody),
      notes: ['Calling it again on a completed profile succeeds and overwrites `summary` and `completedAt`.'],
    },
    {
      id: 'profiles-get',
      title: 'Fetch a profile',
      method: 'GET',
      summary: '`?submissionId=<uuid>`. Returns the stored submission, including the profile, without the internal `_id` and `client` fields.',
      fieldsLabel: 'Query parameters',
      fields: [['submissionId', 'uuid', 'yes', '']],
      success: {
        status: 200,
        body: json({
          ok: true,
          assessment: {
            submissionId: '<submissionId>', userId: '<userId>', assessment: 'self-guided', schemaVersion: 1, status: 'started',
            profile: { firstName: 'Jordan', lastName: 'Rivera', email: 'jordan.rivera@example.com', '...': '...' },
            consent: { marketingContact: true, version: '2026-adobe-marketing-v1', acceptedAt: NOW },
            source: { source: 'self-guided-page', pageUrl: '...', referrer: '', utm: { campaign: 'cja-migration' } },
            sections: {}, summary: null, createdAt: NOW, updatedAt: NOW, completedAt: null,
          },
        }),
      },
      errors: [
        { status: 400, when: 'Bad or missing submissionId', body: json({ ok: false, error: 'invalid submissionId' }) },
        { status: 404, when: 'No such submission', body: json({ ok: false, error: 'not found' }) },
      ],
      curl: curlGet('assessments', 'submissionId=<submissionId>'),
      fetch: fetchGetExpr("BASE + '/assessments?submissionId=' + encodeURIComponent(submissionId)"),
      notes: ['The response contains personal data. Anyone with the `submissionId` can read it.'],
    },
  ],
};

// ---------- responses API ----------

const startBody = {
  op: 'start', assessment: 'self-guided', leadRef: '<submissionId>', source: SOURCE, contentVersion: 'structured-content',
};
const linkBody = { op: 'link', responseId: '<responseId>', leadRef: '<submissionId>' };
const answerOne = {
  op: 'answer', responseId: '<responseId>', section: 'discovery', question: 'focus', value: 'activation',
};
const answerBatch = {
  op: 'answer',
  responseId: '<responseId>',
  userId: '<userId>',
  answers: [
    { section: 'identity', question: 'identity-current', value: 'deterministic-login' },
    { section: 'identity', question: 'identity-target', value: 'unified-graph' },
    { section: 'governance', question: 'status', value: ['consent:gap', 'data-labels:in-place'] },
  ],
};
const answerClear = { op: 'answer', responseId: '<responseId>', section: 'discovery', question: 'focus', value: null };
const saveBody = {
  op: 'save',
  responseId: '<responseId>',
  section: 'identity',
  rev: 3,
  data: { answers: { 'identity-current': ['deterministic-login'], 'identity-target': ['unified-graph'] } },
  progress: { completed: ['discovery', 'identity'] },
};
const completeBody = { op: 'complete', responseId: '<responseId>' };

const responsesApi = {
  id: 'responses',
  title: 'Responses API',
  action: 'guided-discovery',
  intro: [
    'The person\'s answers to an assessment run. Collection `assessment_responses`, one document per run. A response stores only a reference to the profile (`submissionId` and `userId`), never the profile itself.',
    'Three assessments share this API. CJA has two audiences and AEM Sites one: `self-guided` is the CJA self-guided assessment (the public page), `facilitator-led` the CJA facilitator-led assessment, and `aem-sites` the AEM Sites facilitator-led assessment. A facilitator runs the last two with the client, as an executive or a practitioner session. Each run records its `assessment`, and `facilitator-led` and `aem-sites` runs also record their `view`. Each has its own stored questions, except where the `shared-questions` feature is on (in no environment yet): there both CJA audiences use one set. Those two use the same scoring rules.',
    'Answers are checked against the question bank for that assessment (sections discovery, data-foundations, segmentation, identity, governance, roles, strategy-adoption; list them with `GET ?op=questions`). Every answer value is an array of strings; see Answer value formats.',
    'Responses carry `Cache-Control: no-store`. A POST may also be sent as `text/plain` (for example `navigator.sendBeacon` on tab close); the body is still parsed as JSON.',
  ],
  notes: [
    'Deprecated aliases from before the rename still work: `sessionId` is accepted wherever `responseId` is, and returned next to it by `start`; section keys may carry an `sc-` prefix (`sc-identity`); resume also returns a `session` copy with `sc-` keys. New clients should use `responseId`, plain section IDs and `response`.',
  ],
  ops: [
    {
      id: 'responses-start',
      title: 'Start a response',
      method: 'POST',
      summary: '`op: "start"`. Creates a response with status `started` and returns its `responseId`. Pass the profile\'s `submissionId` as `leadRef` to link them.',
      fields: [
        ['op', '"start"', 'yes', ''],
        ['assessment', 'string', 'no', '`self-guided` (default), `facilitator-led` or `aem-sites`. Unknown values fail with `errors.assessment`.'],
        ['view', 'string', 'facilitator-led and aem-sites only', 'Which session ran: `executive` or `practitioner`. Required for `facilitator-led` and `aem-sites`, not accepted for `self-guided`. Stored on the response and returned by resume, `op=answers`, admin `profile-answers`, and the Send to AI input.'],
        ['leadRef', 'uuid | { submissionId }', 'no', 'The profile\'s `submissionId`. Linked only if that profile exists and belongs to the same assessment; otherwise the response starts unlinked (`linked: false`, no error).'],
        ['source', 'object | string', 'no', 'Same shape and cleaning as the profile `source`.'],
        ['contentVersion', 'string', 'no', 'Free-form label for the content the client rendered, up to 40 characters.'],
      ],
      success: { status: 201, body: json({ ok: true, responseId: '<responseId>', sessionId: '<responseId>', linked: true }) },
      errors: [
        { status: 400, when: 'Unknown assessment', body: json({ ok: false, errors: { assessment: 'unknown assessment' } }) },
        { status: 400, when: 'facilitator-led without a valid view', body: json({ ok: false, errors: { view: 'one of executive, practitioner' } }) },
        { status: 400, when: 'self-guided with a view', body: json({ ok: false, errors: { view: 'this assessment has no views' } }) },
        { status: 400, when: 'Unknown op', body: json({ ok: false, error: 'op must be start, save, answer, link or complete' }) },
      ],
      curl: curlPost('guided-discovery', startBody),
      fetch: fetchPost('guided-discovery', startBody),
    },
    {
      id: 'responses-link',
      title: 'Link a profile',
      method: 'POST',
      summary: '`op: "link"`. Attaches a profile to a response that was started without one. A response that is already linked keeps its profile.',
      fields: [
        ['op', '"link"', 'yes', ''],
        ['responseId', 'uuid', 'yes', ''],
        ['leadRef', 'uuid | { submissionId }', 'yes', 'The profile\'s `submissionId`.'],
      ],
      success: { status: 200, body: json({ ok: true, linked: true, changed: true }) },
      errors: [
        { status: 200, when: 'Already linked (nothing changed)', body: json({ ok: true, linked: true, changed: false }) },
        { status: 200, when: 'leadRef missing, invalid or not found', body: json({ ok: true, linked: false }) },
        { status: 400, when: 'Bad or missing responseId', body: json({ ok: false, error: 'invalid responseId' }) },
        { status: 404, when: 'No such response', body: json({ ok: false, error: 'not found' }) },
      ],
      curl: curlPost('guided-discovery', linkBody),
      fetch: fetchPost('guided-discovery', linkBody),
    },
    {
      id: 'responses-answer',
      title: 'Answer questions',
      method: 'POST',
      summary: '`op: "answer"`. Sets one question, or a batch of up to 50 across any sections. Each answer replaces that question only and keeps the section\'s other answers. Use this when you post as you go, from another front end or an integration. Only responses linked to a user take answers: start the response with `leadRef`, or link it, first.',
      fields: [
        ['op', '"answer"', 'yes', ''],
        ['responseId', 'uuid', 'yes', 'Must be linked to a user (started with `leadRef`, or linked with `op: "link"`).'],
        ['userId', 'uuid', 'no', 'The person you expect the response to belong to. If sent, it must match the response\'s `userId`; otherwise the reply is `404`.'],
        ['section', 'string', 'single', 'Section ID, e.g. `discovery`. Not `summary` or `overview`.'],
        ['question', 'string', 'single', 'Question ID, e.g. `focus`: lowercase letters, digits and `-`, up to 64 characters.'],
        ['value', 'string | string[] | null', 'single', 'In the format for that question\'s display. `null`, `[]` or a missing value clears the question.'],
        ['answers', '[{ section, question, value }]', 'batch', '1 to 50 answers, in place of the three fields above. If the same question appears twice, the last one wins.'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true,
          userId: '<userId>',
          saved: [
            { section: 'identity', question: 'identity-current' },
            { section: 'identity', question: 'identity-target' },
            { section: 'governance', question: 'status' },
          ],
          revs: { identity: 4, governance: 2 },
          savedAt: NOW,
        }),
      },
      errors: [
        { status: 400, when: 'Empty batch or more than 50', body: json({ ok: false, error: 'answers must list 1 to 50 answers' }) },
        { status: 400, when: 'Bad section or question ID (keyed by position in the batch)', body: json({ ok: false, errors: { 'answers.0.section': 'unknown section', 'answers.2.question': 'invalid question id' } }) },
        { status: 400, when: 'Value not valid for the published question (keyed by section)', body: json({ ok: false, errors: { 'discovery.answers.focus': 'unknown option growth', 'identity.answers.identity-target': 'at most 1' } }) },
        { status: 400, when: 'userId is not a UUID', body: json({ ok: false, error: 'invalid userId' }) },
        { status: 400, when: 'Response not linked to a user (nothing stored)', body: json({ ok: false, error: 'response is not linked to a user', hint: 'start the response with leadRef, or link it with op "link", first' }) },
        { status: 404, when: 'No such response, or userId is not the response\'s', body: json({ ok: false, error: 'not found' }) },
      ],
      curl: [curlPost('guided-discovery', answerOne), '', '# batch', curlPost('guided-discovery', answerBatch), '', '# clear a question', curlPost('guided-discovery', answerClear)].join('\n'),
      fetch: [fetchPost('guided-discovery', answerBatch)].join('\n'),
      notes: [
        'Only answers that can be attributed to a person are stored: a response started without `leadRef` (and never linked) gets `400`. The assessment page\'s own `save` autosave still works for unlinked visitors.',
        'All or nothing: every answer is checked first, and if any is invalid nothing is stored and `errors` lists each problem.',
        'The server bumps the `rev` of each section it touched and returns them in `revs`; you don\'t send a `rev`. Answering a completed response recalculates its `result`; otherwise the status becomes `in_progress`.',
        'One writer per section: if the assessment page has the same response open, its next autosave of that section re-sends its own copy of the whole section and overwrites answers posted here.',
        'Added in PR #21 (`feat/answer-api`).',
      ],
    },
    {
      id: 'responses-save',
      title: 'Save a section',
      method: 'POST',
      summary: '`op: "save"`. Replaces a whole section\'s answers, guarded by a client revision number. This is what the assessment page\'s autosave uses. Can also save `progress` or `attendees` on their own.',
      fields: [
        ['op', '"save"', 'yes', ''],
        ['responseId', 'uuid', 'yes', ''],
        ['section', 'string', 'with data', 'Section ID. Not `summary` or `overview`.'],
        ['rev', 'integer >= 1', 'with section', 'Must be greater than the stored revision for that section, or the save is rejected with `409`.'],
        ['data', '{ answers: { questionId: string[] } }', 'with section', 'The complete set of answers for the section. Questions left out are removed. No other keys are allowed in `data`.'],
        ['progress', '{ completed: string[] }', 'no', 'Section IDs the person has finished, up to 40. Merged into the stored progress. A legacy `lastPage` key is accepted and dropped.'],
        ['attendees', '[{ firstName, lastName, email?, role? }]', 'no', 'Other people from the company in the facilitator session (facilitator-attendees page), up to 11. Replaces the stored list; `[]` clears it. firstName and lastName are required (up to 100 characters each), email is optional (up to 200, must look like an email address), role is optional (up to 120). Other fields are dropped. Allowed after completion (the result is not rescored). Only in orgs with the `facilitator-attendees` feature in environments.json.'],
      ],
      success: { status: 200, body: json({ ok: true, rev: 3, savedAt: NOW }) },
      errors: [
        { status: 400, when: 'Neither section, progress nor attendees sent', body: json({ ok: false, error: 'section, progress or attendees required' }) },
        { status: 400, when: 'attendees sent where the facilitator-attendees feature is off', body: json({ ok: false, error: 'attendees are not available in this environment' }) },
        { status: 400, when: 'Invalid attendees', body: json({ ok: false, errors: { 'attendees.0.lastName': 'required', 'attendees.1.email': 'not a valid email address' } }) },
        { status: 400, when: 'rev missing or not a positive integer', body: json({ ok: false, error: 'rev must be a positive integer' }) },
        { status: 400, when: 'Invalid answers or progress', body: json({ ok: false, errors: { section: 'unknown section', 'identity.answers.identity-target': 'must be an array of option ids', 'progress.completed': 'must be an array' } }) },
        { status: 404, when: 'No such response', body: json({ ok: false, error: 'not found' }) },
        { status: 409, when: 'rev is not newer than the stored one; rev is the stored revision', body: json({ ok: false, error: 'stale revision', rev: 3 }) },
      ],
      curl: curlPost('guided-discovery', saveBody),
      fetch: fetchPost('guided-discovery', saveBody),
      notes: [
        'A progress-only save (`{op, responseId, progress}`) returns `{ok, savedAt}` without `rev`.',
        'If the published questions can\'t be fetched, answers are checked for shape only and stored with `contentHash: null`.',
      ],
    },
    {
      id: 'responses-complete',
      title: 'Complete a response',
      method: 'POST',
      summary: '`op: "complete"`. Scores the stored answers against the published summary and sections, stores the result and sets status `completed`.',
      fields: [
        ['op', '"complete"', 'yes', ''],
        ['responseId', 'uuid', 'yes', ''],
      ],
      success: { status: 200, body: json({ ok: true, result: RESULT }) },
      errors: [
        { status: 400, when: 'Bad or missing responseId', body: json({ ok: false, error: 'invalid responseId' }) },
        { status: 404, when: 'No such response', body: json({ ok: false, error: 'not found' }) },
        { status: 400, when: 'The assessment has no scoring rules (lib/scoring-config.json)', body: json({ ok: false, error: 'no scoring rules for this assessment' }) },
      ],
      curl: curlPost('guided-discovery', completeBody),
      fetch: fetchPost('guided-discovery', completeBody),
      notes: ['Completing again rescores and keeps the original `completedAt`. Later `save` or `answer` calls keep the result up to date.'],
    },
    {
      id: 'responses-resume',
      title: 'Resume a response',
      method: 'GET',
      summary: '`?responseId=<uuid>`. Returns what a client needs to pick up where the person left off: answers and revision per section, progress and result. No profile data.',
      fieldsLabel: 'Query parameters',
      fields: [['responseId', 'uuid', 'yes', '`sessionId` is accepted as a deprecated alias.']],
      success: {
        status: 200,
        body: json({
          ok: true,
          response: {
            responseId: '<responseId>',
            assessment: 'self-guided',
            status: 'completed',
            contentVersion: 'structured-content',
            linked: true,
            leadSubmissionId: '<submissionId>',
            sections: {
              discovery: { answers: { focus: ['activation'] } },
              identity: { answers: { 'identity-current': ['deterministic-login'], 'identity-target': ['unified-graph'] } },
              governance: { answers: { status: ['consent:gap', 'data-labels:in-place'] } },
            },
            revs: { discovery: 1, identity: 4, governance: 2 },
            progress: { completed: ['discovery', 'identity', 'governance'] },
            attendees: [{ firstName: 'Ana', lastName: 'Diaz', email: 'ana@example.com', role: 'Analytics lead' }],
            result: RESULT,
            createdAt: NOW,
            updatedAt: NOW,
            completedAt: NOW,
          },
          session: '{ ...the same, with sessionId and "sc-" section keys (deprecated) }',
        }),
      },
      errors: [
        { status: 400, when: 'Bad or missing responseId', body: json({ ok: false, error: 'invalid responseId' }) },
        { status: 404, when: 'No such response', body: json({ ok: false, error: 'not found' }) },
      ],
      curl: curlGet('guided-discovery', 'responseId=<responseId>'),
      fetch: fetchGetExpr("BASE + '/guided-discovery?responseId=' + encodeURIComponent(responseId)"),
    },
    {
      id: 'responses-by-user',
      title: 'Answers for a person',
      method: 'GET',
      summary: '`?op=answers&userId=<uuid>&responseId=<uuid>`. The responses (runs) with the same profile submission (`submissionId`) as the `responseId` you send, or only that response when it has none, newest first, with each question’s text and help text (`help`, empty when the question has none) and each answer labelled from the question bank, plus `notSelected`: the options of an answered question that weren’t picked (for a per-item question, the items picked in its source question that got no answer), with status and result. `result` keeps the stored IDs and adds labels: `readinessLabel`, `headlineLabel`, `nextSteps`, `engagementDetail`, and for each matched capability its `label`, `description` and the answers that matched it (`sectionTitle`, `questionText`, `optionLabel`, `choiceLabel`). The `responseId` is the secret: it must be one of that person\u2019s own responses, so a `userId` alone reads nothing. The person\u2019s other submissions are not included.',
      fieldsLabel: 'Query parameters',
      fields: [
        ['op', '"answers"', 'yes', ''],
        ['userId', 'uuid', 'yes', 'From the profile `create` response.'],
        ['responseId', 'uuid', 'yes', 'A response of this person (the resume token their browser keeps). Opens the runs of its own profile submission only.'],
        ['assessment', 'string', 'no', 'Only runs of this assessment: `self-guided`, `facilitator-led` or `aem-sites`.'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true,
          userId: '<userId>',
          count: 2,
          responses: [
            {
              responseId: '<responseId>',
              assessment: 'self-guided',
              submissionId: '<submissionId>',
              status: 'in_progress',
              progress: { completed: ['discovery'] },
              sections: [
                {
                  section: 'discovery',
                  title: 'Start here · Technology-agnostic',
                  savedAt: NOW,
                  answers: [{ question: 'focus', text: "Where's your focus?", help: 'Pick whichever describes you best right now. Not sure? "Both" works fine.', values: [{ value: 'activation', label: 'Acting on what you know' }], notSelected: [{ value: 'analysis', label: 'Understanding your customers' }, { value: 'both', label: 'Both' }] }],
                },
                {
                  section: 'governance',
                  title: 'Governance & Access',
                  savedAt: NOW,
                  answers: [{ question: 'status', text: 'Sort each control', values: [{ value: 'consent:gap', option: 'consent', optionLabel: 'Consent & Identity Governance', choice: 'gap', choiceLabel: 'Gap for us' }], notSelected: [{ value: 'data-labels', label: 'Data Governance Labels' }, { '...': 'the other controls not sorted' }] }],
                },
              ],
              result: null,
              createdAt: NOW,
              updatedAt: NOW,
              completedAt: null,
            },
            { assessment: 'self-guided', status: 'completed', result: LABELLED_RESULT, '...': 'another run (no responseId)' },
          ],
        }),
      },
      errors: [
        { status: 400, when: 'Missing or malformed userId / responseId', body: json({ ok: false, error: 'userId and responseId are required' }) },
        { status: 400, when: 'Unknown assessment', body: json({ ok: false, error: 'unknown assessment' }) },
        { status: 404, when: 'The responseId does not exist, is not linked to a person, or belongs to someone else (one message for all, so it reveals nothing)', body: json({ ok: false, error: 'not found' }) },
      ],
      curl: curlGet('guided-discovery', 'op=answers&userId=<userId>&responseId=<responseId>'),
      fetch: fetchGetExpr("BASE + '/guided-discovery?op=answers&userId=' + encodeURIComponent(userId) + '&responseId=' + encodeURIComponent(responseId)"),
      notes: [
        'Only the `responseId` you sent is echoed back. Other runs are listed without theirs, because a `responseId` also lets you write answers.',
        'Each value keeps the stored `value` and adds labels by question type: `label` (option or free text); `option`/`optionLabel` + `choice`/`choiceLabel` (choice per option or item); `option`/`optionLabel` + `text` (owner) or `followUp: true`.',
        'Only responses linked to a profile (started with `leadRef`, or linked later) have a `userId`, so unlinked runs never appear. A person who fills in the profile form again gets a new `submissionId`; use a `responseId` from each to read both. Up to 100 runs are returned.',
      ],
    },
  ],
};

// ---------- questions API ----------

const saveExisting = {
  op: 'question-save',
  assessment: 'self-guided',
  question: {
    questionId: 'focus',
    update: true,
    title: "Where's your focus today?",
    help: '',
    required: true,
    options: [
      { key: 'analysis', label: 'Understanding your customers' },
      { key: 'activation', label: 'Acting on what you know' },
      { key: 'both', label: 'Both' },
    ],
  },
  editor: 'jordan.rivera@example.com',
};
const saveNew = {
  op: 'question-save',
  assessment: 'self-guided',
  question: {
    questionId: 'budget-owner',
    section: 'strategy-adoption',
    title: 'Who owns the budget for this migration?',
    type: 'single',
    required: false,
    options: [
      { key: 'marketing', label: 'Marketing' },
      { key: 'it', label: 'IT' },
      { key: 'shared', label: 'Shared' },
    ],
  },
};
const PUBLIC_QUESTION = {
  question: 'focus',
  text: "Where's your focus?",
  type: 'single',
  display: 'cards-single',
  required: true,
  options: [{ key: 'analysis', label: 'Understanding your customers' }, { key: 'activation', label: 'Acting on what you know' }, { key: 'both', label: 'Both' }],
};

const questionsApi = {
  id: 'questions',
  title: 'Questions API',
  action: 'guided-discovery, assessments-admin',
  intro: [
    'The question bank (collection `assessment_questions`) holds every question of an assessment: section, key, full text, answer type and options. The responses API checks answers against it, and the Questions page of this viewer edits it.',
    'Keys are the stable IDs stored with answers: `section` and `question` in `answer` / `save` calls, and option `key`s as values. Keys are fixed once saved; saved options can be relabelled but not removed, and a saved question\'s answer type cannot change.',
    'Changes reach the responses API within about 30 seconds. Scoring thresholds and capability copy come from `lib/scoring-config.json` (facilitator-led uses the self-guided rules, see `lib/scoring-rules.js`).',
    'The separate RFI intake definitions (`profile_questions`) are admin-only reference data. They are editable in the Questions page, but do not change the live self-guided form.',
  ],
  ops: [
    {
      id: 'questions-list',
      title: 'List questions (public)',
      method: 'GET',
      summary: '`?op=questions` on `guided-discovery`. Everything a front end needs to show the questions and post answers, in page order. No authentication; the bank holds no personal data.',
      fieldsLabel: 'Query parameters',
      fields: [
        ['op', '"questions"', 'yes', ''],
        ['assessment', 'string', 'no', '`self-guided` (default), `facilitator-led` or `aem-sites`.'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true,
          assessment: 'self-guided',
          sections: [{ section: 'discovery', title: 'Start here · Technology-agnostic', questions: [PUBLIC_QUESTION, { question: 'notes', text: 'Anything else we should know?', type: 'text', display: 'text', required: false, options: [] }] }],
        }),
      },
      errors: [
        { status: 400, when: 'Unknown assessment', body: json({ ok: false, error: 'unknown assessment' }) },
      ],
      curl: curlGet('guided-discovery', 'op=questions&assessment=self-guided'),
      fetch: fetchGet('guided-discovery', 'op=questions&assessment=self-guided'),
      notes: [
        '`type` tells you how to answer: `single` (one option key), `multiple` (any option keys), `text` (one string, up to 500 characters). Seeded questions can also be `choice per option` (sort, values `optionKey:choiceKey`), `choice per item` (values `itemKey:choiceKey`, items are the options of `itemsFrom`) or `owner per option` (`optionKey=Name`, `optionKey:follow-up`). See Answer value formats.',
        '`choices` (sort and per-item questions) and `itemsFrom` (per-item) appear only when they apply.',
      ],
    },
    {
      id: 'questions-admin-list',
      title: 'List the bank (admin)',
      method: 'GET',
      summary: '`?dataset=questions` on `assessments-admin`. The stored question documents with their bookkeeping fields, in page order. Requires an Adobe IMS user token.',
      fieldsLabel: 'Query parameters',
      fields: [
        ['dataset', '"questions"', 'yes', ''],
        ['assessment', 'string', 'no', '`self-guided` (default), `facilitator-led` or `aem-sites`.'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true,
          dataset: 'questions',
          total: 23,
          count: 23,
          items: [{ assessment: 'self-guided', questionId: 'focus', section: 'discovery', sectionTitle: 'Start here · Technology-agnostic', sectionOrder: 0, order: 0, title: "Where's your focus?", display: 'cards-single', required: true, options: [{ id: 'analysis', label: 'Understanding your customers', '...': '...' }], updatedAt: NOW, updatedBy: 'seed from DA', '...': '...' }],
        }),
      },
      errors: [
        { status: 400, when: 'Unknown assessment', body: json({ ok: false, error: 'invalid assessment' }) },
        { status: 401, when: 'Missing or invalid IMS token (gateway error body)', body: '{ "error": "<gateway message>" }' },
      ],
      curl: curlGet('assessments-admin', 'dataset=questions&assessment=self-guided', ADMIN_CURL_HEADERS),
      fetch: fetchGet('assessments-admin', 'dataset=questions&assessment=self-guided', ADMIN_FETCH_HEADERS),
      notes: [
        'Stored options use `id` (the key) and may carry seeded extras such as `capabilities`, which saving keeps.',
        'Where the two CJA audiences share their questions (the `shared-questions` feature, on in no environment yet), `self-guided` and `facilitator-led` return the same questions, stored under `facilitator-led`, plus `audiences`: the assessment keys that share them. `question-save` under either key changes them for both.',
      ],
    },
    {
      id: 'questions-save',
      title: 'Create or update a question (admin)',
      method: 'POST',
      summary: '`op: "question-save"` on `assessments-admin`. Creates a question, or updates a saved one when `question.update` is true. Requires an Adobe IMS user token.',
      fields: [
        ['op', '"question-save"', 'yes', ''],
        ['assessment', 'string', 'no', '`self-guided` (default), `facilitator-led` or `aem-sites`.'],
        ['question.questionId', 'string', 'yes', 'The key: lowercase letters, numbers and hyphens, up to 64. Fixed once saved.'],
        ['question.update', 'boolean', 'for updates', '`true` to update a saved question (404 if it does not exist). Without it the call creates, and a key that is already used is rejected.'],
        ['question.section', 'string', 'new only', 'Section key. An existing section, or a new one (then `sectionTitle` is required). Ignored on update.'],
        ['question.sectionTitle', 'string', 'new section', 'Up to 120 characters.'],
        ['question.title', 'string', 'yes', 'The full question text, up to 500 characters.'],
        ['question.help', 'string', 'no', 'Up to 1000 characters.'],
        ['question.type', '"single" | "multiple" | "text"', 'new only', 'The answer type. Cannot change once saved.'],
        ['question.required', 'boolean', 'no', 'Defaults to false.'],
        ['question.options', '{key, label}[]', 'yes*', 'Every saved option must still be listed (relabel freely, add new ones). *Not for `text` questions.'],
        ['editor', 'string', 'no', 'Who made the change (stored as `updatedBy`); the viewer sends the signed-in email.'],
      ],
      success: { status: 200, body: json({ ok: true, created: false, question: { questionId: 'focus', title: "Where's your focus today?", '...': '...' } }) },
      errors: [
        { status: 201, when: 'A new question was created (added last in its section)', body: json({ ok: true, created: true, question: { questionId: 'budget-owner', '...': '...' } }) },
        { status: 400, when: 'Field errors (all reported at once)', body: json({ ok: false, errors: { title: 'required', options: 'saved options cannot be removed: both', 'options.2.key': 'duplicate key' } }) },
        { status: 400, when: 'Changing a saved question\'s type', body: json({ ok: false, errors: { type: 'the answer type of a saved question cannot change' } }) },
        { status: 404, when: '`update: true` but no such question', body: json({ ok: false, errors: { questionId: 'not found' } }) },
        { status: 400, when: 'Creating with a key that is already used', body: json({ ok: false, errors: { questionId: 'this key is already used' } }) },
        { status: 409, when: 'Only with the `content-mcp` feature: someone else is changing the same content right now. Nothing was saved', body: json({ ok: false, error: '…', code: 'busy' }) },
        { status: 500, when: 'Only with the `content-mcp` feature: the change could not be stored. `details.restored` tells whether the content was put back as it was', body: json({ ok: false, error: '…', code: 'publish_failed', details: { restored: true } }) },
      ],
      curl: [curlPost('assessments-admin', saveExisting, ADMIN_CURL_HEADERS), '', '# add a question', curlPost('assessments-admin', saveNew, ADMIN_CURL_HEADERS)].join('\n'),
      fetch: fetchPost('assessments-admin', saveNew, ADMIN_FETCH_HEADERS + ', '),
      notes: [
        'There is no delete: stored answers reference question and option keys. A question can be retired instead (`retired: true`, set by drafts and by restoring a version): it is no longer asked, and its answers are kept.',
        'With the `content-mcp` feature every save is also recorded as a version. See Content history and drafts.',
      ],
    },
    {
      id: 'rfi-questions-list',
      title: 'List RFI intake definitions (admin)',
      method: 'GET',
      summary: '`?dataset=profile-questions` on `assessments-admin`. The first read seeds the 13 profile intake fields into `profile_questions`; requires an Adobe IMS user token.',
      fieldsLabel: 'Query parameters',
      fields: [['dataset', '"profile-questions"', 'yes', '']],
      success: {
        status: 200,
        body: json({
          ok: true,
          dataset: 'profile-questions',
          total: 13,
          count: 13,
          items: [{ questionId: 'first-name', field: 'firstName', section: 'rfi-intake', sectionTitle: 'RFI intake', title: 'First name', type: 'text', required: true, options: [], updatedAt: NOW, updatedBy: '' }, { '...': 'one per RFI intake field' }],
        }),
      },
      errors: [
        { status: 401, when: 'Missing or invalid IMS token (gateway error body)', body: '{ "error": "<gateway message>" }' },
      ],
      curl: curlGet('assessments-admin', 'dataset=profile-questions', ADMIN_CURL_HEADERS),
      fetch: fetchGet('assessments-admin', 'dataset=profile-questions', ADMIN_FETCH_HEADERS),
      notes: ['These definitions are for admin reference only; editing them does not change the public intake form.'],
    },
    {
      id: 'rfi-question-save',
      title: 'Update an RFI intake definition (admin)',
      method: 'POST',
      summary: '`op: "profile-question-save"` updates an existing RFI definition. Field identity and type are fixed; saved option keys cannot be removed or changed. Requires an Adobe IMS user token.',
      fields: [
        ['op', '"profile-question-save"', 'yes', ''],
        ['question.questionId', 'string', 'yes', 'The existing RFI definition key.'],
        ['question.update', 'true', 'yes', 'Must be `true`; new RFI fields cannot be added here.'],
        ['question.title', 'string', 'yes', 'Question label, up to 500 characters.'],
        ['question.help', 'string', 'no', 'Help text, up to 1000 characters.'],
        ['question.required', 'boolean', 'no', 'Whether the stored definition is marked required.'],
        ['question.options', '{key, label}[]', 'yes', 'Required for dropdown fields; saved keys must all remain. Text fields have no options.'],
        ['editor', 'string', 'no', 'Who made the change (stored as `updatedBy`).'],
      ],
      success: {
        status: 200,
        body: json({ ok: true, created: false, question: { questionId: 'first-name', field: 'firstName', title: 'Given name', type: 'text', required: true, options: [], updatedBy: 'admin@example.com', '...': '...' } }),
      },
      errors: [
        { status: 400, when: 'Invalid field values or attempting to create a new RFI definition', body: json({ ok: false, errors: { title: 'required' } }) },
        { status: 404, when: '`update: true` but no saved RFI definition has that key', body: json({ ok: false, errors: { questionId: 'not found' } }) },
        { status: 401, when: 'Missing or invalid IMS token (gateway error body)', body: '{ "error": "<gateway message>" }' },
      ],
      curl: curlPost('assessments-admin', {
        op: 'profile-question-save',
        question: { questionId: 'first-name', update: true, title: 'Given name', help: '', required: true, options: [] },
        editor: 'admin@example.com',
      }, ADMIN_CURL_HEADERS),
      fetch: fetchPost('assessments-admin', {
        op: 'profile-question-save',
        question: { questionId: 'first-name', update: true, title: 'Given name', help: '', required: true, options: [] },
        editor: 'admin@example.com',
      }, ADMIN_FETCH_HEADERS + ', '),
      notes: ['This endpoint only edits admin reference data. It does not update the public intake page or its profile validation.'],
    },
  ],
};

// ---------- admin API ----------

const deleteOne = { op: 'delete', dataset: 'assessments', id: '<submissionId>' };
const deleteMany = { op: 'delete', dataset: 'responses', ids: ['<responseId-1>', '<responseId-2>'] };

const adminApi = {
  id: 'admin',
  title: 'Admin API',
  action: 'assessments-admin',
  intro: [
    'Lists and deletes profiles and responses. Returns full records, including personal data, so it requires an Adobe IMS user token from this project\'s org: `Authorization: Bearer <token>` and `x-gw-ims-org-id: <org id>`. This viewer gets both from the Experience Cloud shell.',
    'Datasets: `assessments` (profiles, keyed by `submissionId`) and `responses` (answers, keyed by `responseId`). `guided-discovery` is a deprecated alias for `responses`.',
  ],
  ops: [
    {
      id: 'admin-list',
      title: 'List records',
      method: 'GET',
      summary: 'Newest first (by `createdAt`). Responses come with the linked profile attached as `profile`.',
      fieldsLabel: 'Query parameters',
      fields: [
        ['dataset', '"assessments" | "responses"', 'no', 'Defaults to `assessments`.'],
        ['assessment', 'string', 'no', 'Filter by assessment: `self-guided`, `facilitator-led` or `aem-sites`.'],
        ['status', '"started" | "in_progress" | "completed"', 'no', 'Filter by status.'],
        ['limit', 'integer', 'no', '1 to 500, default 200.'],
        ['skip', 'integer', 'no', 'Records to skip, for paging. Default 0.'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true,
          dataset: 'responses',
          total: 42,
          count: 2,
          items: [{ responseId: '<responseId>', assessment: 'self-guided', status: 'completed', submissionId: '<submissionId>', profile: { email: 'jordan.rivera@example.com', '...': '...' }, '...': '...' }],
        }),
      },
      errors: [
        { status: 400, when: 'Unknown dataset', body: json({ ok: false, error: 'invalid dataset' }) },
        { status: 400, when: 'Unknown status', body: json({ ok: false, error: 'invalid status' }) },
        { status: 400, when: 'Unknown assessment', body: json({ ok: false, error: 'invalid assessment' }) },
        { status: 401, when: 'Missing or invalid IMS token. Sent by the App Builder gateway, so the body is the gateway\'s own error, not the {ok:false} shape.', body: '{ "error": "<gateway message>" }' },
      ],
      curl: curlGet('assessments-admin', 'dataset=responses&assessment=self-guided&status=completed&limit=50&skip=0', ADMIN_CURL_HEADERS),
      fetch: fetchGet('assessments-admin', 'dataset=responses&assessment=self-guided&status=completed&limit=50', ADMIN_FETCH_HEADERS),
      notes: ['`total` counts every match; `count` is the size of this page. Items are the stored documents, including `_id` and `client`.'],
    },
    {
      id: 'admin-profile-answers',
      title: 'Answers for one profile',
      method: 'GET',
      summary: '`?dataset=profile-answers&submissionId=<uuid>`. Every response linked to that profile, newest first, each laid out against the whole question bank: all sections and questions in page order, with labelled values (empty when unanswered). Used by the profile panel. `result` has the same labels as in the public answers API (`headlineLabel`, `nextSteps`, `engagementDetail`, capability `label`/`description`, labelled `reasons`). Each answered question also lists `notSelected`, the options that weren’t picked. `submission` is the profile\u2019s initial form as stored (profile with contact details, consent, source), without the internal `_id` and `client` fields; `null` if the profile was deleted. A run that listed other attendees (facilitator-attendees page) also has `attendees`: `[{firstName, lastName, email, role}]`.',
      fieldsLabel: 'Query parameters',
      fields: [
        ['dataset', '"profile-answers"', 'yes', ''],
        ['submissionId', 'uuid', 'yes', 'The profile.'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true,
          submissionId: '<submissionId>',
          submission: {
            submissionId: '<submissionId>', userId: '<userId>', assessment: 'self-guided', schemaVersion: 1, status: 'started',
            profile: PROFILE,
            consent: { marketingContact: true, version: '2026-adobe-marketing-v1', acceptedAt: NOW },
            source: SOURCE,
            sections: {}, summary: null, createdAt: NOW, updatedAt: NOW, completedAt: null,
          },
          count: 1,
          runs: [{
            responseId: '<responseId>',
            assessment: 'self-guided',
            status: 'completed',
            result: LABELLED_RESULT,
            createdAt: NOW,
            sections: [{
              section: 'discovery',
              title: 'Start here · Technology-agnostic',
              questions: [
                { question: 'focus', text: "Where's your focus?", help: 'Pick whichever describes you best right now. Not sure? "Both" works fine.', type: 'single', values: [{ value: 'activation', label: 'Acting on what you know' }], notSelected: [{ value: 'analysis', label: 'Understanding your customers' }, { value: 'both', label: 'Both' }] },
                { question: 'success', text: 'What does success look like…', help: '', type: 'multiple', values: [], notSelected: [] },
              ],
            }],
          }],
        }),
      },
      errors: [
        { status: 400, when: 'Missing or malformed submissionId', body: json({ ok: false, error: 'invalid submissionId' }) },
        { status: 401, when: 'Missing or invalid IMS token (gateway error body)', body: '{ "error": "<gateway message>" }' },
      ],
      curl: curlGet('assessments-admin', 'dataset=profile-answers&submissionId=<submissionId>', ADMIN_CURL_HEADERS),
      fetch: fetchGet('assessments-admin', 'dataset=profile-answers&submissionId=<submissionId>', ADMIN_FETCH_HEADERS),
    },
    {
      id: 'admin-answers-export',
      title: 'Answers for the CSV export',
      method: 'GET',
      summary: '`?dataset=answers-export&assessment=self-guided`. One entry per profile with a linked response, from its most recently saved run: status, dates, result and every answer as text. `columns` lists the bank questions in page order. The viewer joins it to the profile list for Export CSV.',
      fieldsLabel: 'Query parameters',
      fields: [
        ['dataset', '"answers-export"', 'yes', ''],
        ['assessment', 'string', 'no', '`self-guided` (default), `facilitator-led` or `aem-sites`.'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true,
          assessment: 'self-guided',
          columns: [{ key: 'discovery.focus', section: 'discovery', sectionTitle: 'Start here · Technology-agnostic', question: 'focus', text: "Where's your focus?" }, { '...': 'one per question' }],
          rows: {
            '<submissionId>': {
              runs: 2,
              status: 'completed',
              startedAt: NOW,
              updatedAt: NOW,
              completedAt: NOW,
              completedSections: 3,
              readinessPct: 0.25,
              headline: 'building-your-case',
              engagement: 'medium',
              capabilities: ['Graph-Based Stitching', 'AI Capabilities'],
              answers: { 'discovery.focus': 'Acting on what you know', 'governance.status': 'Consent & Identity Governance: Gap for us' },
            },
          },
        }),
      },
      errors: [
        { status: 400, when: 'Unknown assessment', body: json({ ok: false, error: 'invalid assessment' }) },
        { status: 401, when: 'Missing or invalid IMS token (gateway error body)', body: '{ "error": "<gateway message>" }' },
      ],
      curl: curlGet('assessments-admin', 'dataset=answers-export&assessment=self-guided', ADMIN_CURL_HEADERS),
      fetch: fetchGet('assessments-admin', 'dataset=answers-export&assessment=self-guided', ADMIN_FETCH_HEADERS),
      notes: ['`runs` counts every linked run of the profile; the values come from the most recently saved one. Several values for one question are joined with "; ".'],
    },
    {
      id: 'admin-settings',
      title: 'Settings: AI API key, prompts, wrap-up skill and template',
      method: 'GET / POST',
      summary: 'Backs the viewer\u2019s Settings page. `GET ?dataset=settings` returns whether an Amazon Bedrock API key is saved (and its last four characters), the stored prompts sorted by name, and the wrap-up skill and template. The key is write-only: it is stored encrypted with a public key this action holds, so even this action cannot read it back. Only the action that calls Claude can decrypt it. The wrap-up skill and template are kept per assessment: without `assessment` the shared documents the CJA assessments use (`self-guided`, `facilitator-led`) are read and saved; with `assessment` that assessment\u2019s own. A CJA assessment without its own uses the shared ones; any other assessment (e.g. `aem-sites`) never does, and its wrap-up fails with a 400 until a skill is saved for it. `inUse` names the documents a wrap-up of that assessment uses now (`null` when none).',
      fields: [
        ['op', '"settings-save" | "prompt-save" | "prompt-delete" | "skill-save" | "template-save" | "template-preview"', 'POST', ''],
        ['assessment', 'string', 'no', 'GET, `skill-save` and `template-save`: whose skill/template (`self-guided`, `facilitator-led`, `aem-sites`). Omit for the shared CJA ones. An unknown id is refused with 400.'],
        ['skill', '{ name, text, files? }', 'skill-save', 'The wrap-up skill: name (up to 120 characters), instructions (up to 50,000) and optional resource files `[{ path, text }]`.'],
        ['template.text', 'string', 'template-save, template-preview', 'HTML with `{{field}}` placeholders. `template-save` with `clear: true` removes the template instead.'],
        ['ai.apiKey', 'string', 'settings-save', 'A long-term Amazon Bedrock API key (`ABSK…`). Replaces the saved key.'],
        ['ai.clearKey', 'boolean', 'no', '`true` removes the saved key (send instead of `apiKey`).'],
        ['prompt.promptId', 'uuid', 'no', 'Omit to create a prompt; send it to update one (404 if it doesn\u2019t exist).'],
        ['prompt.name', 'string', 'prompt-save', 'Up to 120 characters.'],
        ['prompt.text', 'string', 'prompt-save', 'Up to 20,000 characters.'],
        ['promptId', 'uuid', 'prompt-delete', 'The prompt to delete.'],
        ['editor', 'string', 'no', 'Who made the change (stored as `updatedBy`).'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true,
          ai: { provider: 'bedrock', hasKey: true, keyHint: 'ABCD', updatedAt: NOW, updatedBy: 'jordan.rivera@example.com' },
          prompts: [{ promptId: '<promptId>', name: 'Executive summary', text: 'Summarize these assessment results…', createdAt: NOW, updatedAt: NOW, updatedBy: 'jordan.rivera@example.com' }],
          assessment: 'aem-sites',
          skill: { name: 'AEM Sites wrap-up', text: '…', files: [], updatedAt: NOW, updatedBy: 'jordan.rivera@example.com' },
          template: null,
          inUse: { skill: 'skill:aem-sites', template: null },
        }),
      },
      errors: [
        { status: 201, when: 'prompt-save created a prompt', body: json({ ok: true, created: true, prompt: { promptId: '<promptId>', '...': '...' } }) },
        { status: 400, when: 'Field errors', body: json({ ok: false, errors: { apiKey: 'a long-term Amazon Bedrock API key starts with ABSK', name: 'required' } }) },
        { status: 400, when: 'Unknown assessment', body: json({ ok: false, error: 'invalid assessment' }) },
        { status: 400, when: 'The server has no encryption key (the API key is refused, never stored in plain text)', body: json({ ok: false, errors: { apiKey: 'the server has no encryption key configured; the key was not saved' } }) },
        { status: 404, when: 'prompt-save or prompt-delete with an unknown promptId', body: json({ ok: false, error: 'not found' }) },
        { status: 409, when: 'Only with the `content-mcp` feature: someone else is changing the same content right now. Nothing was saved', body: json({ ok: false, error: '…', code: 'busy' }) },
        { status: 500, when: 'Only with the `content-mcp` feature: the change could not be stored. `details.restored` tells whether the content was put back as it was', body: json({ ok: false, error: '…', code: 'publish_failed', details: { restored: true } }) },
      ],
      curl: [curlGet('assessments-admin', 'dataset=settings', ADMIN_CURL_HEADERS), '', '# save the API key', curlPost('assessments-admin', { op: 'settings-save', ai: { apiKey: '<ABSK…>' } }, ADMIN_CURL_HEADERS), '', '# add a prompt', curlPost('assessments-admin', { op: 'prompt-save', prompt: { name: 'Executive summary', text: 'Summarize these assessment results…' } }, ADMIN_CURL_HEADERS), '', '# the AEM Sites wrap-up skill', curlGet('assessments-admin', 'dataset=settings&assessment=aem-sites', ADMIN_CURL_HEADERS), curlPost('assessments-admin', { op: 'skill-save', assessment: 'aem-sites', skill: { name: 'AEM Sites wrap-up', text: 'You write the wrap-up…' } }, ADMIN_CURL_HEADERS)].join('\n'),
      fetch: fetchPost('assessments-admin', { op: 'prompt-save', prompt: { name: 'Executive summary', text: 'Summarize these assessment results…' } }, ADMIN_FETCH_HEADERS + ', '),
    },
    {
      id: 'admin-ai',
      title: 'Send to AI',
      method: 'GET / POST',
      summary: '`op: "ai-send"` sends a completed response to Claude on Amazon Bedrock (`us.anthropic.claude-sonnet-5-5`, us-east-2) using the same shared Settings prompt, the response\u2019s assessment\u2019s skill/resources and template, and assessment input as Finish & Wrap Up. Contact details are excluded. It runs in the background (action `ai-analysis`): the reply is `201` with a `queued` analysis; poll `GET ?dataset=ai-analyses&responseId=` until `status` is `done` or `failed`. Replies are stored in `ai_analyses`.',
      fields: [
        ['op', '"ai-send"', 'POST', ''],
        ['responseId', 'uuid', 'yes', 'A completed response. For `GET ?dataset=ai-analyses`, the response whose analyses to list.'],
        ['editor', 'string', 'no', 'Who sent it (stored as `createdBy`).'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true,
          responseId: '<responseId>',
          analyses: [{
            analysisId: '<analysisId>', responseId: '<responseId>', status: 'done', error: '', promptId: '<promptId>', promptName: 'Shared guide', model: 'us.anthropic.claude-sonnet-5-5', output: '…Claude\u2019s reply…', stopReason: 'end_turn', usage: { inputTokens: 1800, outputTokens: 650 }, input: 'Assessment: …\n\n## Start here\n\nQuestion: Where\u2019s your focus?\nAnswer: Understanding your customers\n…', createdAt: NOW, createdBy: 'jordan.rivera@example.com', finishedAt: NOW,
          }],
        }),
      },
      errors: [
        { status: 201, when: 'ai-send queued the analysis', body: json({ ok: true, analysis: { analysisId: '<analysisId>', status: 'queued', '...': '...' } }) },
        { status: 400, when: 'The response is not completed, the wrap-up skill is missing, or no API key is saved', body: json({ ok: false, error: 'only completed assessments can be sent to AI' }) },
        { status: 404, when: 'Unknown responseId', body: json({ ok: false, error: 'not found' }) },
        { status: 409, when: 'An analysis of this response is already queued or running', body: json({ ok: false, error: 'an analysis of this assessment is already running' }) },
        { status: 200, when: 'Failed analyses are listed with a short reason (e.g. the key was rejected); one stuck for 15 minutes is reported as failed', body: json({ ok: true, analyses: [{ status: 'failed', error: 'The API key was rejected by Amazon Bedrock. Replace it on the Settings page.', '...': '...' }] }) },
      ],
      curl: [curlPost('assessments-admin', { op: 'ai-send', responseId: '<responseId>' }, ADMIN_CURL_HEADERS), '', '# poll for the reply', curlGet('assessments-admin', 'dataset=ai-analyses&responseId=<responseId>', ADMIN_CURL_HEADERS)].join('\n'),
      fetch: fetchPost('assessments-admin', { op: 'ai-send', responseId: '<responseId>' }, ADMIN_FETCH_HEADERS + ', '),
    },
    {
      id: 'admin-mcp-access',
      title: 'Copilot access',
      method: 'GET / POST',
      summary: 'Who may manage content through the MCP server for GitHub Copilot. Everyone listed can edit and publish. `GET ?dataset=mcp-access` returns the list; `op: "mcp-access-save"` adds or removes one person per call and returns the new list. `source` is `initial` until a list is first saved in this environment, then `saved`. `hasSignedIn` tells whether the person has used the MCP server; from then on another Adobe account with the same email is refused, until the person is removed and added again. Only in orgs with the `content-mcp` feature.',
      fields: [
        ['op', '"mcp-access-save"', 'POST', ''],
        ['add.email', 'string', 'add or remove', 'The person to add. Up to 200 characters; saved in lower case. The list can have up to 200 people.'],
        ['remove.email', 'string', 'add or remove', 'The person to remove. The last person can\u2019t be removed.'],
        ['editor', 'string', 'no', 'Who made the change (stored as `addedBy`).'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true, people: [{ email: 'jordan.rivera@example.com', addedAt: NOW, addedBy: 'sam.patel@example.com', hasSignedIn: true }], source: 'saved',
        }),
      },
      errors: [
        { status: 400, when: 'Invalid or duplicate email, someone who isn\u2019t listed, a full list, or the last person', body: json({ ok: false, errors: { email: 'This person is already on the list.' } }) },
        { status: 400, when: 'Both or neither of add and remove', body: json({ ok: false, error: 'send either add or remove' }) },
        { status: 404, when: 'The org doesn\u2019t have the content-mcp feature', body: json({ ok: false, error: 'Copilot access is not available in this environment' }) },
      ],
      curl: [curlGet('assessments-admin', 'dataset=mcp-access', ADMIN_CURL_HEADERS), '', '# add a person', curlPost('assessments-admin', { op: 'mcp-access-save', add: { email: 'jordan.rivera@example.com' } }, ADMIN_CURL_HEADERS), '', '# remove a person', curlPost('assessments-admin', { op: 'mcp-access-save', remove: { email: 'jordan.rivera@example.com' } }, ADMIN_CURL_HEADERS)].join('\n'),
      fetch: fetchPost('assessments-admin', { op: 'mcp-access-save', add: { email: 'jordan.rivera@example.com' } }, ADMIN_FETCH_HEADERS + ', '),
    },
    {
      id: 'admin-content-history',
      title: 'Content history and drafts',
      method: 'GET / POST',
      summary: 'The versions of a content item and its one shared draft. `kind` is `questions`, `skill`, `template` or `prompt`, and for an assessment that was added also `assessment` (its name, title, intro and guide output) or `availability`. `GET ?dataset=content-history` lists versions, failed publishes and discarded drafts, newest first and without their content; with `version` it returns that one in full, with `changes` (from the version before it) and `diff` (what restoring it would change now). `GET ?dataset=content-draft` returns the open draft and its changes. `content-publish` makes the draft live, `content-discard` drops it, and `content-restore` publishes an earlier version again as a new one. Restoring questions retires those added since and keeps options added since. Only in orgs with the `content-mcp` feature.',
      fields: [
        ['op', '"content-publish" | "content-discard" | "content-restore"', 'POST', ''],
        ['kind', '"questions" | "skill" | "template" | "prompt"', 'yes', ''],
        ['assessment', 'string', 'questions', 'Omit for the shared skill and template. The prompt is the same for every assessment, so it is ignored there (`shared: true` in the reply).'],
        ['version', 'number or uuid', 'content-restore', 'The version number, or a `versionId`. With `GET ?dataset=content-history` it returns that one version.'],
        ['limit, offset', 'number', 'no', 'Paging of the list: 20 at a time, up to 100. `nextOffset` is null on the last page.'],
        ['versionId, revision', 'uuid, number', 'content-publish, content-discard', 'The draft and the revision of it you have seen, so that nobody\u2019s newer changes are lost.'],
        ['overwrite', '{ version, hash }', 'no', '`content-publish`: confirms that you have seen what changed live. Send `details.liveVersion` and `details.liveHash` from the 409.'],
        ['seenShared', 'string', 'no', '`content-publish`: the `sharedHash` you got with the draft, for a draft that began as a copy of the shared skill or template (it has `baseSharedHash`). Refuses with 409 when the shared one is different now. Without it, that isn\u2019t checked.'],
        ['seen', '{ version, hash }', 'no', '`content-restore`: refuses with 409 when the live content is no longer this. Send `live` from the reply for one version as it is, also when its `version` is null (changed outside the content tools; the hash is then what counts).'],
        ['note', 'string', 'no', 'Up to 500 characters, shown in the history.'],
        ['editor', 'string', 'no', 'Who made the change; the viewer sends the signed-in email.'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true, assessment: 'self-guided', kind: 'questions', shared: false, items: [{ versionId: '<versionId>', version: 4, status: 'published', source: 'save', editor: 'jordan.rivera@example.com', note: '', summary: '1 question changed', recordedAt: NOW, publishedAt: NOW, '...': '...' }], nextOffset: null,
        }),
      },
      errors: [
        { status: 200, when: '`dataset=content-draft`. `draft` and `diff` are null when there is no draft. `sharedHash` is the hash of the shared skill or template in use now, else null; `draft.sharedChanged` is true when it changed after the draft was made from it', body: json({ ok: true, live: { version: 4, hash: '<hash>', '...': '...' }, draft: { versionId: '<versionId>', revision: 2, editor: 'sam.patel@example.com', '...': '...' }, diff: { kind: 'questions', summary: '1 question added', '...': '...' }, conflict: false, liveChanges: null, warnings: [], publishing: null, sharedHash: null }) },
        { status: 200, when: '`content-publish` and `content-restore`', body: json({ ok: true, version: { version: 5, '...': '...' }, diff: { '...': '...' }, warnings: [] }) },
        { status: 409, when: 'The live content changed after the draft was started (`details.diff` shows how), the draft changed, or someone else is publishing (`code: "busy"`)', body: json({ ok: false, error: '…', code: 'conflict', details: { reason: 'live_changed', liveVersion: 5, liveHash: '<hash>', diff: { '...': '...' } } }) },
        { status: 409, when: '`content-publish` with `seenShared`: the shared skill or template is different now. Get the draft again, look at its changes and send the new `sharedHash`', body: json({ ok: false, error: '…', code: 'conflict', details: { reason: 'shared_changed', sharedHash: '<hash>' } }) },
        { status: 400, when: 'Unknown kind or assessment, missing versionId or revision, a `seenShared` that isn\u2019t a hash, content that is no longer valid, or nothing to change', body: json({ ok: false, error: '…', code: 'invalid' }) },
        { status: 404, when: 'No such version or no draft, or the org doesn\u2019t have the content-mcp feature', body: json({ ok: false, error: 'content history is not available in this environment' }) },
        { status: 500, when: 'The content could not be stored. `details.restored` tells whether it was put back as it was', body: json({ ok: false, error: '…', code: 'publish_failed', details: { restored: true } }) },
      ],
      curl: [curlGet('assessments-admin', 'dataset=content-history&assessment=self-guided&kind=questions', ADMIN_CURL_HEADERS), '', '# the open draft', curlGet('assessments-admin', 'dataset=content-draft&assessment=self-guided&kind=questions', ADMIN_CURL_HEADERS), '', '# publish it', curlPost('assessments-admin', { op: 'content-publish', assessment: 'self-guided', kind: 'questions', versionId: '<versionId>', revision: 2 }, ADMIN_CURL_HEADERS), '', '# restore version 3', curlPost('assessments-admin', { op: 'content-restore', assessment: 'self-guided', kind: 'questions', version: 3 }, ADMIN_CURL_HEADERS)].join('\n'),
      fetch: fetchPost('assessments-admin', { op: 'content-restore', assessment: 'self-guided', kind: 'questions', version: 3 }, ADMIN_FETCH_HEADERS + ', '),
      notes: ['A reply too large to send leaves out the version\u2019s content (`contentTooLarge: true`), then the listed lines of the changes, then more and more of the changed questions (`truncated: true`). `summary` always has the full counts.'],
    },
    {
      id: 'admin-assessment-catalog',
      title: 'The list of assessments',
      method: 'GET',
      summary: '`?dataset=assessment-catalog`. Every assessment with its audiences, also the ones added through the MCP server for GitHub Copilot, which this viewer draws its tabs from. An added one has `added: true`, one set of questions, skill and template for both audiences, stored under the key in `questions`, and no score: `result` and the readiness fields are left out of its answers. Only in orgs with the `content-mcp` and `shared-questions` features.',
      fields: [],
      success: {
        status: 200,
        body: json({
          ok: true,
          dataset: 'assessment-catalog',
          assessments: [{
            id: 'adobe-target', name: 'Adobe Target', fullName: 'Adobe Target Assessment', questions: 'adobe-target-facilitator-led', audiences: [{ id: 'adobe-target-self-guided', type: 'self-guided', title: 'Adobe Target (self-guided)' }, { id: 'adobe-target-facilitator-led', type: 'facilitator-led', title: 'Adobe Target (facilitator-led)' }], added: true, published: true, offline: false, guideOutput: 'template',
          }],
        }),
      },
      errors: [
        { status: 200, when: 'The added assessments could not be read. The built-in ones are still listed', body: json({ ok: true, dataset: 'assessment-catalog', assessments: [{ id: 'cja', '...': '...' }], unreadable: true }) },
        { status: 404, when: 'The org doesn\u2019t have both features', body: json({ ok: false, error: 'added assessments are not available in this environment' }) },
      ],
      curl: curlGet('assessments-admin', 'dataset=assessment-catalog', ADMIN_CURL_HEADERS),
      fetch: fetchGet('assessments-admin', 'dataset=assessment-catalog', ADMIN_FETCH_HEADERS),
    },
    {
      id: 'admin-answer-errors',
      title: 'Rejected answers',
      method: 'GET / POST',
      summary: 'Every `400` the Responses API returns for `start`, `save` or `answer` is stored in `answer_errors`, so a page sending a value the server does not accept can be found. Names people typed are masked (`analyst=…`). `GET ?dataset=answer-errors` lists them newest first; `op: "answer-error-delete"` removes one by `errorId`.',
      fields: [
        ['assessment', 'string', 'no', 'GET: only this assessment.'],
        ['op', '"start" | "save" | "answer"', 'no', 'GET: only this request. POST: `"answer-error-delete"`.'],
        ['responseId', 'uuid', 'no', 'GET: only this response.'],
        ['limit / skip', 'number', 'no', 'GET: 1 to 200 (default 100) and the offset.'],
        ['errorId', 'uuid', 'POST', 'The record to delete.'],
      ],
      success: {
        status: 200,
        body: json({
          ok: true, dataset: 'answer-errors', total: 1, count: 1,
          items: [{
            errorId: '<errorId>', op: 'answer', responseId: '<responseId>', assessment: 'facilitator-led', view: 'executive', errors: [{ field: 'roles.answers.owners', message: 'unknown option sponsor' }], page: 'https://landing.adobe.com/…/facilitator.html', userAgent: 'Mozilla/5.0 …', createdAt: NOW,
          }],
        }),
      },
      errors: [
        { status: 200, when: 'answer-error-delete', body: json({ ok: true, deleted: 1 }) },
        { status: 400, when: 'Bad op, responseId or errorId', body: json({ ok: false, error: 'invalid errorId' }) },
        { status: 404, when: 'No such errorId', body: json({ ok: false, error: 'not found' }) },
      ],
      curl: [curlGet('assessments-admin', 'dataset=answer-errors&assessment=facilitator-led', ADMIN_CURL_HEADERS), '', '# delete one', curlPost('assessments-admin', { op: 'answer-error-delete', errorId: '<errorId>' }, ADMIN_CURL_HEADERS)].join('\n'),
      fetch: fetchPost('assessments-admin', { op: 'answer-error-delete', errorId: '<errorId>' }, ADMIN_FETCH_HEADERS + ', '),
    },
    {
      id: 'admin-delete',
      title: 'Delete records',
      method: 'POST',
      summary: '`op: "delete"`. Permanently removes one record (`id`) or up to 100 (`ids`). There is no undo.',
      fields: [
        ['op', '"delete"', 'yes', ''],
        ['dataset', '"assessments" | "responses"', 'no', 'Defaults to `assessments`.'],
        ['id', 'uuid', 'one of', 'The `submissionId` or `responseId` to delete. (Deprecated: `submissionId` / `responseId` in place of `id`.)'],
        ['ids', 'uuid[]', 'one of', '1 to 100 IDs (duplicates are ignored). Every one must be a UUID or nothing is deleted.'],
      ],
      success: { status: 200, body: json({ ok: true, deleted: 1, analysesDeleted: 1 }) },
      errors: [
        { status: 200, when: 'Batch: IDs that were already gone are reported, not an error', body: json({ ok: true, deleted: 1, notFound: ['<responseId-2>'] }) },
        { status: 400, when: 'op is not delete', body: json({ ok: false, error: 'op must be delete' }) },
        { status: 400, when: 'Bad id, or a bad id in ids', body: json({ ok: false, error: 'invalid id' }) },
        { status: 400, when: 'ids empty or more than 100', body: json({ ok: false, error: 'ids must list 1 to 100 records' }) },
        { status: 404, when: 'Single delete: no such record', body: json({ ok: false, error: 'not found' }) },
      ],
      curl: [curlPost('assessments-admin', deleteOne, ADMIN_CURL_HEADERS), '', '# several at once', curlPost('assessments-admin', deleteMany, ADMIN_CURL_HEADERS)].join('\n'),
      fetch: fetchPost('assessments-admin', deleteMany, ADMIN_FETCH_HEADERS + ', '),
      notes: ['Deleting a profile also deletes its LLM log entries (matched by `submissionId` or its linked responses), because they hold a copy of the profile; the reply adds `analysesDeleted`, and `analysesRunning` lists any still queued or running, which are kept. The responses linked to it are not deleted, and deleting a response deletes nothing else.'],
    },
  ],
};

export const SECTIONS = [profileApi, responsesApi, questionsApi, adminApi];

// ---------- walkthrough ----------

export const WALKTHROUGH = {
  intro: 'From a new profile to a scored result and back, in the browser (from an allowed origin). Each step uses the previous step\'s IDs.',
  steps: [
    {
      title: 'Create the profile',
      text: 'Keep `submissionId`; it links the answers to this person.',
      code: [
        "const BASE = '" + BASE_URL + "';",
        "const post = (action, body) => fetch(BASE + '/' + action, {",
        "  method: 'POST',",
        "  headers: { 'Content-Type': 'application/json' },",
        '  body: JSON.stringify(body),',
        '}).then((r) => r.json());',
        '',
        "const { submissionId } = await post('assessments', " + indent(json({ op: 'create', profile: PROFILE, consent: true, source: SOURCE }), 0) + ');',
      ].join('\n'),
    },
    {
      title: 'Start a response linked to it',
      text: 'Pass the profile as `leadRef`. Store `responseId` (the assessment page keeps it in localStorage) to resume later.',
      code: "const { responseId, linked } = await post('guided-discovery', {\n  op: 'start', leadRef: submissionId, source: { source: 'self-guided-page' },\n});\n// linked === true",
    },
    {
      title: 'Answer one question',
      text: 'Only linked responses take answers (unlinked ones get `400`). Discovery focus is a single-choice question: `analysis`, `activation` or `both`.',
      code: "await post('guided-discovery', {\n  op: 'answer', responseId, section: 'discovery', question: 'focus', value: 'activation',\n});",
    },
    {
      title: 'Answer a batch',
      text: 'Up to 50 answers across sections, stored all or nothing. Identity stages are `none`, `deterministic-login`, `cross-channel`, `unified-graph`; governance `status` takes `optionId:choiceId` pairs.',
      code: "const res = await post('guided-discovery', {\n  op: 'answer',\n  responseId,\n  answers: [\n    { section: 'identity', question: 'identity-current', value: 'deterministic-login' },\n    { section: 'identity', question: 'identity-target', value: 'unified-graph' },\n    { section: 'governance', question: 'status', value: ['consent:gap', 'data-labels:in-place'] },\n  ],\n});\nif (!res.ok) console.log(res.errors); // nothing was stored",
    },
    {
      title: 'Complete it',
      text: 'The server scores the answers with the rules in `lib/scoring-config.json`.',
      code: "const { result } = await post('guided-discovery', { op: 'complete', responseId });\n// result.readinessPct, result.headline, result.matchedCapabilities",
    },
    {
      title: 'Resume later',
      text: 'Answers, revisions, progress and the result, with no profile data.',
      code: "const { response } = await fetch(BASE + '/guided-discovery?responseId=' + encodeURIComponent(responseId))\n  .then((r) => r.json());\n// response.sections.discovery.answers.focus -> ['activation']",
    },
  ],
};

// ---------- answer value formats ----------

export const ANSWER_FORMATS = {
  intro: 'Every question stores an array of strings. What each string looks like depends on the question display (the `display` field of `GET ?op=questions`). `-single` displays and sliders take at most one value; unknown questions, options or choices are rejected, except a value already stored for that question of the same response whose option is no longer in the question bank. With `answer`, a single string is the same as a one-item array.',
  rows: [
    ['cards, chips, swipe, inventory, slider', 'option ID', '`"activation"` (discovery / focus), `"unified-graph"` (identity / identity-target)'],
    ['text (free text)', 'the text, at most one value', '`"We plan to migrate in Q3"`'],
    ['per-item (a choice about each picked item)', '`itemId:choiceId`, one per item', '`"evar-product:multiple"`'],
    ['sort (a choice about every option)', '`optionId:choiceId`, one per option', '`"consent:gap"`, `"data-labels:in-place"` (governance / status)'],
    ['owner-cards', '`optionId=owner name` (up to 120 characters), and `optionId:follow-up`', '`"analyst=Pat Lee"`, `"analyst:follow-up"` (roles / owners)'],
  ],
  limits: 'At most 100 values per question, each up to 500 characters. Duplicate values are dropped.',
};
