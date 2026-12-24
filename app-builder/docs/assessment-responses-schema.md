# Assessment responses

The answers someone gives in an assessment: one document per person per assessment run, in collection `assessment_responses`.
- **Code:** `actions/guided-discovery/` (`schema.js` validates, `index.js` serves the API).
- **Profile:** the person and their initial form live in `cja_assessments` (see `cja-assessment-schema.md`). A response only references that record.

## Where the questions come from

Questions live in the **question bank**, collection `assessment_questions`. There's one document per question, in `actions/lib/questions.js`: `{ assessment, questionId, section, sectionTitle, sectionOrder, order, title, help, display, required, options:[{id, label, ...}], choices?, itemsFrom?, retired?, ..., createdAt, updatedAt, updatedBy }`.
- **Editing:** the admin viewer's Questions page (admin op `question-save`). Keys are fixed once saved; saved options can be relabelled but not removed, and the answer type can't change.
- **Retired:** a question with `retired: true` is no longer given to the pages and isn't needed to complete a section or an assessment. The document is never deleted: answers to it are still accepted (older pages may send them), labelled, exported and scored. A question without the field is in use.
- **History:** in orgs with the `content-mcp` feature every save is recorded as a version. See `content-history.md`.
- **Reading:** `GET ?op=questions` on this action (public).
- **Origin:** the bank was seeded on 2026-10-22 from the original section documents (23 questions). The seed script is in git history at tag `eds-final`. On 2026-11-05 the 23 `self-guided` questions were copied to `facilitator-led`; what happens since then depends on the org. With the `shared-questions` feature on (no org has it yet), both CJA audiences use one set of questions, stored under `facilitator-led`, so one edit changes both pages. Without it, each audience has its own stored questions, and a change in `self-guided` doesn't change `facilitator-led`.

## Scoring rules

Each assessment's scoring rules live in `actions/lib/scoring-config.json`, keyed by assessment ID, and are read through `actions/lib/scoring-rules.js`. An assessment exists when it has rules there. `facilitator-led` has no entry of its own: `scoring-rules.js` gives it the `self-guided` rules (`SAME_AS`). The rules are:
- **`sections`:** the sections scored, in order.
- **`readinessFrom`:** the question whose share of picked options is the readiness score (`data-foundations.tracked`).
- **`headlines`:** a band per `minReadiness`, with recommended next steps.
- **`sizes`:** engagement sizes, checked in order with `maxCapabilities` and `maxReadiness`.
- **`capabilities`:** labels and descriptions.

