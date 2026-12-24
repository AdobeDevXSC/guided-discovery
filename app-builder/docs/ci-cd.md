# Deploying with GitHub Actions

The app deploys, from the same code, to two Adobe IMS orgs. Their orgs, namespaces and hosts are in
[`environments.json`](../environments.json), the only place they are written down:

- **The old org** (`adobe-lamont-crook`, project 157OchreTakin) is the **primary**. The pages on landing.adobe.com and
  the live data use it.
- **The Marketing org** (ACS Growth Marketing, `acsgrowthmarketing`, project 575DarkUrial) is a warm standby until the
  cutover (below). It gets every deploy, so it is ready when the switch is made.
- **Per-org features.** Both orgs get the same code; an org's `"features"` list in `environments.json` switches features
  on for it alone. `"facilitator-attendees"` is on for Marketing only: the facilitator page with attendees
  (`facilitator-attendees.html`), its download (`form=facilitator-attendees`) and saving attendees work there, and are
  refused elsewhere. `"shared-questions"` (no org has it yet) gives the CJA self-guided and facilitator-led assessments
  one question list, and serves `self-guided-shared.html` as the self-guided page.
  Change the list, rebuild the pages (`node scripts/build-pages.js`) and deploy.

| Workflow | Runs when | Deploys to, in order |
| --- | --- | --- |
| [`deploy-stage.yml`](../../.github/workflows/deploy-stage.yml) | a push to any branch except `main` | `marketing-stage`, then `stage` |
| [`deploy-prod.yml`](../../.github/workflows/deploy-prod.yml) | a push to `main` (a merged pull request) | `marketing-production`, then `production` |

Both call the reusable [`deploy.yml`](../../.github/workflows/deploy.yml) once per GitHub Environment. It runs `npm test`,
stops if a test fails, then runs `aio app deploy`. The tests run once per workflow, in the Marketing job.

- **A failed Marketing deploy stops the old org's deploy.** Fix it and push again.
- **To deploy only the old org**, for example while the Marketing org is down: run the workflow by hand (Actions > the
  workflow > Run workflow) with **skip_marketing** checked. The old org's job then runs the tests itself.
- **Production waits for two approvals**: `marketing-production` and `production` each have required reviewers.
- **Only some changes trigger a deploy**: changes under `app-builder/` or to the workflow files.
- **Stage deploys queue.** Every branch shares one Stage workspace per org, so the branch pushed last is what ends up there.

The existing `ci.yaml` still runs the tests on pull requests. Deploys use the `oauth_sts` sign-in from `adobe/aio-apps-action`; check the first run's log if Adobe changes it.

## One-time setup

Secrets are kept in four GitHub Environments: `stage`, `production`, `marketing-stage` and `marketing-production`. Each
holds the same secret names (below), with the values of its own workspace.

1. **Old org Stage:** run `node scripts/set-ci-secrets.js stage` from `app-builder/`. It reads `.env` and `.aio`,
   creates the environment and sets all 18 secrets. Add `--dry-run` first to see what it found. Values are never printed.
2. **The other three:** for each one, download the workspace file from the Developer Console and keep it in
   `app-builder/` (it is git-ignored). The file must include:
   - the **OAuth Server-to-Server** credential, with scopes that include `adobeio.abdata.manage`, `.read` and `.write`;
   - the **App Builder Data Services** API.

   Put the `AI_KEY_PUBLIC` / `AI_KEY_PRIVATE` pair in an env file. Use the **same pair** in every environment, so a
   Bedrock key saved in one stays readable after it is copied to another. Then run:
   - `node scripts/set-ci-secrets.js production --env-file .env.production --aio-file 157OchreTakin-20409-Production.json`
   - `node scripts/set-ci-secrets.js marketing-stage --env-file .env.marketing-stage --aio-file 575DarkUrial-4441287-Stage.json`
   - `node scripts/set-ci-secrets.js marketing-production --env-file .env.marketing-production --aio-file 575DarkUrial-4441287-Production.json`

   The script refuses a workspace whose namespace is not the one `environments.json` lists for that environment.
