# Issue #1112 — production closure readiness

- Observed at: `2026-07-29T09:40:19Z`
- Review base: `161c5417c059c1eca87a78dae5f08e419906a81e`
- Mode: read-only provider, registry, Railway, and public-host inspection
- Secrets: values were neither read nor recorded
- Production changes: none

## Live acceptance state

| Control                              | Observation                                            | Result               |
| ------------------------------------ | ------------------------------------------------------ | -------------------- |
| Customer hashed `*.js.map`           | 404 on `gogocash.co` and `app.gogocash.co`             | pass                 |
| Customer bare `/index.js.map`        | 404 on both customer hosts                             | pass                 |
| Admin representative `*.js.map`      | 404 on `admin.gogocash.co`                             | pass                 |
| Served customer bundle               | `11,188,839` bytes; no `//# chunkId=`                  | blocked              |
| PostHog production symbol references | 6 references; 0 uploaded files; all `NoSourcemap`      | blocked              |
| Production Railway app-web source    | GitHub repository / Railpack                           | R0 cutover pending   |
| Preview Railway app-web source       | floating `ghcr.io/mygogocash/gogocash-app-web:preview` | digest repin pending |
| Production web manifest              | commit `8e7db2de4cfe`; backend production API          | informational        |

Live map probe: `node scripts/probe-public-sourcemaps.mjs --json` returned no
hard failures or soft warnings.

## Value-free Depot inventory

No matching repository-scoped secret was present for:

- `POSTHOG_CLI_API_KEY`
- `POSTHOG_CLI_PROJECT_ID`
- `POSTHOG_CLI_HOST`
- `PREVIEW_PUBLIC_BUILD_CONFIG_JSON`
- `PRODUCTION_PUBLIC_BUILD_CONFIG_JSON`

The latest inspected production image run stopped before bake because
`PUBLIC_BUILD_CONFIG_JSON` was blank. A source-map upload cannot occur until
the lane-specific public configuration and the three scoped PostHog values are
present.

## Safe closure order

1. Configure preview and production public-build JSON variants under the exact
   repository, workflow, and branch boundaries.
2. Mint distinct preview and production PostHog personal keys with only
   `error_tracking:write` and `organization:read`; configure the three matching
   Depot variants without copying them to runtime.
3. Publish and scan the exact aligned lane SHA. Require a valid PostHog symbol
   set, an injected `chunkId`, and the generated exact-image reference.
4. Repin preview Railway Source from the floating tag to the scanned digest and
   complete acceptance.
5. After explicit production R0 approval, record the production source
   preimage, pin the exact production digest, run the controlled exception, and
   preserve the value-free PostHog receipt.

The issue must remain open until steps 2–5 have live evidence.
