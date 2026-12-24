# Content history and drafts

In orgs with the `content-mcp` feature (`environments.json`), every change to an assessment's questions, wrap-up skill and template, the shared skill and template, and the shared prompt is a version that can be restored. Other orgs save directly and never open this collection.

The code is `actions/lib/versions.js` (the store), `versions-kinds.js` (how each kind is read and written), `versions-questions.js` (editing and checking questions), `versions-diff.js` and `versions-util.js`. The comment at the top of `versions.js` says how a publish is locked, repaired and undone, and what can still go wrong. People use it on the admin viewer's Questions and Settings pages.

## Collection `content_versions`

The live content stays where it was: `assessment_questions`, `app_settings` and `ai_prompts`, and for added assessments also `assessment_catalog` (below). This collection holds what is around it. `_id` says what a record is, and keeps it unique:

| `_id` | `record` | What it is |
|---|---|---|
| `v:<assessment>:<kind>:<version>` | `history` | A numbered version |
| `d:<versionId>:<revision>` | `history` | A discarded draft |
| `draft:<assessment>:<kind>` | `draft` | The one shared draft |
| `lock:<assessment>:<kind>` | `lock` | Who is changing the item now, until when |

`kind` is `questions`, `skill`, `template` or `prompt`, and for an added assessment also `assessment` or `availability`, where `assessment` is its id. For questions, `assessment` is the key the set is stored under. `assessment` is `*` for the shared skill and template, and always for the prompt.

| Field | Meaning |
|---|---|
| `versionId` | uuid. A published draft's version names it in `fromDraft` |
| `version` | From 1. Missing on a discarded draft |
| `status` | `draft`, `publishing`, `published`, `failed` or `discarded` |
| `source` | `first` (the content before history was turned on), `save`, `publish`, `restore`, `outside` (changed without the store, e.g. by a script), or `withdrawn` (removed again before the assessment was ever live) |
| `content` | The full content. `null` when nothing was saved: restoring it removes the document again |
| `hash` | Fingerprint of the content, without dates and editors |
| `baseVersion`, `baseHash` | The live content it started from |
| `revision` | Drafts: goes up with every save. A save, publish or discard names the `versionId` and `revision` it has seen |
| `editor`, `note` | Who, and why (up to 500 characters) |
| `createdAt`, `updatedAt`, `recordedAt`, `publishedAt`, `publishedBy` | ISO dates, and who published |
| `restoredFrom` | The version a restore brought back |
| `moved` | Questions: the keys of the questions someone moved, so a swap of two neighbours names the right one. Missing on older records, where the tools say the two changed places |
| `discardedBy` | Who discarded a draft. Missing on drafts discarded before this was stored |
| `newKeys` | Question and option keys this version added. They are never given to anything else, even if the publish failed |
| `previous`, `verified`, `undoing`, `leftAlone`, `kept`, `error` | Used while a publish is running or being undone |

The first change to an assessment's questions also adds the index `{ assessment: 1, updatedAt: -1 }` to `assessment_responses` and `cja_assessments`. When a publish is undone, the store uses it to look for answers to what the publish added. It reads each of those responses by its id, also the ones a list doesn't show yet, and doesn't rely on their times. If an option was added to a question with more than 200 recent answers, or the responses can't be read, what was added counts as answered and is kept.

Lists read from the App Builder database can be some 50 ms or more behind. The store doesn't rely on them: it reads the records and live documents it needs one by one, which is always current. Only the history list itself is shown as it was read, so a change made a moment ago can be missing from it until it is loaded again. The Questions page and the tools that only show questions fall back to the plain list if reading them one by one fails; saving, publishing and copying don't.

The AI service's API key is never read or stored here.

## Rules