3. **Approvals:** in GitHub, go to Settings > Environments, open `production` and `marketing-production`, and add
   **required reviewers** to each.

### Secrets (per environment)

| Secret | From |
| --- | --- |
| `CLIENTID`, `CLIENTSECRET`, `TECHNICALACCOUNTID`, `TECHNICALACCOUNTEMAIL`, `SCOPES` | the workspace's OAuth Server-to-Server credential (comma-separated lists) |
| `IMSORGID` | the organization's IMS org id |
| `AIO_RUNTIME_NAMESPACE`, `AIO_RUNTIME_AUTH` | the workspace's Runtime namespace and its auth key |
| `AIO_PROJECT_ID`, `AIO_PROJECT_NAME`, `AIO_PROJECT_ORG_ID`, `AIO_PROJECT_WORKSPACE_ID`, `AIO_PROJECT_WORKSPACE_NAME`, `AIO_PROJECT_WORKSPACE_DETAILS_SERVICES` | the workspace file (`.aio`) |
| `ADMIN_IMS_CLIENT_SECRET`, `ADMIN_IMS_SCOPES` | read by `app.config.yaml` as the actions' database credentials |
| `AI_KEY_PUBLIC`, `AI_KEY_PRIVATE` | the key pair that encrypts and decrypts the Bedrock API key saved in Settings (one pair for all four) |

## A new workspace's database

The CI deploy does not create the App Builder database: the `database: auto-provision` setting in `app.config.yaml` is
only acted on by newer CLIs. `scripts/copy-settings.js` requests the database when it is missing, then copies the
settings over:

`node scripts/copy-settings.js --source-file <source>.json --target-file <target>.json --provision --questions`

Add `--dry-run` first. The source defaults to the workspace in `.env`. The script refuses when the source and the target
are the same namespace. It never deletes anything.

## What a deploy does not carry over