**Signal rules (`aem-sites`).** `"model": "signals"` scores the AEM Sites facilitator-led assessment the way its facilitator page sizes an engagement (the page's `SIGNALS`, `detectSignals()` and `roughSize()`):
- **`capabilities`:** the signals `g1`..`g9`. Each lists `any` answers as `{ section, question, option }` keys and applies when at least `min` of them are picked, or every one with `all: true`. `notIf: "g1"` drops it when that signal applies. `size` is `medium`, `medium-to-large` or `large` (a motion), `add-to-size` or `add-on` (an adjustment), or `to-be-determined` (a check); `indicates` and `motion` are the page's text.
- **Engagement:** the highest motion size among the matched signals (`sizeOrder`), starting from `medium`; `medium-to-large` becomes `large` when an `add-to-size` signal also applies, otherwise `medium`. With no motion signal it is `noMatchSize` (`small`), as on the page.
- **Headline:** the size's `headline` (its likely Adobe Consulting Services category), or `no-signals` when nothing matched. The result also lists `motions`, `adjustments` and `checks` (signal IDs); it has no `readinessPct`.

Change the rules through a PR. `test/aem-sites.test.js` checks the signal rules against `scripts/aem-sites-questions.json`. `test/scoring.test.js` checks them against the real questions (`test/fixtures/self-guided-questions.json`).

Answers are checked against the bank. Option and question IDs are the stable keys: authors can reword labels freely, but shouldn't change or reuse an ID after launch.

## Document

```jsonc
{
  "responseId": "uuid",               // public resume token, unique; kept by the browser (localStorage gd:session)
  "schemaVersion": 2,
  "assessment": "self-guided",        // self-guided | facilitator-led | aem-sites, or an added assessment's <id>-self-guided | <id>-facilitator-led; same value as the profile's assessment
  "view": "executive",                // facilitator-led and aem-sites only: executive | practitioner (the session that ran)
  "userId": "uuid | null",            // the person (cja_users), from the linked profile
  "submissionId": "uuid | null",      // the profile record that handed off (?lead=)
  "status": "started | in_progress | completed",
  "contentVersion": "structured-content",
  "source": { "source": "", "pageUrl": "", "referrer": "", "utm": {} },
  "sections": {
    "<sectionId>": {
      "answers": { "<questionId>": ["<value>", "..."] },
      "rev": 7,                       // client revision; a save with rev <= stored is rejected (409)
      "savedAt": "ISO-8601",
      "contentHash": "16 hex chars"   // fingerprint of the bank section the answers were checked against
    }
  },
  "progress": { "completed": ["<sectionId>", "..."] },
  "attendees": [                      // optional: other people in the session (facilitator-attendees page, orgs with that
    { "firstName": "", "lastName": "", "email": "", "role": "" }   // feature only); up to 11, replaced as a whole on save
  ],
  "result": {                         // computed on the server at complete, and again on later edits; missing for added assessments, which have no score
    "readinessPct": 0.75, "headline": "<headline id>", "engagement": "<size id>",
    "matchedCapabilities": [{ "id": "<capability>", "reasons": [{ "section": "", "question": "", "option": "", "choice": "", "upgrade": true }] }],
    // aem-sites (signal rules): no readinessPct; matchedCapabilities are the matched signals, plus
    // "model": "signals", "motions": ["g1"], "adjustments": ["g4"], "checks": ["g6"]
    "computedAt": "ISO-8601"
  },
  "client": { "userAgent": "" },
  "createdAt": "ISO-8601", "updatedAt": "ISO-8601", "completedAt": "ISO-8601 | null"
}
```

Indexes: `responseId` (unique), `userId + assessment`, `submissionId`, `assessment + status + createdAt`, `source.source`.

## Answer values

Each question stores a list of strings. What a value looks like depends on how the question is displayed:

| Display | Value | Example |
|---|---|---|
| cards, chips, swipe, inventory, slider | option ID | `"activation"` |
| text (free text) | the text, up to 500 characters | `"We migrate in Q3"` |
| per-item (a choice about each picked item) | `itemId:choiceId` | `"evar-product:multiple"` |
| sort (a choice about every option) | `optionId:choiceId` | `"consent:gap"` |
| owner-cards | `optionId=free text` (up to 120 characters), `optionId:follow-up` | `"analyst=Pat Lee"` |

`-single` displays and sliders take at most one value. Unknown questions, options or choices are rejected, with one exception: a value that is already stored for that question of the same response stays accepted when its option is no longer in the bank. It is kept when it is sent again unchanged (or when another answer of the section is saved), dropped when it is sent without it, and refused as a new pick. It is shown with its key as words, and an option that is gone no longer counts for the readiness or capability scoring of the CJA assessment.

## API (`guided-discovery` web action)

| Call | Request | Response |
|---|---|---|
| Start | `POST {op:"start", assessment?, view?, leadRef?, source, contentVersion}` | `201 {responseId, linked}`. `assessment` is `self-guided` (default) or `facilitator-led`; `view` (`executive` or `practitioner`) is required for facilitator-led only; `leadRef` is the profile's `submissionId` |
| Link | `POST {op:"link", responseId, leadRef}` | `200 {linked}` (only if not linked yet) |
| Save | `POST {op:"save", responseId, section, rev, data:{answers}, progress?, attendees?}` | `200 {rev, savedAt}`, `409` if `rev` is stale, `400 {errors}`. `attendees` (alone or with the rest, also after completion) replaces the list: up to 11, `firstName` and `lastName` required (≤100), `email` optional (≤200, an address), `role` optional (≤120), other fields dropped. Only in orgs with the `facilitator-attendees` feature, else `400 {error:'attendees are not available in this environment'}`. Saving only attendees doesn't change the status or result |
| Answer | `POST {op:"answer", responseId, userId?, section, question, value}` or `POST {op:"answer", responseId, userId?, answers:[{section, question, value}, …]}` | `200 {userId, saved:[{section, question}], revs:{section: rev}, savedAt}`, `400 {errors}`, `400` if the response isn't linked to a user, `404` (also when `userId` isn't the response's) |
| Complete | `POST {op:"complete", responseId}` | `200 {result}`; `200` without `result` for an added assessment |
| Questions | `GET ?op=questions&assessment=` | `200 {sections:[{section, title, questions:[{question, text, help?, type, display, required, options:[{key, label}], choices?, itemsFrom?}]}]}`. Added assessments also get `closed`: `true` while they take no new responses (offline, or no questions in use). |
| Answers for a person | `GET ?op=answers&userId=&responseId=&assessment=?` | `200 {userId, count, responses:[{assessment, status, sections:[{section, title, answers:[{question, text, values:[{value, label…}]}]}], result, …}]}`. `responseId` must be one of that person's responses (otherwise `404`) and opens only the runs with the same `submissionId` (only itself when it has none); only that `responseId` is echoed back |
| Resume | `GET ?responseId=` | `200 {response}`: answers, revisions, progress, attendees (`[]` if none), result. No profile data |

An added assessment (see `content-history.md`) takes no `view`. Before its first publish every call answers as for an unknown assessment. While it is offline, `start` answers `400` with `errors.assessment`, except with the `leadRef` of a form for the same assessment that was sent before it went offline. A self-guided one refuses `attendees` with a `400`; the other calls keep working.

### Answering individual questions

`answer` is for callers that post as they go, outside the page's own autosave: a front end on another site, or an integration.

- **Linked responses only.** `answer` only stores answers it can attribute to a person: the response must have a `userId`, so start it with `leadRef` or link it with `op:"link"` first. Otherwise it returns `400 {error:"response is not linked to a user", hint}` and stores nothing. `save` (the page's autosave) still works for unlinked visitors.
- **Optional `userId` check.** Send `userId` to make sure you're writing to that person's response. It must be a UUID (otherwise `400 {error:"invalid userId"}`) and match the response's `userId`; if it doesn't, the reply is `404 not found`, so it doesn't reveal whose response it is. The success reply always includes the response's `userId`.
- **One answer or several.** Send one answer at the top level, or up to 50 in `answers`, across any sections.
- **Merges, doesn't replace.** Each answer sets one question and keeps the section's other answers. `save` replaces the whole section.
- **Values:** `value` is a string or an array of strings, in the formats above. `null` or `[]` clears the question.
- **All or nothing.** Every answer is checked against the published questions first. If any is invalid, nothing is stored and the response lists each error.
- **No revisions to track.** The server bumps each touched section's `rev`. Editing a completed response recalculates `result`.
- **One writer per section.** If the page has the same response open, its next autosave of that section sees the newer revision, then re-sends its own copy of the whole section. Answers posted through `answer` for that section are then overwritten. Use one writer per section at a time.

```bash
curl -X POST "$ENDPOINT" -H 'Content-Type: application/json' -d '{
  "op": "answer", "responseId": "<responseId>", "userId": "<userId>",
  "answers": [
    { "section": "discovery", "question": "focus", "value": "activation" },
    { "section": "identity", "question": "identity-target", "value": "unified-graph" },
    { "section": "governance", "question": "status", "value": ["consent:gap", "data-labels:in-place"] }
  ]
}'
```

Clients from before the rename still work. They send `sessionId` and `sc-<sectionId>` section keys and read `sessionId` / `session`; the action accepts and returns both.

## Migration

`scripts/migrate-gd-sessions.js` copies `gd_sessions` (schema v1) into `assessment_responses`. Run it with `--write`; without it, it's a dry run. It skips responses that already exist and leaves the old collection untouched. It was run on 2026-10-22, copying 17 sessions.