- A restore is a new version. Questions added since are retired and options added since are kept, because people may have answered them.
- A caller confirms having seen the live content with its `version` and `hash`. After a change outside the store `version` is null until the next change records it, and the hash alone counts.
- What `copy_from_stage` brings to Production is an ordinary draft in Production's own history, by the person who copied it. Stage's history is not copied, and only what is published on Stage is.
- A copied question keeps its Stage key (`SAME_ENVIRONMENTS` in `lib/versions.js`). A key from a draft that was thrown away on Production can be used again for that same question (same section, same answer type). This holds only for the copied questions that are still in the draft, not for what people add to that draft afterwards. In every other case a key from the history is never used again.
- The prompt followed is the one in use: the first by name. When another one becomes first, that is recorded as an outside change.
- `scripts/copy-settings.js` and seeding write the live content directly. The next change records that as an outside change, and an open draft is then in conflict.

## Questions shared by two audiences

In orgs with the `shared-questions` feature (`environments.json`, none yet), all audiences of an assessment use one set of questions (`actions/lib/question-sets.js`). The store turns the audience's key into the key of the set first, so there is one draft, one lock and one history whichever key is given: for CJA the one under `facilitator-led`.

- The history the CJA self-guided questions had before stays in the collection and isn't used. `show_history` says so. If the feature is switched off again, that set and its history are used again as they were.
- An open draft of the old self-guided set isn't used either. Publish or discard it before switching the feature on.
- A publish of the old set that was interrupted before the switch is still repaired.
- An option is kept after a failed publish if somebody of either audience chose it.

## Assessments that people added

In orgs with both the `content-mcp` and `shared-questions` features (none yet), people add assessments through the MCP server. `catalog.json` keeps CJA and AEM Sites; the others exist only in the database. `actions/lib/assessment-catalog.js` puts them together.

- The live collection `assessment_catalog` has two documents for each: `about:<id>` (`name`, `title`, `intro`, `guideOutput`: `template` or `plain`) and `availability:<id>` (online or offline). They are the kinds `assessment` and `availability` of the store, so they have drafts, a history and restore like the rest.
- `id` is made from the name and never changes. An id that was ever used isn't given out again, also when its draft was discarded. The keys of the audiences are `<id>-self-guided` and `<id>-facilitator-led`. The one set of questions, the one skill and the one template are stored under `<id>-facilitator-led`.
- An assessment is public when `about:<id>` is live. The first publish (`publish_assessment`) writes the questions, the skill and the template first and `about:<id>` last, so nothing is public before it is complete. If it stops halfway, calling it again goes on. Until then the parts can't be published one by one. Later changes are.
- Discarding an assessment that was never live (`withdrawUnpublished`) also removes the parts that an interrupted publish already saved. The history keeps a copy, with a version whose `source` is `withdrawn`. It holds the assessment's lock and checks before every write that it was never live. Its draft goes last, so an interrupted discard goes on when it is called again.
- Version 1 of each part is the empty start and can't be restored, because a live assessment needs all its parts.
- Two people who create almost the same name at once: the newer draft is taken away again. If both stay after all, neither can be published until one is renamed.
- Offline: nobody can start (400), except who sent the contact form before that, but responses that exist can be read, saved and completed. Nothing is deleted.
- Actions open the database with `withAssessments`, which reads the added assessments they need for that request only. Nothing is kept between requests, so all containers answer the same. If the list can't be read, CJA and AEM Sites work as usual and an added assessment gives a 500.

## Copies of a shared skill or template

A draft of an assessment's own copy that was started from the shared skill or template stores `baseSharedHash`. `getState` sets `draft.sharedChanged` when the shared one is different now. `publish` takes `seenShared` and refuses with `shared_changed` when it doesn't match; without `seenShared` nothing is checked. `rebase` in `saveDraft` accepts `sharedHash`.

In the admin API, `GET ?dataset=content-draft` returns `draft.sharedChanged` and `sharedHash`: the hash of the shared content used now, or null when the assessment has its own or there is none. `POST` `content-publish` takes `seenShared` (that `sharedHash`; anything that isn't a hash is a 400) and replies with a 409 whose `details` are `{ reason: 'shared_changed', sharedHash }` when the shared content is no longer that. The viewer always sends it for a draft with `baseSharedHash`. After that 409 it loads the draft again, shows how it differs from the shared content now, and asks to confirm.
