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
  refused elsewhere. Change the list, rebuild the pages (`node scripts/build-pages.js`) and deploy.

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
- the wrap-up skills and templates (the shared CJA ones and each assessment's own);
- the prompts.

`--questions` also copies the question bank. People's data (profiles, responses, analyses) moves only at the cutover,
with `copy-data.js`.

### Keeping the Marketing org's settings in step

Settings and questions are edited in the old org's admin viewer. After a change there, copy it to the Marketing org's
matching environment:

1. Preview the copy:
   `node scripts/copy-settings.js --source-file <old>.json --target-file <marketing>.json --questions --update --dry-run`
2. Run the same command without `--dry-run`.

`--update` overwrites the target's existing settings, prompts and questions with the source's values. Without it, only
missing ones are added. Nothing is ever deleted.

Some `facilitator-led` options exist only in the Marketing org: the ones `scripts/add-question-options.js` added from
`scripts/facilitator-options-2026-12.json` for the facilitator-attendees page. `--questions --update` replaces those
questions with the old org's versions and drops them, so after such a copy run
`node scripts/add-question-options.js --file <marketing>.json --options scripts/facilitator-options-2026-12.json` again
(`--dry-run` first; it adds only what is missing).

## Cutover to the Marketing org

The cutover makes the Marketing org the primary. Both orgs keep deploying until the last step.

1. **Copy the people data and check it.**
   - Preview: `node scripts/copy-data.js --source-file 157OchreTakin-20409-Production.json --target-file 575DarkUrial-4441287-Production.json --dry-run`
     prints each collection's count on both sides and how many documents would be added.
   - Run the same command without `--dry-run`. It is add-only, matched by each document's id, and never updates or deletes.
   - Copy the settings too (above), with `--update`.
   - Repeat both for Stage if you want Stage data there.
2. **Switch the primary org.** In `environments.json`, set `"primary": "marketing"`. Then run
   `node scripts/build-pages.js` and `npm test`. The rebuild:
   - points both masters, and the built pages, at the Marketing hosts (`API_HOST_OUTSIDE_APP_BUILDER`);
     `facilitator-attendees.html` already points there (it follows the orgs with the `facilitator-attendees` feature, not `primary`);
   - makes the Marketing environments the ones the landing page shows on hosts outside both orgs (each org's own hosts always show that org).
3. **Merge.** Open a pull request with the rebuilt files and merge it. Both orgs deploy, Marketing first.
4. **Hand over the pages.** Give the rebuilt `web-src/self-guided.html`, `web-src/facilitator.html` and
   `web-src/aem-facilitator.html` (and `web-src/facilitator-attendees.html` if it is hosted there) to the landing.adobe.com page owner to upload. From then on, people's answers go to
   the Marketing org.
5. **Copy the delta.** Once the new pages are live, run `copy-data.js` again, dry run first, to bring over what people
   saved in the old org in the meantime.
6. **Soak.** Let it run for a while, and watch the Marketing org's admin viewer (Errors and LLM log pages).
7. **Retire the old org.**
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
