# Railway preview service split (issue #1087)

Exact-SHA release isolation needs **separate Railway services** for preview
mobile, admin, and API. Shared services cannot do it.

## Why shared services fail

Verified 2026-07-28 against project `GoGoCash`
(`9b10473a-2831-4115-a69d-091e41f0511f`):

| Fact                                                        | Evidence                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Preview is a fork of production                             | `environment.preview.sourceEnvironment = production`                                             |
| api / admin / mobile share service IDs across both envs     | same `serviceId` in both `serviceInstances` lists                                                |
| Both envs' triggers watch `production`                      | `npm run railway:lane-check:production` passes; preview triggers also report `branch=production` |
| Preview deployments arrive from production pushes           | latest preview SUCCESS rows carry `branch=production`                                            |
| Editing a shared service's preview trigger moved production | incident that opened #1087; source restored immediately                                          |

A green health endpoint or a branch pointer on a shared service is containment
at best. It is not exact-SHA isolation.

## Target topology

Follow the existing `mongo-preview` precedent: preview-only services created
against the forked preview environment so they do **not** appear in production.

| Lane       | Railway service                  | Watches                                                                               | Hosts (unchanged)                               |
| ---------- | -------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------- |
| production | `gogocash-api`                   | `production`                                                                          | `api.gogocash.co` (+ `api-beta`)                |
| production | `gogocash-admin`                 | `production`                                                                          | `admin.gogocash.co` (+ `admin-beta`)            |
| production | `@gogocash/mobile`               | `production`                                                                          | `app.gogocash.co` (+ `beta`, apex)              |
| production | `mongo-backup`                   | `production`                                                                          | (cron)                                          |
| production | `MongoDB`                        | —                                                                                     | Railway `rs0`                                   |
| preview    | `gogocash-api-preview` **NEW**   | `preview`                                                                             | `api-preview.gogocash.co` (+ `api-staging`)     |
| preview    | `gogocash-admin-preview` **NEW** | `preview`                                                                             | `admin-preview.gogocash.co`                     |
| preview    | `gogocash-app-preview` **NEW**   | exact scanned `ghcr.io/mygogocash/gogocash-app-web@sha256:…` image; no GitHub trigger | `preview.gogocash.co`                           |
| preview    | `mongo-preview`                  | —                                                                                     | already dedicated                               |

`admin-staging.gogocash.co` and `app-staging.gogocash.co` were retired on
25 Nov 2026, on Fronk's word: there is no separate staging, and the Staging
smoke tests the preview environment through the addresses above.
`api-staging.gogocash.co` is still a custom domain on `gogocash-api-preview`.
The DNS records of all three still exist; removing one is a separate decision.

Database/volume identities stay environment-specific. Do not point preview
services at the production Mongo volume.

## Guardrails

1. **Do not** retry environment-scoped source mutations on the shared
   `gogocash-api` / `gogocash-admin` / `@gogocash/mobile` services. That is the
   incident that opened this issue.
2. **Do not** create the new services without founder confirmation — this
   changes architecture and cost.
3. Production services and their `production` triggers stay untouched.
4. Keep evidence value-free: deployment IDs, SHAs, timestamps, asset hashes.
   Never paste secrets, raw Railway variable dumps, or author email.

## Founder provisioning checklist

Use the Railway dashboard or CLI. Preview is a fork, so
`serviceCreate` with `environmentId = preview` creates the service **only in
preview** (same mechanism that produced `mongo-preview`).

For `gogocash-api-preview` and `gogocash-admin-preview`:

1. Create the service in the **preview** environment only.
2. Point its source at `mygogocash/gogocash-monorepo` with the same Dockerfile /
   root directory as its production counterpart (`apps/api`, `apps/admin`).
3. Create a deployment trigger: provider `github`, repository
   `mygogocash/gogocash-monorepo`, branch **`preview`**.
4. Copy non-secret config from the existing preview instances of the shared
   services (Railway variables UI → duplicate into the new service). Secrets
   stay in the dashboard — never in chat, issues, or commits.
5. Attach the existing custom domains (`api-preview.gogocash.co` and its
   `api-staging` alias, `admin-preview.gogocash.co` and `preview.gogocash.co`)
   to the **new** services. `app-staging` and `admin-staging` were retired on
   25 Nov 2026 (see above), so `api-staging` is the only `*-staging` alias left.
6. Confirm the new services reach `SUCCESS` on a `preview` branch SHA.
7. Remove or disconnect the preview-environment instances of the shared
   production services (so a production push can no longer mutate preview).
   Do **not** delete the production services themselves.

For `gogocash-app-preview`, use the source-map-injected image lane instead:

1. Create the service in the **preview** environment only.
2. Download `image-evidence-preview-<sha>` from the successful Depot
   `images.yml` run.
3. Read `preview-exact-image-refs.tsv` and set the service source to its exact
   `ghcr.io/mygogocash/gogocash-app-web@sha256:<64 hex>` reference.
4. Configure Railway with a GHCR pull credential scoped to `read:packages`.
   The PostHog CLI key remains Depot-only. Missing credentials fail at
   `CREATE_CONTAINER` (registry connect error) and trip Railway "Build Failed"
   alerts even when the digest is correct — see
   [image cutover](./depot-railway-image-cutover.md).
5. Remove every GitHub deployment trigger for this service. A simultaneous
   repository trigger and image source is ambiguous and fails the lane check.
6. Keep the existing preview domains, healthcheck, and public build
   configuration. Deploy and run preview acceptance.

## Repo contracts that become green after provisioning

```bash
npm run railway:lane-check              # production only — already green; pre-promote gate
RAILWAY_EXPECTED_PREVIEW_APP_IMAGE='ghcr.io/mygogocash/gogocash-app-web@sha256:<64 hex>' \
  npm run railway:lane-check:preview     # exact authorized image + three services
RAILWAY_EXPECTED_PREVIEW_APP_IMAGE='ghcr.io/mygogocash/gogocash-app-web@sha256:<64 hex>' \
  npm run railway:lane-check:all         # both lanes + disjoint service-ID check
```

`scripts/railway-config-drift.mjs` and `.depot/workflows/pre-deploy-verify.yml`
already expect the dedicated `-preview` service names. The lane guard also
requires the exact authorized digest as a non-secret input; a different digest
from the same package fails closed. Until the services and digest are live,
preview drift / pre-deploy waits fail closed on purpose.

## Exact-SHA acceptance proof (after provisioning)

Value-free receipts only:

1. Record production deployment IDs + SHAs + mobile asset hash.
2. Push an exact candidate SHA to `preview`.
3. Confirm only preview deployment IDs/image digest and the preview mobile
   asset move.
4. Confirm production IDs/SHAs/asset hash are unchanged.
5. Fast-forward that exact SHA to `production`.
6. Confirm only the intended production services advance.
7. Smoke all six customer surfaces
   (`api`/`admin`/`app` + `api-preview`/`admin-preview`/`preview`).
8. Attach the deployment IDs, SHAs, timestamps, and asset hashes to #1087.

## Related

- [knowledge/delivery/deploy-lanes.md](../knowledge/delivery/deploy-lanes.md)
- [knowledge/delivery/environments.md](../knowledge/delivery/environments.md)
- [scripts/railway-lane-check.mjs](../scripts/railway-lane-check.mjs)
- Issue [#1087](https://github.com/mygogocash/gogocash-monorepo/issues/1087)