Each workspace has its own database, and a deploy carries none of it over. Copy the settings with `copy-settings.js`, or
open the admin UI there and re-enter them. The settings are:
- the Bedrock API key;
- the wrap-up skills and templates (the ones the two CJA assessments share, and each assessment's own);
- the prompts.

The Copilot access list (who may manage content through the MCP server) is never copied: each environment has its own,
edited on its Settings page. The script never copies assessments that people added through the MCP server either, also
not with `--questions`. From Stage to Production of the same org, use `copy_from_stage` (below).

`--questions` also copies the question bank. People's data (profiles, responses, analyses) moves only at the cutover,
with `copy-data.js`.

### From Stage to Production, in GitHub Copilot

In an org with `content-mcp`, people edit and test content on Stage and then bring what is published there to
Production. They do this in Copilot, connected to **both** MCP servers (Stage's and Production's) with the same Adobe
account:

1. On Stage's server, `prepare_stage_copy` gives a Stage copy code that works for 15 minutes.
2. On Production's server, `show_stage_comparison` takes the code and shows what is the same, different, only on
   Stage or only on Production. It changes nothing.
3. There too, `copy_from_stage` takes the code and saves the parts the person chose as drafts on Production,
   exactly as compared. If Stage or Production changed since, or somebody has an open draft of a chosen part, it refuses.
4. The drafts are checked and published on Production as usual (`publish_draft` or `publish_assessment`).

| Use | When |
|---|---|
| `copy_from_stage` | Published questions, skills, prompts, templates and added assessments, from Stage to Production of the same org. Anyone on both access lists can do it. The result is drafts, with history. |
| `scripts/copy-settings.js` | Between orgs, for a new workspace, for the Claude key, or where `content-mcp` is off. For developers with the workspace files. It writes live content directly. |

How the two environments talk:
- Production sends Stage's `POST <mcp>/export` only the code and the format version, in the body. **It never sends the
  person's Adobe sign-in**: Stage deploys without approval, so it must not be handed anything that opens Production.
- The code is signed by Stage, with a key made from the client secret its own action already has. **There is no secret to
  set up**, and none is shared. It can only read what is published on Stage. It isn't a sign-in, and doesn't work as a
  preview, download or upload link.
- The person must be on the access list of both. Production checks its list for each call, and that the code was made by
  the same person. Stage checks its list when it makes the code and each time the code is used.
- Stage's address comes from `environments.json`. The route exists only on the Stage of an org with `content-mcp`, is a
  404 elsewhere, and returns published content only: never the Claude key, people's data, drafts or access lists.
- Both sides name the format they use (`FORMAT` in `actions/mcp/stage/format.js`). When the two run different formats,
  or `shared-questions` is on in only one, the tools refuse and say so. Raise `FORMAT` when what is exchanged changes.
- The first time, Stage must have a version with this tool and route before Production uses it. A normal release does that.

### Keeping the Marketing org's settings in step

Settings and questions are edited in the old org's admin viewer. After a change there, copy it to the Marketing org's
matching environment:

1. Preview the copy:
   `node scripts/copy-settings.js --source-file <old>.json --target-file <marketing>.json --questions --update --dry-run`
2. Run the same command without `--dry-run`.

`--update` overwrites the target's existing settings, prompts and questions with the source's values. Without it, only
missing ones are added. Nothing is ever deleted.

Once the Marketing org has the `shared-questions` feature (below), leave out `--questions`: its questions are edited and
published there, and the copy would replace them. The script refuses `--questions` with `--update` for such a target
unless you add `--overwrite-shared-questions`. `--questions` also covers the RFI intake questions, so change those in
the Marketing org's own admin viewer.

## One set of questions for both CJA audiences

The `shared-questions` feature makes the CJA self-guided and facilitator-led pages use the set stored under
`facilitator-led` (42 questions: the 23 of the self-guided page plus 19). It copies and changes no data. For the org
that gets it:

1. **Publish or discard open drafts** of the CJA self-guided questions. Afterwards such a draft is still stored, but the
   assistant can't show or publish it. The check in step 2 names one that is still open.
2. **Check the stored questions**, in every workspace of the org:
   `node scripts/compare-question-sets.js --file <workspace>.json`. It only reads. It must find no problems. A problem is
   anything that would refuse an answer from an open page (a question or option that is missing), change a score for the same
   answers (capabilities, the order of compared options, extra options in the question that readiness is counted from), or
   leave a draft behind. It also lists where the wording differs; people will see the shared wording.
3. **Switch it on.** Add `"shared-questions"` to the org's `"features"` in `environments.json`, run
   `node scripts/build-pages.js` and `npm test`, and commit the rebuilt pages. The feature is per org: the branch push
   switches it on in Stage and the merge to `main` in Production, so do 1 and 2 in both workspaces first.
4. **Get the content owner's decision on what the page doesn't save.** The page shows 60 answers and 12 questions that no
   question set has, so what people enter there is not saved. The answers are listed in `ATTENDEES_PAGE_ONLY`
   (`actions/lib/code-controlled-questions.js`), the questions in the comment above `CJA_STAGE_ANSWERS` in
   `pages-master/facilitator-attendees.html`. The content owner decides for each whether to add it to the
   questions or take it off the page. Don't add them without that decision. This must be settled before real people
   use the page: before the merge to `main` that switches the feature on in Production, and before step 5.
5. **Hand over the self-guided page** (`web-src/self-guided-shared.html`) if the org is the primary one. A page from before the
   switch keeps working: it sends its 23 answers, and they are saved and scored as before. Its wrap-up guide and
   its progress in the viewer cover only the questions that page asked.

To go back, remove the feature, rebuild and deploy. The self-guided page then uses its old set again, without the changes
made in the meantime. Answers to the 19 questions stay saved. A self-guided page that was built for the shared questions
must be replaced first, because its answers to the 19 questions would be refused.

## Cutover to the Marketing org

The cutover makes the Marketing org the primary. Both orgs keep deploying until the last step.

1. **Copy the people data and check it.**
   - Preview: `node scripts/copy-data.js --source-file 157OchreTakin-20409-Production.json --target-file 575DarkUrial-4441287-Production.json --dry-run`
     prints each collection's count on both sides and how many documents would be added.
   - Run the same command without `--dry-run`. It is add-only, matched by each document's id, and never updates or deletes.
   - Copy the settings too (above), with `--update` but without `--questions`: the Marketing org's questions are the
     published ones, and the copy would replace them with the old org's.
   - Repeat both for Stage if you want Stage data there.
2. **Switch the primary org.** In `environments.json`, set `"primary": "marketing"`. Then run
   `node scripts/build-pages.js` and `npm test`. The rebuild:
   - points both masters, and the built pages, at the Marketing hosts (`API_HOST_OUTSIDE_APP_BUILDER`);
     `facilitator-attendees.html` already points there (it follows the orgs with the `facilitator-attendees` feature, not `primary`);
   - makes the Marketing environments the ones the landing page shows on hosts outside both orgs (each org's own hosts always show that org).
3. **Merge.** Open a pull request with the rebuilt files and merge it. Both orgs deploy, Marketing first.
4. **Hand over the pages.** Give the rebuilt `web-src/self-guided.html`, `web-src/facilitator.html` and
   `web-src/aem-facilitator.html` (and `web-src/facilitator-attendees.html` if it is hosted there) to the landing.adobe.com page owner to upload. From then on, people's answers go to
   the Marketing org. If the Marketing org has the `shared-questions` feature, hand over `web-src/self-guided-shared.html`
   as the self-guided page instead of `web-src/self-guided.html`. Don't hand it over before the cutover: it saves to the
   Marketing org. And not before the content owner has decided about the 60 answers and 12 questions on it that aren't
   saved (step 4 of "One set of questions for both CJA audiences").
5. **Copy the delta.** Once the new pages are live, run `copy-data.js` again, dry run first, to bring over what people
   saved in the old org in the meantime.
6. **Give the old org the shared questions**, so that both orgs work the same way while it still runs. Not before step 4:
   until then the live pages use its Stage. Its `facilitator-led` set has only 23 questions, so add what is missing to
   each of its workspaces, with `--dry-run` first (both scripts only add):
   - `node scripts/seed-questions.js --file <old>.json --questions scripts/facilitator-feedback-questions.json`
   - `node scripts/add-question-options.js --file <old>.json --options scripts/owner-role-options.json`

   Then follow "One set of questions for both CJA audiences" for the old org. Its hosted pages were replaced in step 4, so
   there is no page to hand over.
7. **Soak.** Let it run for a while, and watch the Marketing org's admin viewer (Errors and LLM log pages).
8. **Retire the old org.**
   - Remove the `old` jobs from `deploy-stage.yml` and `deploy-prod.yml`, and the `stage` / `production` GitHub Environments.
   - Remove the old org from `environments.json`, then rebuild and test.
   - Run `aio app undeploy` in the old org's workspaces.

## Keep the aio CLI and the Parcel plugins in step

CI installs a fresh `aio` CLI (`10.x.x`). Its bundled Parcel version must equal the `@parcel/*` plugins pinned in
`package.json` (currently `2.16.4`), or the web-asset build fails with "Could not find module ... satisfying ...".
A CLI installed long ago on a laptop can bundle an older Parcel; reinstall it
(`npm uninstall -g @adobe/aio-cli && npm install -g @adobe/aio-cli@10`) so local deploys match CI.
CLI 9.x installed fresh also fails when uploading web assets (`identity.expiration.getTime is not a function`), which is
why the workflows use 10.
