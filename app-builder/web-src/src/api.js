import actions from './config.json';

// config.json is generated at build time with the deployed action URLs.
const ENDPOINT = actions['marketingprototype/assessments-admin'] || actions['assessments-admin'];

async function call(url, init) {
  if (!ENDPOINT) throw new Error('assessments-admin action URL not found in config.json; run aio app build');
  const res = await fetch(url, init);
  let body = null;
  try { body = await res.json(); } catch (e) { /* non-JSON error page */ }
  if (!res.ok || !body || body.ok === false) {
    const err = new Error((body && (body.error || body.message)) || (body && body.errors ? 'Please fix the highlighted fields.' : `Request failed (${res.status})`));
    err.status = res.status;
    err.errors = (body && body.errors) || null;
    err.code = (body && body.code) || null;
    err.details = (body && body.details) || null;
    throw err;
  }
  return body;
}

const authHeaders = (token, org) => ({ Authorization: `Bearer ${token}`, 'x-gw-ims-org-id': org });

export async function fetchRecords({
  token, org, dataset, assessment, status, limit = 500,
}) {
  const qs = new URLSearchParams({ limit: String(limit), dataset });
  if (assessment) qs.set('assessment', assessment);
  if (status) qs.set('status', status);
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

export async function deleteRecord({ token, org, dataset, id }) {
  return call(ENDPOINT, {
    method: 'POST',
    headers: { ...authHeaders(token, org), 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'delete', dataset, id }),
  });
}

/** Deletes several records in one call; resolves to { deleted, notFound }. */
export async function deleteRecords({
  token, org, dataset, ids,
}) {
  return call(ENDPOINT, {
    method: 'POST',
    headers: { ...authHeaders(token, org), 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'delete', dataset, ids }),
  });
}

/**
 * Every assessment, the ones people added included, as { assessments, unreadable }; null where the server can't have added
 * ones. `unreadable`: the server couldn't read the added ones just now, so they are missing from the list.
 */
