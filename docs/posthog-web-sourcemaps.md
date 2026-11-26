# PostHog web source maps

Expo web source maps are private build inputs. They must not be public files and
the PostHog personal API key must never be a Docker `ARG`, image `ENV`, client
variable, or repository secret.

## Exact-artifact lane

`.depot/workflows/images.yml` builds the exact injected GHCR image:

1. `apps/app/Dockerfile.web.depot` runs the guarded production Expo export
   with `--source-maps` (Depot/BuildKit only).
2. Depot passes PostHog credentials to BuildKit secret mounts for the
   `app-web-preview` or `app-web-production` target.
3. PostHog CLI `0.9.1` injects `chunkId` metadata into the generated JavaScript
   and uploads the matching maps under release `gogocash-app-web` and the exact
   source SHA.
4. The build deletes every `.map` before the final nginx stage copies `dist`.
   Source maps must not be public, while the served JavaScript must retain the
   injected `chunkId`.

The cache-warm bake target also uses `Dockerfile.web.depot` but receives no
PostHog credential, so it logs that the upload was skipped and strips maps.

## Railway delivery boundary (BuildKit-free)

Railway currently builds `@gogocash/mobile` from
`apps/app/Dockerfile.web.railway`. That file **must not** use
`RUN --mount=type=secret` or `# syntax=docker/dockerfile:…` — Railway's
Dockerfile builder does not enable BuildKit, and classic `docker build` fails
with `the --mount option requires BuildKit`.

The Railway Dockerfile exports without `--source-maps` and still deletes any
`.map` files before the nginx stage. It never receives the PostHog personal API
key. This is deliberate: Railway currently exposes Dockerfile build variables
only through `ARG`, which is not acceptable for a personal API key.

Keep the `EXPO_PUBLIC_*` / `RAILWAY_GIT_COMMIT_SHA` ARG lists in sync between
`Dockerfile.web.railway` and `Dockerfile.web.depot` —
`scripts/posthog-web-sourcemaps.test.mjs` asserts they match.

## One-time provider setup

Create three Depot CI secrets with variants scoped to this repository,
`images.yml`, and each exact branch (`preview` or `production`):

- `POSTHOG_CLI_API_KEY`: personal API key with only `error_tracking:write` and
  `organization:read`.
- `POSTHOG_CLI_PROJECT_ID`: distinct preview project on `preview`; production
  project on `production`.
- `POSTHOG_CLI_HOST`: the matching API host, normally
  `https://us.posthog.com`.

Do not use the public ingestion key as the CLI key. Do not make the production
variant available to pull requests, `main`, or `preview`.

The same workflow also requires `PREVIEW_PUBLIC_BUILD_CONFIG_JSON` and
`PRODUCTION_PUBLIC_BUILD_CONFIG_JSON`. Each contains only the allowlisted
browser-public values accepted by
`scripts/deployment/public-build-config.mjs`; keep each variant restricted to
this repository, `images.yml`, and its matching branch. The generated receipt
contains a fingerprint and configured key names, never the values.

Preview and production image workflows require all three matching variants
before baking. The deploy targets also set `REQUIRE_POSTHOG_SOURCEMAPS=1`, so
directly baking a deploy target cannot bypass the workflow preflight. Missing
or partial configuration fails closed before a deployable app-web image can be
published.

Only direct cache-warm/local builds may have all three variants absent. Those
builds log that upload was skipped, delete the maps, and never become a lane
artifact.
Depot also supplies a non-secret workflow-attempt nonce to the app-web deploy
targets. BuildKit excludes secret values from cache keys, so this nonce ensures
every deploy attempt rechecks the credential state and performs any configured
upload instead of reusing an earlier skipped layer.

## Public exposure hard gate

`node scripts/probe-public-sourcemaps.mjs` discovers real Expo and Next.js
JavaScript assets from the live customer and admin pages, then requires every
sampled `*.js.map` and each customer `/index.js.map` to return a non-SPA HTTP 404. Failure to discover real JavaScript assets is also a hard failure; the
probe never substitutes a made-up chunk path that could produce a false pass.

The production post-deploy workflow runs this probe only after the read-only
acceptance smoke succeeds and stores `release-evidence/public-sourcemaps.md`.
The weekly `public-sourcemap-probe.yml` schedule (Monday 04:00 UTC; part of
DevSecOps until 26 Nov 2026, when it moved so that no workflow a pull request
starts names a secret) repeats the same read-only probe and retains its
receipt for 30 days. A 2xx, SPA fallback, discovery failure, or probe error
fails the workflow. Admin hosts sit behind Cloudflare Access: both workflows
pass `CLOUDFLARE_ACCESS_CLIENT_*` as `CF_ACCESS_CLIENT_*` so the probe can
discover Next chunks. Without those credentials an Access login 302 skips
admin map discovery (receipt `skip`) instead of failing the gate; that skip
is not a map-404 proof for admin. A half-configured token fails closed, and
the weekly workflow fails before the probe when either value is missing.

## Railway ← GHCR cutover

Railway is canonical production; Cloud Run is rollback only. Railway currently
builds app-web from the GitHub Dockerfile, so a successful Depot upload alone
does not prove the live bundle can symbolicate. After preview acceptance, set
the Railway app-web Source to **Docker Image** and pull the environment's exact
GHCR digest, following `docs/depot-railway-image-cutover.md`. Before that cutover,
mirror every environment-specific `EXPO_PUBLIC_*` build value currently supplied
by Railway into the matching Depot bake secret or variable; the committed empty
placeholders are not production configuration.

Acceptance requires all of the following:

1. Depot `images.yml` succeeds for the exact preview or production SHA.
2. PostHog Error Tracking → Symbol sets shows that release SHA.
3. Railway Source and deploy logs show the same `image@sha256:…` reference
   recorded in the Depot release evidence.
4. A served production JavaScript asset contains `//# chunkId=...`.
5. Requesting that asset with `.map` appended returns 404.
6. A controlled web exception on a consented test account resolves to original
   source in PostHog instead of `NoSourcemap`.

Until the Depot secrets exist and Railway pulls that exact image, the repository
lane is ready but the live `NoSourcemap` state is not closed.
