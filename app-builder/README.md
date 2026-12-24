# Guided Discovery app (Adobe App Builder)

The Guided Discovery assessments for CJA and AEM Sites: the public assessment pages, the APIs they save to, and an admin viewer, all on Adobe App Builder with the App Builder database. Run every command from this folder.

An assessment is a product. It has one set of questions and up to two audiences, self-guided and facilitator-led. The audiences ask the same questions; only fixed parts of the page differ, such as the attendee list on the facilitator page. `actions/assessments/catalog.json` lists them:

| Assessment | Questions stored under | Audience | Name | Key |
|---|---|---|---|---|
| CJA (Customer Journey Analytics) | `facilitator-led` | self-guided | CJA self-guided assessment | `self-guided` |
| | | facilitator-led | CJA facilitator-led assessment | `facilitator-led` |
| AEM Sites | `aem-sites` | facilitator-led | AEM Sites facilitator-led assessment | `aem-sites` |

Everything except the questions belongs to an audience and is stored under its key: responses, skill, template and page. AEM Sites has no self-guided audience yet.

**One set of questions is a feature, `shared-questions`, and no org has it yet.** Until an org has it (`"features"` in `environments.json`), each key there has its own stored questions, and a change to the CJA self-guided ones doesn't change the facilitator-led ones. With it, both CJA audiences read and write the set stored under `facilitator-led`; the stored `self-guided` set stays as it was and is no longer used. All code that reads or writes questions gets the stored key from `actions/lib/question-sets.js`. How to switch it on is in `docs/ci-cd.md`.

**Environments.** The app deploys from the same code to two Adobe IMS orgs, each with a Stage and a Production
workspace. Each workspace has its own endpoint and its own database: settings, questions and responses are not shared.
The orgs, namespaces and hosts are listed in [`environments.json`](environments.json), and only there. Never hard-code
a host. `"primary"` names the org the live pages use:
- **the old org** (`adobe-lamont-crook`, project 157OchreTakin) is the primary today;
- **the Marketing org** (`acsgrowthmarketing`, project 575DarkUrial) is a warm standby until the cutover in `docs/ci-cd.md`.

Hosts are `https://<namespace>.adobeio-static.net`, and the API base is `<host>/api/v1/web/marketingprototype/<action>`.
Every branch push deploys both orgs' Stage, and `main` deploys both orgs' Production (see `docs/ci-cd.md`). The admin
app's API reference shows the endpoint of the environment it is opened from. The URLs below use `<stage host>`, the
primary org's Stage host.

The public environment landing page is served at `/` on every host. It links to the self-guided and facilitator assessments of the Stage and Production environments of one org: the org whose host serves the page (on any other host, such as localhost, the primary org). People can't choose the org. Its admin viewer links open Experience Cloud Shell with that IMS org selected. `build-pages.js` generates one section per org from `environments.json`, and a script on the page keeps only the right one. The admin UI is at `/admin.html` and requires sign-in.