export async function fetchCatalog({ token, org }) {
  try {
    return await call(`${ENDPOINT}?dataset=assessment-catalog`, { headers: authHeaders(token, org) });
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/** The question bank for an assessment, in page order. */
export async function fetchQuestions({ token, org, assessment }) {
  const qs = new URLSearchParams({ dataset: 'questions', assessment });
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

/** Creates or updates one question; resolves to { question, created } or rejects with field errors. */
export async function saveQuestion({
  token, org, assessment, question, editor,
}) {
  return call(ENDPOINT, {
    method: 'POST',
    headers: { ...authHeaders(token, org), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      op: 'question-save', assessment, question, editor,
    }),
  });
}

/** The RFI intake definitions shown in the admin Questions page; not used by the public form. */
export async function fetchProfileQuestions({ token, org }) {
  const qs = new URLSearchParams({ dataset: 'profile-questions' });
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

/** Updates one existing RFI intake definition. */
export async function saveProfileQuestion({ token, org, question, editor }) {
  return postAdmin(token, org, { op: 'profile-question-save', question, editor });
}

/** The responses linked to one profile, each laid out against the whole question bank. */
export async function fetchProfileAnswers({ token, org, submissionId }) {
  const qs = new URLSearchParams({ dataset: 'profile-answers', submissionId });
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

/** AI analyses of one response, newest first. */
export async function fetchAnalyses({ token, org, responseId }) {
  const qs = new URLSearchParams({ dataset: 'ai-analyses', responseId });
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

/** Sends a completed response to AI using the shared prompt, skill and template; resolves to { analysis } (queued). */
export async function sendToAi({
  token, org, responseId, editor,
}) {
  return call(ENDPOINT, {
    method: 'POST',
    headers: { ...authHeaders(token, org), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      op: 'ai-send', responseId, editor,
    }),
  });
}

/** Latest-run answers for every profile of an assessment, for the CSV export. */
export async function fetchAnswersExport({ token, org, assessment }) {
  const qs = new URLSearchParams({ dataset: 'answers-export', assessment });
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

/** Settings page: the AI connection (the secret itself is never returned) and stored prompts. */
/** assessment: whose wrap-up skill/template to return; omit for the shared (CJA) ones. */
export async function fetchSettings({ token, org, assessment }) {
  const qs = new URLSearchParams({ dataset: 'settings' });
  if (assessment) qs.set('assessment', assessment);
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

const postAdmin = (token, org, body) => call(ENDPOINT, {
  method: 'POST',
  headers: { ...authHeaders(token, org), 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** ai: { apiKey } saves a new key; { clearKey: true } removes it. The key is never returned. */
export async function saveAiSettings({
  token, org, ai, editor,
}) {
  return postAdmin(token, org, { op: 'settings-save', ai, editor });
}

/** prompt: { promptId? (omit to create), name, text } */
export async function savePrompt({
  token, org, prompt, editor,
}) {
  return postAdmin(token, org, { op: 'prompt-save', prompt, editor });
}

/** skill: { name, text } - the wrap-up skill sent to Claude as the system prompt. */
export async function saveSkill({
  token, org, skill, assessment, editor,
}) {
  return postAdmin(token, org, {
    op: 'skill-save', skill, editor, ...(assessment ? { assessment } : {}),
  });
}

/** The LLM log, newest first, without the long input/output. */
export async function fetchLlmLog({
  token, org, status, trigger, limit = 100, skip = 0,
}) {
  const qs = new URLSearchParams({ dataset: 'llm-log', limit: String(limit), skip: String(skip) });
  if (status) qs.set('status', status);
  if (trigger) qs.set('trigger', trigger);
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

/** One LLM log entry in full: system prompt, prompt, input and output. */
export async function fetchLlmLogEntry({ token, org, analysisId }) {
  const qs = new URLSearchParams({ dataset: 'llm-log', analysisId });
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

/** Answers the public API rejected, newest first. */
export async function fetchAnswerErrors({
  token, org, assessment, op, limit = 100, skip = 0,
}) {
  const qs = new URLSearchParams({ dataset: 'answer-errors', limit: String(limit), skip: String(skip) });
  if (assessment) qs.set('assessment', assessment);
  if (op) qs.set('op', op);
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

export async function deleteAnswerError({ token, org, errorId }) {
  return postAdmin(token, org, { op: 'answer-error-delete', errorId });
}

/** Who may manage content from GitHub Copilot -> { people, source }; rejects with status 404 where that isn't available. */
export async function fetchMcpAccess({ token, org }) {
  const qs = new URLSearchParams({ dataset: 'mcp-access' });
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
}

/** One change per call: add: { email } or remove: { email }; resolves to the new { people, source }. */
export async function saveMcpAccess({
  token, org, add, remove, editor,
}) {
  return postAdmin(token, org, {
    op: 'mcp-access-save', add, remove, editor,
  });
}

// Content history and drafts. kind: 'questions' | 'skill' | 'template' | 'prompt'; without assessment, the shared
// content. All reject with status 404 where the server keeps no history.
const getContent = (token, org, params) => {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== ''));
  return call(`${ENDPOINT}?${qs}`, { headers: authHeaders(token, org) });
};

/** Versions, failed publishes and discarded drafts, newest first -> { items, nextOffset }. */
export async function fetchContentHistory({
  token, org, assessment, kind, limit, offset,
}) {
  return getContent(token, org, {
    dataset: 'content-history', assessment, kind, limit, offset,
  });
}

/** One version -> { version, changes, diff, warnings, live }; `diff` is what restoring it would change now. */
export async function fetchContentVersion({
  token, org, assessment, kind, version,
}) {
  return getContent(token, org, {
    dataset: 'content-history', assessment, kind, version,
  });
}

/** The open draft and its changes -> { live, draft | null, diff, conflict, liveChanges, warnings, publishing }. */
export async function fetchContentDraft({
  token, org, assessment, kind,
}) {
  return getContent(token, org, { dataset: 'content-draft', assessment, kind });
}

/**
 * Makes a draft live. Rejects with details.reason 'live_changed' or 'shared_changed' when what was seen is no longer
 * current: `overwrite` ({ version, hash }) is the live content seen, `seenShared` the hash of the shared content seen.
 */
export async function publishDraft({
  token, org, assessment, kind, versionId, revision, overwrite, seenShared, editor,
}) {
  return postAdmin(token, org, {
    op: 'content-publish', assessment, kind, versionId, revision, overwrite, seenShared, editor,
  });
}

export async function discardDraft({
  token, org, assessment, kind, versionId, revision, editor,
}) {
  return postAdmin(token, org, {
    op: 'content-discard', assessment, kind, versionId, revision, editor,
  });
}

export async function restoreVersion({
  token, org, assessment, kind, version, seen, editor,
}) {
  return postAdmin(token, org, {
    op: 'content-restore', assessment, kind, version, seen, editor,
  });
}

export async function deletePrompt({
  token, org, promptId, editor,
}) {
  return postAdmin(token, org, { op: 'prompt-delete', promptId, editor });
}

export async function deleteLlmEntry({ token, org, analysisId }) {
  return postAdmin(token, org, { op: 'llm-delete', analysisId });
}

export async function rerunLlmEntry({ token, org, analysisId, editor }) {
  return postAdmin(token, org, { op: 'llm-rerun', analysisId, editor });
}

/** template: { text } - the HTML the wrap-up fills with Claude's JSON; clear: true removes it. */
export async function saveTemplate({
  token, org, template, clear, assessment, editor,
}) {
  return postAdmin(token, org, {
    op: 'template-save', template, clear, editor, ...(assessment ? { assessment } : {}),
  });
}

/** The template filled with placeholder text -> { html, fields }; nothing is saved or sent to Claude. */
export async function previewTemplate({
  token, org, template, assessment,
}) {
  return postAdmin(token, org, { op: 'template-preview', template, ...(assessment && { assessment }) });
}
