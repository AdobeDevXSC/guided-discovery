# AGENTS.md

An Adobe App Builder app in `app-builder/`. Read `app-builder/README.md` first, then `app-builder/docs/ci-cd.md` for deploys. There is no EDS site any more (the last version is at tag `eds-final`), so ignore EDS conventions.

## Layout
- `app-builder/actions/`: the web actions (`assessments`, `assessments-admin`, `guided-discovery`, `ai-analysis`, `mcp`, `items`). Shared code is in `actions/lib/`; scoring rules are in `actions/lib/scoring-config.json`.
- `app-builder/web-src/src/`: the React admin viewer (Experience Cloud Shell sign-in): Settings, LLM log, API reference.
- `app-builder/pages-master/guided-discovery.html`: the master of the public assessment page. This is the file the page's owner edits.
- `app-builder/web-src/self-guided.html` and `facilitator.html`: **built** from the master by `node scripts/build-pages.js`. Never edit them by hand. The facilitator page takes `?view=executive|practitioner`.
  - **These copies are for testing only.** The real pages are hosted outside App Builder, on landing.adobe.com. Whatever is deployed from here is not what users see. After a change, the built file is handed to the page's owner to upload there.
  - Because the real pages run on landing.adobe.com, the API must allow that origin (CORS), and the page reaches the API through `API_HOST_OUTSIDE_APP_BUILDER`.
- `app-builder/pages-master/facilitator-attendees.html`: the master of the facilitator page with an attendee list ("Anyone joining you today?") and the workshop feedback questions. `build-pages.js` builds `web-src/facilitator-attendees.html` from it as it is (API base, availability guard, wrap-up code) and writes them back to the master. Only for orgs with the `facilitator-attendees` feature (Marketing). Its questions are in `scripts/facilitator-feedback-questions.json`, seeded into those orgs' databases only.
- `app-builder/web-src/live-questions.snippet.js`: source of the live-questions code the build inserts into the guided discovery master and its two pages. It matches questions and options by key and changes only what differs from the built-in ones. The build fails when a built-in question or option has no place on the page. Update `actions/lib/code-controlled-questions.js` when page code starts or stops controlling a question's text, layout, order or rules.
  - The build fails when a page has a question or option that the seed lacks, or the other way round; different wording only prints a note, and the bank's wording is shown. New sections get page ids starting with `live_`, but answers keep the real section key.
  - The deploy (Parcel) reformats the pages' inline scripts, so anything an action looks for in a page must allow for other whitespace. `scripts/check-built-pages.js` (the `post-app-build` hook) stops a deploy whose built pages can't take the live questions.
- `app-builder/web-src/live-questions-aem.snippet.js`: the same for the AEM Sites page (`pages-master/aem-facilitator.html`), whose code is different. The draft banner and small helpers are taken from `live-questions.snippet.js` by the build. The page stores answers and checks its service signals by its own option texts, so those never change; only the text shown does. Its wording and section titles stay until the question bank's are edited. The build fails when the page and `scripts/aem-sites-questions.json` don't match by key, or a signal names an answer the page doesn't have.
- `app-builder/web-src/wrapup-guide.snippet.js`: source of the wrap-up code the build inserts into both pages (between the `app-builder wrap-up` markers).
- `app-builder/templates/`: the wrap-up deck template and its sample data. `app-builder/docs/`: data models and API formats.

## Environments and deploys
- The app deploys from the same code to two IMS orgs, each with a Stage and a Production namespace: the old org (`adobe-lamont-crook`) and the Marketing org (`acsgrowthmarketing`).
- `app-builder/environments.json` is the only source of org, namespace and host values. Never hard-code them elsewhere.
  - `"primary"` is the cutover switch. It names the org the landing.adobe.com pages and the live data use: the old org until the cutover in `docs/ci-cd.md`.
  - `build-pages.js` takes the pages' `API_HOST_OUTSIDE_APP_BUILDER` (the primary org's Stage by default) and the landing page's environment sections from it.
  - Pages served from App Builder follow the host serving them.
  - An org's optional `"features"` list switches features on for that org only. `"facilitator-attendees"` (Marketing only) enables the attendees page, its landing links and download, and saving `attendees` on responses; elsewhere the page shows "This assessment isn't available in this environment.", the download is a 404 and the API refuses attendees with a 400. Actions read it through `actions/lib/features.js` (by `__OW_NAMESPACE`).
  - An org's optional `"mcpAccess"` list (emails, Marketing only) is who may manage content through the MCP server (`actions/mcp`) until a list is saved in that environment's database. After that only the saved list counts.
- GitHub Actions deploy through the reusable `deploy.yml`.
  - Every branch push deploys Marketing Stage, then the old org's Stage.
  - A merge to `main` deploys Marketing Production, then the old org's Production, each after its own approval.
  - A failed Marketing deploy stops the old org's. `skip_marketing` (a manual run) deploys only the old org.
  - CI uses aio CLI 10.x and runs `aio app deploy`.
