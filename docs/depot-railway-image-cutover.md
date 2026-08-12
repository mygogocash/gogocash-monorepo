# Railway ← GHCR image cutover (Depot B)

**Status:** preview app-web must pull an exact GHCR digest and have no GitHub
deployment trigger. Floating tags and simultaneous repository/image sources
fail `npm run railway:lane-check:preview`. Production app-web builds from
GitHub until the R0 Source cutover below.

**Risk:** preview = R1; production = R0 (explicit go). Promote chain stays
manual (`npm run promote:preview|production`).

## Prerequisites

1. Railway plan supports **private registry credentials** (Pro).
2. Depot CI has published and scanned the app-web candidate:
   - `ghcr.io/mygogocash/gogocash-app-web:candidate-preview-<sha>`
     API, admin, and backup candidates may be built for cache warming, but are
     deliberately excluded from exact-image evidence and lane tags until their
     own runtime-image findings and acceptance plans are closed.
3. GHCR packages are visible to a read token (PAT or deploy token).
4. Manual promote still owns branch movement — this cutover only changes _how_
   Railway gets the image after `preview` / `production` advances.

## Preview repin — automated since 2026-08-12

The publish → repin → verify sequence below no longer needs a human on the
preview lane. On every `preview` push, the `repin-preview` job in
[`.depot/workflows/images.yml`](../.depot/workflows/images.yml) reads the
exact digest from the run's own scanned evidence, applies it via the
environment-scoped `serviceInstanceUpdate` mutation (the CLI's
`service source connect` silently drops the pin — observed 2026-08-12), reads
the pin back, redeploys, and only reports success when a NEW deployment
serves the authorized digest at SUCCESS and `env-manifest.json` identifies the
release SHA. It authenticates with the preview-scoped
`RAILWAY_PREVIEW_WRITE_TOKEN` (`depot ci secrets set`). Production is never
written by CI.

Check the whole chain any time with `npm run promote:status`.

The manual sequence below remains the fallback when the job is red or the
token is unavailable.

## Preview cutover (manual fallback)

For issue #1112, cut over only `gogocash-app-preview`. Other preview services
need a separate reviewed change that adds their row to exact-image evidence:

1. Railway → service → **Settings → Source** → **Docker Image**
2. Download the `image-evidence-preview-<sha>` artifact from the successful
   Depot run and read `preview-exact-image-refs.tsv`.
3. Image: use the recorded digest reference, for example
   `ghcr.io/mygogocash/gogocash-app-web@sha256:<64 hex>`. Never configure
   Railway from the floating `:preview` tag.
4. **Registry Credentials**: username = GitHub user/org; password = PAT with
   `read:packages` (or a GHCR deploy token). Without these, Railway fails at
   `CREATE_CONTAINER` with *"unable to connect to the registry for this
   image"* — the 2026-07-29 `gogocash-app-preview` alert class. Re-pinning the
   digest alone does not fix it; credentials must be present on the service,
   then redeploy. `npm run railway:lane-check:preview` fails closed when the
   latest deployment manifest lacks registry credentials.
5. Keep existing start command, healthcheck, `numReplicas` (API must stay **1**).
6. Deploy once from the dashboard.
7. Confirm Railway Source still contains the exact digest and the deploy log
   shows **image pull**, not Dockerfile build.
8. Manually dispatch
   [`.depot/workflows/pre-deploy-verify.yml`](../.depot/workflows/pre-deploy-verify.yml)
   from `main` with the exact release `expected_sha` and the same
   `app_image_ref`. The workflow requires Railway `SUCCESS`, an exact digest
   match, the runtime release marker, `/legal-documents/readiness` reporting
   `ready: true`, and preview acceptance. A preview push touching app-web fails
   this gate until the publish → repin → dispatch sequence is completed.

   **Fresh preview database trap:** a newly provisioned preview database has no
   legal documents, so `/legal-documents/readiness` returns 503 and the
   "Verify legal availability readiness" step fails after 20 tries with no code
   fault. `/health` stays 200 because it is deliberately DB-free, so nothing
   upstream catches it, and nothing in CI seeds them. Re-running the
   publish → repin → dispatch sequence will never clear this — seed first.

   Seeding is not a one-liner. `apps/api/scripts/seed-legal-documents.ts`
   cannot run from a laptop (preview's `MONGO_URI` is a Railway private host
   with no public TCP proxy) and cannot run as shipped inside the API container
   either: it imports `apps/app/src/legal/*`, which `apps/api/Dockerfile` never
   copies. Stream those legal markdown modules into the preview container over
   `railway ssh` (pipe via stdin; they exceed the argv limit), then run from
   `/app/apps/api` with both guards set — preview's Mongo database is `test`:

   ```bash
   LEGAL_SEED_TARGET=test LEGAL_SEED_ENVIRONMENT=preview \
     npm run seed:legal-documents            # dry run
   LEGAL_SEED_TARGET=test LEGAL_SEED_ENVIRONMENT=preview \
     npm run seed:legal-documents:apply -- \
     --confirm-target=test --confirm-environment=preview
   ```

   Delete the streamed files, confirm `/legal-documents/readiness` returns
   `ready: true`, then re-dispatch the workflow.
9. Confirm the served entry bundle contains `//# chunkId=...`, the adjacent
   `.map` URL returns 404, and PostHog Symbol Sets contains the release SHA.
10. Run the lane guard with the same authorized digest:

    ```bash
    RAILWAY_EXPECTED_PREVIEW_APP_IMAGE='ghcr.io/mygogocash/gogocash-app-web@sha256:<64 hex>' \
      npm run railway:lane-check:all
    ```

Soak **48–72h** (deploys, health, cashback smoke, logs) before production.

### Rollback (preview)

Prefer the previous exact digest from the prior release evidence. If the image
lane itself is suspect, flip Source back to the GitHub repo + Dockerfile path
from `apps/*/railway.json`. Redeploy. No data migration.

## Production cutover (R0 — wait for explicit go)

Use the sole `gogocash-app-web` row in
`production-exact-image-refs.tsv` for `app.gogocash.co`. API, admin, and backup
remain on their existing lanes. Record the current app-web GitHub source
preimage and the new exact digest before changing Source. Verify the customer
host and API health plus Railway edge headers. Keep API `numReplicas: 1`
(in-process money cron).

### Rollback (production)

Restore the recorded previous exact digest. If registry/image delivery is the
failure boundary, restore the GitHub Dockerfile source and redeploy the
recorded previous known-good production commit.

## Optional: auto-redeploy after GHCR push

Do not auto-redeploy floating tags. A future automation must read the scanned
digest from release evidence, compare-and-set Railway Source to that exact
digest, and retain the prior digest as the rollback target.

## Out of scope

- EAS native builds (Expo cloud)
- Auto-promote `main → preview` / `preview → production`
- Scheduling Mongo backup on Depot (Railway cron remains sole producer)