| Piece | Where |
|---|---|
| CJA self-guided page | `web-src/self-guided.html`, served at `<stage host>/self-guided.html` (no sign-in) |
| CJA self-guided page with the shared questions | `web-src/self-guided-shared.html`, only for orgs with `"features": ["shared-questions"]` in `environments.json` (no org has it yet). It asks the same questions as the practitioner view of the page with attendees, because both are built from `pages-master/facilitator-attendees.html`; only the parts between `>>> facilitator only` and `<<< facilitator only` lines in the master are left out ("Anyone joining you today?" and the expert view), and a few lines are worded for one person (`SELF_GUIDED` in `scripts/build-pages.js`). The build stops when a visible text still talks about a facilitator, workshop or session. It saves as `self-guided`. In those orgs `assessment-page?assessment=self-guided`, the download and the landing page use it; everywhere else they use `self-guided.html`, and the new page shows "This assessment isn't available in this environment." (it opens on localhost for testing). |
| CJA facilitator-led page | `web-src/facilitator.html`, served at `<stage host>/facilitator.html`. The link picks the session: `?view=practitioner` (the default) or `?view=executive`; each saves as assessment `facilitator-led` with that `view`, and shows the pages of that version. |
| CJA facilitator-led page with attendees | `web-src/facilitator-attendees.html`, built from `pages-master/facilitator-attendees.html` (the master as it is, plus the API base, an availability guard, the wrap-up code and the live-questions code). Same views and assessment (`facilitator-led`) as the facilitator page, plus a list of up to 11 other attendees (name, email, role) saved on the response (`POST {op:'save', attendees}`), shown on the wrap-up guide's cover (names and roles) and in the admin viewer (with emails). Only for orgs with `"features": ["facilitator-attendees"]` in `environments.json` (Marketing): the landing page links there instead of `facilitator.html`, its API host outside App Builder is that org's, and on another org's host it shows "This assessment isn't available in this environment." Its extra questions are in `scripts/facilitator-feedback-questions.json` (seed them into those orgs only: `node scripts/seed-questions.js --file <workspace>.json --questions scripts/facilitator-feedback-questions.json --dry-run`). |
| Page of every added assessment | `web-src/standard-assessment.html`, built from `pages-master/standard-assessment.html`. One page for any assessment without a page of its own: it has no questions, so `assessment-page` adds the published ones and fills `#assessment-config` (key, audience, name, title, intro, attendees, API address, `closed`). It has the usual details form, one screen per section, a review of the answers and the wrap-up guide, and shows no score. Facilitator-led adds only "Anyone joining you today?". Without that data it shows "This assessment isn't available." and saves nothing; with `closed` only people who already started can go on. It saves with `source` `app-builder:/standard-assessment.html`. |
| Download assessment HTML | The landing page's download icons return the selected environment's current standalone page as an attachment: `self-guided.html` and `facilitator.html`, or in orgs with those features `self-guided-shared.html` and `facilitator-attendees.html`. In orgs with `content-mcp` the copy has the published questions. The downloaded copy is configured to use that environment's API when hosted elsewhere. |
| Page master | `pages-master/guided-discovery.html` is the source of `web-src/self-guided.html` and `web-src/facilitator.html` (the pages with attendees and with the shared questions are built from `pages-master/facilitator-attendees.html`). They are built from it with `node scripts/build-pages.js` (App Builder's API base, taken from `environments.json`, and the wrap-up code are added there); change the master or the script and rebuild, never edit the built pages. A test fails if they are out of date. |
| Admin viewer (profiles, questions, API reference) | `web-src/src/`, opened through Experience Cloud: `https://experience.adobe.com/?devMode=true&orgId=<shell org>#/@<shell org>/custom-apps/?localDevUrl=<host>/admin.html` (the landing page has each environment's link) |
| Profiles API | `actions/assessments`: the assessment's initial form (`cja_assessments`, people in `cja_users`) |
| Responses API | `actions/guided-discovery`: answers, progress and results (`assessment_responses`), plus `GET ?op=questions` |
| Admin API | `actions/assessments-admin`: lists, deletes, the question bank, exports; needs an Adobe IMS token (`require-adobe-auth`) |
| Content MCP | `actions/mcp`, at `<host>/api/v1/web/marketingprototype/mcp`: an MCP server for GitHub Copilot with Adobe sign-in. Its reading tools are `who_am_i` (who is signed in and whether they have access), `list_assessments`, `show_questions`, `show_skill`, `show_prompt`, `show_template`, `explain_scoring` (`actions/lib/scoring-explain.js` works it out from the scoring rules and code) and `list_question_downloads`, which gives links to the same question CSV files as the viewer. Those links (`GET <mcp>/downloads/<file>/<expires>/<signature>`, `actions/mcp/downloads.js`) are signed, need no sign-in and stop working after 15 minutes. To import a CSV or Excel file, `get_question_upload_link` gives a link that takes one file (at most 700 KB, within 15 minutes), `preview_question_import` shows by row what the file changes, and `import_questions` saves exactly that preview to a draft. If one row has a problem, nothing is saved. Questions missing from the file stay as they are. A CSV must be saved as "CSV UTF-8", and a question can have at most 100 options. Uploads and previews (`content_imports`) work for an hour, only the latest 5 of each person are kept, and expired ones are deleted the next time someone imports. The editing tools change questions, skills, the prompt and templates. Every change is saved to a draft first, and the reply says that visitors don't see it yet and that a yes to the rebuild question publishes it. Trying to change a score, a key or an unknown assessment is refused in plain words (`actions/mcp/plain-refusals.js`); only `publish_draft` and `restore_version` change what is live, and earlier versions can be restored. When live or shared content changes under an open draft, `show_draft` explains it and the person chooses: publish anyway, add the newer changes and call `confirm_merged_draft`, or discard. For each of those changes it says whether the draft already has it, or publishing would undo or keep it (`actions/mcp/carried.js`). Scoring is read only and questions are retired, never deleted. To try content out before it goes live, `show_template_preview` fills the draft or live template with sample text, without Claude, and `start_test_guide` has Claude write a wrap-up guide from made-up answers (`actions/lib/sample-answers.js`), using drafts where there are any; `show_test_guide` says whether it is ready. Both give links (`GET <mcp>/previews/<template|guide>/<ref>/<expires>/<signature>`, `actions/mcp/previews.js`) that are signed, need no sign-in and stop working after 15 minutes. A test guide uses Claude, so each person can start 5 a day (UTC); one that never reached Claude doesn't count. Test guides run in `ai-analysis` with `test: true` and are kept for 24 hours in their own collection, `content_tests`, so they never appear in the viewer, exports or the LLM log. Expired ones are deleted the next time someone starts a test. `show_page_preview` gives links to the assessment page with the draft questions in it, one for each page and view of the assessment that this environment has (`actions/mcp/page-preview.js`, at `/previews/page/`). The page is marked Draft, makes no API calls and can't connect to anything, so nothing is saved and no guide is made; Facilitator Notes don't open there. Its links also stop working when the draft is changed, published or discarded. Without a draft it gives the live page's link. The tools never return the AI settings, people's data or the access list. Anyone with an Adobe account can sign in, so every tool not marked `open` is refused to people who aren't on the environment's access list (`actions/lib/access.js`, anyone who can use the admin viewer adds and removes people there, under Settings, Copilot access). Until a list is saved there, the org's `mcpAccess` in `environments.json` is used. Tools are files in `actions/mcp/tools/`; `actions/mcp/registry.js` describes them. Only for orgs with the `content-mcp` feature in `environments.json` (Marketing), whose landing page has the steps to add it to Copilot |
| Question bank | `assessment_questions`, edited on the viewer's Questions page (`actions/lib/questions.js`). The page also downloads an assessment's questions, and a blank template for a new assessment, as CSV (`actions/lib/question-csv.js`). Each section has one title there, the one visitors see. Files downloaded earlier, with the saved titles, still import without changes |
| Assessment page with the current questions (orgs with the `content-mcp` feature) | `actions/assessment-page`: `GET <host>/api/v1/web/marketingprototype/assessment-page?assessment=self-guided` (or `?assessment=facilitator&view=executive|practitioner`, `?assessment=facilitator-attendees&view=executive|practitioner` for the page with attendees, or `?assessment=aem-facilitator&view=executive|practitioner` for AEM Sites) serves the built page with the question bank's current questions (`actions/lib/live-questions.js`); 404 in other orgs. In orgs with the `facilitator-attendees` feature, `?assessment=facilitator` (and its download) gives the page with attendees, because the plain page can't ask all of their questions. Published changes show within about a minute. If the database can't be read, the page uses its built-in questions. New questions show in both facilitator views, unless the view doesn't have their section; the attendees page's own questions are left out of the plain facilitator page by key. The attendees page shows them all; it keeps its own wording for each industry, business type and stage until the question bank's wording is edited (`web-src/live-questions-attendees.snippet.js`), and is a 404 in orgs without the `facilitator-attendees` feature. The AEM Sites page has its own code for this (`web-src/live-questions-aem.snippet.js`): it keeps its own section titles and wording until the question bank's are edited, new questions show for both audiences, and new sections are numbered from 10. `assessment-download` returns the same page as a snapshot |
| Content history and drafts (orgs with the `content-mcp` feature) | `actions/lib/versions*.js`, stored in `content_versions`; details in [docs/content-history.md](docs/content-history.md). Every change to an assessment's questions, skill and template, and to the shared prompt, is kept as a version. On the viewer's Questions and Settings pages, History shows who changed what, restores an earlier version, and publishes or discards an open draft |
| RFI intake definitions | `profile_questions`, seeded on first admin read and editable in the Questions page's RFI intake section; reference only and not connected to the public form |
| Scoring rules | `actions/lib/scoring-config.json`, used by `actions/lib/scoring.js` |
| Settings (AI API key, shared prompt, skill and template) | the viewer's Settings page: `app_settings` and `ai_prompts`, via `actions/lib/settings.js`. The API key is stored encrypted and never returned. Send to AI and Finish & Wrap Up use the same prompt, skill/resources and template. The skill and template are per assessment (keys `skill:<assessment>` / `template:<assessment>`, picked on the Settings page); the two CJA assessments fall back to the shared `skill` / `template`, the AEM Sites one never does |
| AI analyses | `ai_analyses`: one record per Send to AI or Finish & Wrap Up, with the input sent, the prompt, and Claude's reply. Both entry points build the same request via `actions/lib/guide.js`; analysis runs in the non-web `ai-analysis` action via `actions/lib/ai.js` |
| Rejected answers | `answer_errors`: every 400 from `start`, `save` or `answer` (field and reason, names masked), shown on the viewer's Errors page (`actions/lib/answer-errors.js`) |

Docs:
- [docs/cja-assessment-schema.md](docs/cja-assessment-schema.md): profiles
- [docs/assessment-responses-schema.md](docs/assessment-responses-schema.md): responses, questions, scoring and answer formats
- The viewer's **API reference** page: every operation, with curl and fetch examples

**Assessments that people added.** In orgs with both `content-mcp` and `shared-questions` (none yet), people on the access list create whole assessments by chatting with Copilot, without a deploy. Such an assessment lives in the database, not in `catalog.json`: one set of questions, one skill and one template for two audiences (`<id>-self-guided` and `<id>-facilitator-led`), no score, and single choice, multiple choice and free text questions only. The tools are `create_assessment`, `show_assessment_status` (what is still missing), `update_assessment` (name, title, introduction, guide output), `publish_assessment` (the first time, everything together) and `set_assessment_availability` (offline and back) in `actions/mcp/tools/assessments.js`; all other tools work for it too. It needs at least one question, a skill, and a template or the choice for plain guide output, where Claude lays out the guide itself. Its page is `assessment-page?assessment=<key>`. How it is stored: [docs/content-history.md](docs/content-history.md).

**For content owners:** [docs/content-guide.md](docs/content-guide.md) explains in plain language how to manage the assessments with GitHub Copilot.

## Working on it

- **The public assessment page** is one self-contained HTML file: its own page code, plus an "App Builder sync" block at the end that talks to the APIs. The root landing page links to the assessments and admin viewer.
- **Tests:** `npm test` (Jest) covers scoring and answer validation against a fixture of the real questions (`test/fixtures/self-guided-questions.json`). Re-export the fixture when the question bank changes.
- **Browser checks:** a page opened on localhost still saves to a real Stage. Start the browser with `localBrowser` (`test/fixtures/local-browser.js`), which reaches only localhost and can answer the API calls itself.
- **Deploy:** GitHub Actions deploys both orgs (`docs/ci-cd.md`). By hand: `aio app deploy` (actions and web), or `--no-web-assets` / `--no-actions` for one half.
- **From Stage to Production, for content people:** `prepare_stage_copy` on Stage's MCP server gives a code that works for 15 minutes. With it, on Production's MCP server, `show_stage_comparison` compares what is published on the same org's Stage with what is live on Production, and `copy_from_stage` saves the chosen parts as drafts on Production (`actions/mcp/tools/stage.js`, `actions/mcp/stage/`). Nothing goes live until it is published as usual. The person needs both servers connected in Copilot, and access on both. No sign-in goes from one to the other, only the code. When to use this and when the script below: `docs/ci-cd.md`.
- **Between environments, for developers:** `scripts/copy-settings.js` copies settings, prompts and (with `--questions`) the question bank. `scripts/copy-data.js` copies people's data for the cutover. Both take `--source-file` / `--target-file` workspace files and `--dry-run`, and never delete.
- **Allowed browser origins** are in `actions/lib/cors.js`: `landing.adobe.com`, this app's static host, localhost and 127.0.0.1. Calls without an `Origin` header (curl, servers) are accepted.
- Hosting a downloaded assessment on another domain requires adding that exact origin to `actions/lib/cors.js` and deploying the change; the download itself does not broaden API access.
- **AI API key (Amazon Bedrock):** a long-term Bedrock API key (`ABSK…`); calls go to Claude (`anthropic.claude-opus-5-5`) on `bedrock-runtime` in us-east-2 (`actions/lib/ai.js`). It's entered on the Settings page and stored on the server, in `app_settings`, encrypted with RSA-OAEP. `AI_KEY_PUBLIC` in `.env` goes to `assessments-admin`, which can encrypt a new key but can't read a saved one. `AI_KEY_PRIVATE` goes only to `ai-analysis`, the action that calls Claude server to server. Keep both values, and the same across deploys: with a new pair, the saved API key can't be read and must be re-entered. Without `AI_KEY_PUBLIC` the page refuses to save a key. To generate a pair (base64 DER, one line each): `node -e "const {publicKey:p,privateKey:k}=require('crypto').generateKeyPairSync('rsa',{modulusLength:3072});console.log('AI_KEY_PUBLIC='+p.export({type:'spki',format:'der'}).toString('base64')+'\nAI_KEY_PRIVATE='+k.export({type:'pkcs8',format:'der'}).toString('base64'))"`. Use a key made for this app, with Bedrock access to Claude Opus 5.5 in us-east-2 only. Short-term Bedrock keys expire within 12 hours and are too long to store.
- **Admin credentials:** `assessments-admin` (wrapped by `require-adobe-auth`) and `guided-discovery` read their database credentials from `inputs` in `app.config.yaml`, which come from `.env`: `ADMIN_IMS_CLIENT_ID`, `ADMIN_IMS_CLIENT_SECRET`, `ADMIN_IMS_ORG_ID`, `ADMIN_IMS_SCOPES` (comma-separated). These are the workspace's OAuth Server-to-Server values.
- **Maintenance scripts** in `scripts/` use the same `.env`: `backfill-user-ids.js` and `migrate-gd-sessions.js`. Both default to a dry run; add `--write` to apply.
- **After a fresh clone:** `npm ci`, `aio login`, then `aio app use <workspace>.json` (download it from Developer Console; it holds secrets and is git-ignored) to recreate `.env` and `.aio`.
- **Node:** 20.12+ (22 recommended). Parcel plugins are pinned to 2.16.4 to match aio-cli 10.x.
- **Leftover scaffold:** `actions/items` is a scaffold endpoint from the App Builder template.

## Original generated notes

Welcome to my Adobe I/O Application!

## Setup

- Populate the `.env` file in the project root and fill it as shown [below](#env)

## Local Dev

- `aio app run` to start your local Dev server
- App will run on `localhost:9080` by default

By default the UI will be served locally but actions will be deployed and served from Adobe I/O Runtime. To start a
local serverless stack and also run your actions locally use the `aio app run --local` option.

## Test & Coverage

- Run `aio app test` to run unit tests for ui and actions
- Run `aio app test --e2e` to run e2e tests

## Deploy & Cleanup

- `aio app deploy` to build and deploy all actions on Runtime and static files to CDN
- `aio app undeploy` to undeploy the app

## Config

### `.env`

You can generate this file using the command `aio app use`. 

```bash
# This file must **not** be committed to source control

## please provide your Adobe I/O Runtime credentials
# AIO_RUNTIME_AUTH=
# AIO_RUNTIME_NAMESPACE=
```

### `app.config.yaml`

- Main configuration file that defines an application's implementation. 
- More information on this file, application configuration, and extension configuration 
  can be found [here](https://developer.adobe.com/app-builder/docs/guides/appbuilder-configuration/#appconfigyaml)

#### Action Dependencies

- You have two options to resolve your actions' dependencies:

  1. **Packaged action file**: Add your action's dependencies to the root
   `package.json` and install them using `npm install`. Then set the `function`
   field in `app.config.yaml` to point to the **entry file** of your action
   folder. We will use `webpack` to package your code and dependencies into a
   single minified js file. The action will then be deployed as a single file.
   Use this method if you want to reduce the size of your actions.

  2. **Zipped action folder**: In the folder containing the action code add a
     `package.json` with the action's dependencies. Then set the `function`
     field in `app.config.yaml` to point to the **folder** of that action. We will
     install the required dependencies within that directory and zip the folder
     before deploying it as a zipped action. Use this method if you want to keep
     your action's dependencies separated.

## Debugging in VS Code

While running your local server (`aio app run`), both UI and actions can be debugged, to do so open the vscode debugger
and select the debugging configuration called `WebAndActions`.
Alternatively, there are also debug configs for only UI and each separate action.

## Typescript support for UI

To use typescript use `.tsx` extension for react components and add a `tsconfig.json` 
and make sure you have the below config added
```
 {
  "compilerOptions": {
      "jsx": "react"
    }
  } 
```