- Settings (Claude key, skill, template) and questions live in each environment's database. Copy them between environments with `scripts/copy-settings.js` (`--source-file`/`--target-file`; add-only unless `--update`; use `--dry-run` first). `scripts/copy-data.js` copies people's data for the cutover (add-only).

## Rules
- Run commands from `app-builder/`. Run `npm test` before a PR. After changing the master or `scripts/build-pages.js`, run `node scripts/build-pages.js` and commit the built pages.
- Attendees (`firstName`, `lastName`, `email`, `role`) are saved on the response. Their emails are shown in the admin viewer only: never in the wrap-up guide and never sent to Claude (Claude gets only the count and roles).
- The page's dropdown values (country, primary product, industry) must match the server's lists in `actions/assessments/options.json` exactly. A value the server does not list is rejected with a 400 and the person cannot start.
- The App Builder database holds real people's data. Delete test records only by the explicit IDs you created; never filter deletes by date.
- A valid Adobe sign-in is not permission to manage content. MCP tools go in `actions/mcp/tools/` and are called only through `actions/mcp/registry.js`, which refuses anyone not on the access list (`actions/lib/access.js`; anyone who can use the admin viewer adds and removes people there, under Settings). Mark a tool `open: true` only if any Adobe user may call it. Tools must never read the `ai` settings document (the Claude key) or people's data, and return stored text inside `block()` markers (`actions/mcp/text.js`). Keep the `INSTRUCTIONS` in `actions/mcp/index.js` in step with the tools. `copy-settings.js` never copies the access list.
- Where `content-mcp` is on, write questions, skills, templates and the first prompt only through `createStore()` in `actions/lib/versions.js`, never directly to the collections. Orgs without it save directly and never open `content_versions`.
- MCP tools that change content go through `edit()` in `actions/mcp/drafts.js`. Only `publish_draft` and `restore_version` change live content. Draft, replace, merge and restore codes are opaque: return them, never ask the person for them. The "Rebuild the HTML assessment now?" wording lives only in `actions/mcp/rebuild.js`. Add new tools to `INSTRUCTIONS` and to `VALID` in `test/mcp-edit-tools.test.js`.
- Test guides (`start_test_guide`) are stored only in `content_tests`, through `actions/lib/guide-tests.js` (`DAILY_LIMIT` is there too). Their answers come only from `actions/lib/sample-answers.js`, never from people's data. `ai-analysis` with `test: true` must never read or write `ai_analyses` or responses, and is refused where `content-mcp` is off. Expired tests are deleted by `_id`.
- Preview pages (`actions/mcp/previews.js`) show untrusted HTML in a sandboxed frame. Never add `allow-same-origin`, `allow-popups` or `allow-top-navigation`, and don't loosen the CSP.
- The page preview (`actions/mcp/page-preview.js`) serves our own page with draft questions through the mcp action, with a signing key of its own. It must never save anything: keep both the page's preview mode and the CSP without `connect-src`, and refuse links with `wrapupTest` or `mode`. A page shows drafts there as soon as it is `live: true` in `actions/lib/assessment-pages.js`.
- Templates are untrusted: `actions/lib/template.js` refuses `__proto__`, `prototype` and `constructor`, and limits nesting, render time and output size.
- Questions are retired (`retired: true`), never deleted. Keys that appear anywhere in the history are never given to something else.
- The database's default reads lag about 50 ms behind writes. Open it with `withDb` (`actions/lib/db.js`), which makes `findOne` use the primary; never open it another way in an action. `find` fails with that option, so a list can miss what was just saved.
- Question import is in `actions/mcp/import/`: limits in `limits.js`, rules in `plan.js`. An upload never changes content. Keep the file limit below 1 MB counted as base64, and `fflate` at 0.8.3 or later. When the columns in `actions/lib/question-csv.js` change, update the import and its round-trip tests.
- Question and option keys are stable IDs stored with answers. Never rename or reuse them.
- The CDN in front of web actions turns a 403 into an HTML 503 page, so use 400 or 404 for refusals.
- CORS allows landing.adobe.com, localhost and the action's own host. A page opened from disk (Origin null) is rejected, so test through a local server.
- Keep the Parcel plugins in `package.json` pinned to the version the aio CLI bundles (2.16.4).
- Never commit `.env`, `.env.*`, `.aio`, the credential JSON files (`*-Production.json`, `*-Stage.json`) or `.aws.tmp.creds.json`. Stage files by explicit path, not `git add -A`.
- Wrap-up: Claude (Amazon Bedrock) returns JSON and the server fills the Handlebars template. Without a saved template, Claude's reply is used as it is.
