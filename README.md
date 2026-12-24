# Guided Discovery

The Guided Discovery assessments, built on Adobe App Builder: CJA, for two audiences (self-guided and facilitator-led), and AEM Sites (facilitator-led only so far). Everything lives in [`app-builder/`](app-builder/README.md):
- **Assessment pages:** where people create a profile and answer
- **APIs:** profiles, responses, questions and admin
- **Admin viewer:** in Experience Cloud, for profiles with their answers and the question bank, plus the API reference

It deploys to two Adobe IMS orgs, each with a Stage and a Production workspace. The hosts are listed in
[`app-builder/environments.json`](app-builder/environments.json), and the landing page at `/` on any of them links to
the CJA self-guided page (`/self-guided.html`) and the CJA facilitator-led page (`/facilitator.html?view=practitioner`, the default,
or `?view=executive`). See [`app-builder/docs/ci-cd.md`](app-builder/docs/ci-cd.md).

Until 2026-10-26 this repo also held an AEM Edge Delivery Services site for the same assessment. It was retired in favour of the single-page app. The last EDS version is tagged [`eds-final`](../../tree/eds-final).
