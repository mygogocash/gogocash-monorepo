# Depot CI — canonical gates

Native Depot CI is the **sole** scheduled CI/CD engine for this private repo.
GitHub Actions workflow files under `.github/workflows/` are retired (see that
directory's README). Project: `8jr212srbj` (`depot.json`).

## Workflows

| File | Trigger | What it does | Secrets |
| --- | --- | --- | --- |
| `ci.yml` | PR → `main`, push → `main` | Path-filtered FAST gate on sized Depot runners. Push runs bind `CI gate` to the exact merge SHA. | none |
| `devsecops.yml` | PR → `main`, push → `main` / `preview` / `production`, weekly | Gitleaks `HEAD` baseline, Semgrep `1.171.0`, Trivy vulnerability + misconfiguration scan, and blocking `Release readiness · DevSecOps`. The `preview` / `production` pushes are kept for the #2785 provenance tripwire, while promotion evidence is read by SHA from the `main` run (#3192). | none |
| `docker-cache.yml` | path-filtered PR + push → `main` | `depot/bake-action` cache warm into Depot Registry. PRs run on the Dockerfiles, the admin TypeScript 7 build contract (`apps/admin/next.config.ts`, `apps/admin/package.json`), `docker-bake.hcl`, root `package.json`, `package-lock.json`, `.npmrc`, every `packages/*/package.json` (a lifecycle script there runs in the admin image's `npm ci`) and the image-compiled packages (`analytics-schema`, `brand-shell`, `contracts`, `i18n`, `tsconfig`). Pushes to `main` also run on every `packages/**` change (#3192). | OIDC → Depot |
| `images.yml` | push → `preview` / `production` | Build immutable candidates, inject/upload private PostHog web maps, publish map-free GHCR images only after exact-digest Trivy scans. | `GHCR_TOKEN`; branch-scoped `POSTHOG_CLI_*`; lane-scoped `*_PUBLIC_BUILD_CONFIG_JSON` |
| `pre-deploy-verify.yml` | push → `preview` / `production` | Prove exact Railway deployment identity for API/admin/app and production backup, assert `/legal-documents/readiness` on the target API, then run acceptance smoke. A fresh database has no legal revisions and nothing in CI seeds them, so a first promotion fails readiness with no code fault — run `npm run seed:legal-documents` (dry run) then `seed:legal-documents:apply` from `apps/api` against that database. | environment-scoped Railway read token |
| `mongo-restore-drill.yml` | weekly + exact-key manual | Verify Railway archive digest, restore with oplog replay, and assert collection/schema floors in throwaway Mongo. | read-only `MONGO_BACKUP_R2_*` + `RESTORE_DRILL_DEADMAN_URL` |
| `capture-probes.yml` | PR touching `scripts/migration/capture-probes/**`, the workflow, `docker-compose.e2e.yml`, `package-lock.json`, `packages/data-model/src/archive/**` or `packages/data-model/bin/archive-meta.ts` + manual | Plan §14.2-A change-stream capture probes 1–6 in a fresh throwaway `mongo` container per digest-pinned image (today the `docker-compose.e2e.yml` 8.0.28 pin), synthetic data only. Probe 6 runs `mongodump --oplog` under write load and `mongorestore` with `docker exec` inside the probe containers (a second throwaway container is the restore target), so a missing tool fails the run. Hidden-code scan before `npm ci --ignore-scripts`; value-free report plus the collapsed results JSON in the step summary (the only source of the Linux evidence rows), no artifact. No schedule. | none |
| `sync-bridge-conformance.yml` | PR touching `apps/sync-bridge/**`, the workflow, `package-lock.json`, `packages/data-model/**`, `packages/db/**`, `packages/money/**`, `scripts/migration/lib/**` or `scripts/check-migration-ledger.mjs` + manual | The sync bridge's real-engine tiers (#3020): `test:rs0` against the `docker-compose.e2e.yml` mongod 8.0.28 pin as a single-member replica set, and `test:pg` against digest-pinned `postgres:17.11` with the C.UTF-8 builtin locale, both on runner loopback, synthetic data only. Hidden-code scan before `npm ci --ignore-scripts`; `SYNC_BRIDGE_REQUIRE_MONGO=1` and `SYNC_BRIDGE_REQUIRE_PG=1` so neither tier can pass by skipping; containers removed with `docker rm -f -v` under `if: always()`. No artifact, no cache, no schedule. The unit tier runs in `ci.yml`. | none |
| `archive-reader-rs0.yml` | PR touching `packages/data-model/**`, the workflow, `package-lock.json` or `docker-compose.e2e.yml` + manual | The mongodump archive reader's real-dump tier (#3046): `test:rs0 -w @gogocash/data-model` against the `docker-compose.e2e.yml` mongod 8.0.28 pin as a single-member replica set on runner loopback, with `mongodump` run inside the same pinned image (the run fails first if the image has no database tools), synthetic data only. Hidden-code scan, then the lane provenance audit (a no-op on PRs, a lane audit on dispatch, using only the automatic read-only workflow token with `contents: read`), before `npm ci --ignore-scripts`; `DATA_MODEL_REQUIRE_RS0=1` so the tier cannot pass by skipping; value-free observations JSON in the step summary; the container is removed with `docker rm -f -v` under `if: always()`. No artifact, no cache, no schedule. The unit tier runs in `ci.yml`. | none |
| `census-mongod-rs0.yml` | PR touching `scripts/migration/census.mjs`, `scripts/migration/lib/**`, `scripts/migration/mongod-checks/**`, `scripts/migration/test/rs0/census-mongod*.mjs`, `packages/db/contracts/code/**`, `packages/data-model/src/**`, the workflow, `package.json`, `package-lock.json` or `docker-compose.e2e.yml` + manual | The census mongod-side checks' real-engine tier (#3029): `test:census-rs0` against the `docker-compose.e2e.yml` mongod 8.0.28 pin (standalone, TTL monitor off, runner loopback only), restoring the synthetic seed archive with the image's own `mongorestore` and running the committed `checks.mongosh.js` (mounted read-only) with its own `mongosh`; the run fails first if either tool is missing. Hidden-code scan, then the lane provenance audit (a no-op on PRs, using only the automatic read-only workflow token with `contents: read`), before `npm ci --ignore-scripts`; `CENSUS_REQUIRE_MONGO=1` so the tier cannot pass by skipping; the container is removed with `docker rm -f -v` under `if: always()`. No artifact, no cache, no schedule. The unit tier runs in `ci.yml`. | none |
| `ops-run-rs0.yml` | PR touching `apps/ops-run/**`, a file the image copies or runs (`scripts/check-migration-ledger.mjs`, `scripts/check-hidden-code.mjs`, the install-closure check), the workflow, `package-lock.json`, `.npmrc` or `docker-compose.e2e.yml` + manual | ops-run's real-engine proof (#3042 S9): `test:rs0 -w @gogocash/ops-run` against the `docker-compose.e2e.yml` mongod 8.0.28 pin as replica set `rs0` on runner loopback (`enableTestCommands=1`, `ttlMonitorSleepSecs=1`), synthetic data only, with `OPS_RUN_REQUIRE_MONGO=1` so the tier cannot pass by skipping; then `apps/ops-run/Dockerfile` built on the runner with the commit as `OPS_RUN_IMAGE_SHA` (never pushed, no registry login) and smoke-tested through the `ops-run` wrapper: dry-run exit 0 with the baked `image_sha`, `NODE_OPTIONS` and a spoofed `OPS_RUN_IMAGE_SHA` ignored, `--apply` exit 4 (G4 refused) with no write, uid 10001, idle process exit 0 on SIGTERM. Hidden-code scan, then the lane provenance audit (a no-op on PRs, using only the automatic read-only workflow token with `contents: read`), before `npm ci --ignore-scripts` of the ops-run closure only; containers removed with `docker rm -f -v` under `if: always()`. No artifact, no cache, no schedule. The unit tier and the image's static contract run in `ci.yml`. | none |
| `sync-bridge-image.yml` | PR touching `apps/sync-bridge/**`, a file the image copies or runs (`packages/data-model/**`, `packages/db/**`, `packages/money/**`, `scripts/migration/lib/**`, `scripts/check-migration-ledger.mjs`, `scripts/check-hidden-code.mjs`, the install-closure CLI), the workflow, `package-lock.json`, `.npmrc` or any `apps/*/package.json` / `packages/*/package.json` (the build stage copies every workspace manifest so `npm ci` installs the closure the install-closure check computes) + manual | The sync bridge's image proof (#3020 packaging): `apps/sync-bridge/Dockerfile` built on the runner (never pushed, no registry login; the build stage's `npm ci` and install-closure check fail the build on any closure mismatch), then smoke-tested with `--network none` and synthetic values only: image config `User` 10001:10001, no exposed port, exec-form `node /app/apps/sync-bridge/bin/sync-bridge.ts` with `CMD ["run"]`; refusals exit 2 (no environment `MONGO_URI_MISSING`, `--start now` `START_NOW_REFUSED`, a connection string as an argument, unechoed); well-formed targets on closed loopback ports exit 4 (could not connect) with no value or host echoed; the transform registry loads every code contract and the domain map; `export-evidence` without arguments exits 2; no test files, lockfile, `.npmrc`, compiler or PGlite in the image and nothing under `/app` writable by uid 10001. Hidden-code scan, then the lane provenance audit (a no-op on PRs, using only the automatic read-only workflow token with `contents: read`), before the build. After the smoke, `images.yml`'s pinned Trivy scans the local image for HIGH/CRITICAL findings (shared `.trivyignore.yaml`, no `--ignore-unfixed`) and writes them to the step summary; the scan is report-only (`--exit-code 0`) until the founder decides whether findings block PRs, and a scanner failure still fails the job. The image is removed under `if: always()`. No npm on the runner, no artifact, no cache, no schedule. The image's static contract runs in `ci.yml`; publishing and the Railway service are deploy steps under #3012. | none |
| `migration-census.yml` | manual (main only), never before the signed G1, G2 and decision-1 ledger entries | D0 census of one exact-key archive (#3029): ledger gate and `census.mjs --check-args` before the fetch, digest-verified restore (no oplog replay) into a networkless mongod with the TTL monitor off, the mongod-side checks on it through `docker exec` only, then a value-free census with their `mongod` section and live contracts as a 7-day artifact. | read-only `MONGO_BACKUP_R2_*` |
| `migration-compare-conformance.yml` | PR touching `apps/migration-compare/**`, the workflow or `package-lock.json` + manual | The nightly compare's real-Postgres tier (#3017): `test:pg` against a fresh `postgres:17` pinned by digest on runner loopback, synthetic data only. Proves the two-session snapshot import PGlite cannot, the read-only session and the restored-seq guard. Hidden-code scan before `npm ci --ignore-scripts`; `COMPARE_REQUIRE_PG=1` so the tier cannot pass by skipping; the container is removed with `docker rm -f -v` under `if: always()`. No artifact, no cache, no schedule. The unit tier runs in `ci.yml`. | none |
| `migration-compare-image.yml` | PR touching `apps/migration-compare/**`, a file the image copies or runs (`packages/data-model/**`, `packages/db/**`, `packages/money/**`, `scripts/check-hidden-code.mjs`, the install-closure CLI and library), the workflow, `package-lock.json`, `.npmrc` or any `apps/*/package.json` / `packages/*/package.json` + manual | The compare service's image proof (#3017 K8): `apps/migration-compare/Dockerfile` built on the runner (never pushed, no registry login; the build stage's `npm ci` and install-closure check fail the build on any closure mismatch, and the aws-cli stage on a zip that does not match its pin), then smoke-tested with `--network none` and synthetic values only: image config `User` 10001:10001, no exposed port, exec-form `node /app/apps/migration-compare/bin/migration-compare-nightly.ts` with no `CMD`; aws-cli 2.22.35 runs; refusals exit 2 (no environment, any argument to the runner, a connection string as a CLI argument, unechoed) and 4 (`COMPARE_PROVIDER=planetscale` and `--provider planetscale`, `provider-unverified`); an unreachable store is recorded as exit 70 `r2-list-failed` with no credential, account id or bucket echoed; no test files, lockfile, compiler, PGlite, mongodb driver or curl in the image and nothing under `/app` writable by uid 10001. Then one synthetic night through the image: `test/support/night-fixture.ts` writes it inside the image with no network (the fixture directories mounted read-only), and the image's CLI runs `night --provider local` against a networkless digest-pinned `postgres:17.11` sidecar over `sslmode=verify-full` (a throwaway CA) and a snapshot exported before group 2, which must exit 0 COUNTING with EXACT evidence and nothing echoed. Hidden-code scan, then the lane provenance audit (a no-op on PRs, using only the automatic read-only workflow token with `contents: read`), before the build. After the night, `images.yml`'s pinned Trivy scans the local image for HIGH/CRITICAL findings (shared `.trivyignore.yaml`, no `--ignore-unfixed`) and writes them to the step summary; report-only (`--exit-code 0`) as for the sync-bridge image, and a scanner failure still fails the job. Containers and the image are removed under `if: always()`. No npm on the runner, no artifact, no cache, no schedule. The image's static contract runs in `ci.yml`; publishing is a founder dispatch of `migration-image-publish.yml`, and the Railway service is a founder deploy step. | none |
| `pg-backup-roundtrip.yml` | PR touching `scripts/pg-backup/**` or the workflow + manual | Synthetic Postgres backup proof (#3023): two ephemeral `postgres:17` containers pinned by digest, a synthetic seed with concurrent writes during `pg_dump -Fc`, the producer against fake R2, then `pg-restore-verify.sh` and a manifest compare. Hidden-code scan first; no `npm ci`, no artifact, value-free step summary. No schedule. | none |
| `pg-restore-drill.yml` | manual (main only); no schedule until enablement (#3023 S7) | Restore one Postgres dump (exact key, or the newest at most 36 h old) into a throwaway digest-pinned `postgres:17` container with `--network none`, after a sha256 check; compare against the producer's value-free manifest. The dead-man pings only on the newest-dump path. | read-only `PG_BACKUP_R2_*` + `PG_RESTORE_DRILL_DEADMAN_URL` |
| `migration-rehearsal.yml` | manual (main only), never before the signed G1, G2 and decision-6 ledger entries | D3 rehearsals 1–2 (#3022): ledger gate and `migration-loader load --check-args` before the fetch, then a digest-verified archive loaded through psql `\copy` into a networkless, digest-pinned postgres 17 (builtin C.UTF-8), a count and v1 round-trip verify, and a value-free rehearsal record with T_etl and T_verify as a 7-day artifact. Never on a schedule, push or PR. | read-only `MONGO_BACKUP_R2_*` |
| `migration-image-publish.yml` | manual (main only): a target (`sync-bridge`, `ops-run`, `migration-loader` or `migration-compare`) and a 40-hex main SHA | The migration images' one publish path (#3042 B3, #3020), a founder Gate-2 step. A secret-free verify job proves the SHA is on main's first-parent chain (for the loader, also that its `docs/migration/ledger` equals main's), runs the hidden-code scan over main's tree and the SHA's tree and the lane provenance audit, and requires GitHub's verification of the SHA itself. The publish job reads main's `.trivyignore.yaml` at the dispatched main tip, refuses a SHA already published for the image (only a registry not-found answer counts as absent), installs Trivy, then runs `COMMIT_SHA=<sha> depot bake <target>` pushed to `ghcr.io/mygogocash/<image>` by digest only (no tag) with an SBOM and max provenance attached, proves the registry serves that digest with both attestations, runs Trivy HIGH/CRITICAL on the exact digest (main's `.trivyignore.yaml`, no `--ignore-unfixed`), and only then tags `<image>:<sha>` and prints the digest to the step summary. Never writes Railway; no push, PR or schedule trigger. The registry is pending founder decision 3042-F1; the pg-backup producer joins when #3023 S6 picks image by digest. | `GHCR_TOKEN` (optional `GHCR_USERNAME`) in the publish job only; OIDC → Depot |
| `migration-roundtrip.yml` | manual (main only), never before the signed G1, G2 and decision-6 ledger entries | D2 full-snapshot round trip (#3025): ledger gate, then `roundtrip.ts --check-args` (the archive rule, the W0 canary file and the decoder self-test) before the fetch, then the digest-verified archive round-tripped under relation v1 by the data-model `test:roundtrip` CLI in the digest-pinned `node:26.5.1-slim` image with `--network none`, a read-only root and read-only mounts. The W0 canary rides through the CLI and every sink is scanned for its token; counts-only step summary and the value-free report as a 7-day artifact. Never on a schedule, push or PR. | read-only `MONGO_BACKUP_R2_*` |
| `posthog-control-plane.yml` | manual | Read-only plan, or protected main-only plan/apply/re-plan. | environment-scoped PostHog personal keys |
| `railway-config-drift.yml` | manual (main only) | Compare Railway service config drift. | environment-scoped Railway token |
| `native-android.yml` | manual | `eas build --local` Android on `depot-ubuntu-24.04-8` (#1131 Phase 3). EAS still owns credentials/versioning. | `EXPO_TOKEN`; optional `DEPOT_TOKEN` |
| `native-ios.yml` | manual | EAS **cloud** iOS build; the runner only submits the job, because a local iOS build needs macOS/Xcode that Linux cannot host. Optional opt-in App Store Connect submit. | `EXPO_TOKEN` |
| `production-smoke.yml` | cron `0 2,14 * * *` + push → `production` + manual | External uptime + `scripts/railway-acceptance.sh` foreign-host guard on canonical prod hosts + `scripts/check-production-assetlinks.mjs` (production hosts serve only production assetlinks fingerprints, #2994). Restores the retired Actions production smoke on Depot. | `CLOUDFLARE_ACCESS_CLIENT_ID` / `CLOUDFLARE_ACCESS_CLIENT_SECRET` |
| `staging-smoke.yml` | cron `0 2,14 * * *` + manual | Staging custom-domain health + foreign-host guard. Optional Involve postback when `INVOLVE_POSTBACK_TEST_TOKEN` is set. | Access token pair; optional `INVOLVE_POSTBACK_TEST_TOKEN` |

Every third-party action is pinned to a full commit SHA. Downloaded scanner and
native-tool archives are verified against their official release SHA-256 values
before extraction; npm-distributed CLIs stay inside the repository's seven-day
release-age window.

## Runner sizing

| Job class                                                    | Label                  |
| ------------------------------------------------------------ | ---------------------- |
| Heavy (api / app / admin / repo-wide)                        | `depot-ubuntu-24.04-8` |
| Medium (mcp / knowledge / delivery / secrets / bake / scans) | `depot-ubuntu-24.04-4` |
| Light (changes / workflows / ci-gate)                        | `depot-ubuntu-24.04`   |

## Secrets (Depot CI settings)

Depot never receives `MONGO_BACKUP_URI` and never produces a dump. The restore
workflow receives only four workflow-scoped, read-only
`MONGO_BACKUP_R2_{ACCOUNT_ID,ACCESS_KEY_ID,SECRET_ACCESS_KEY,BUCKET}` values
for the private bucket. Never reuse app `R2_*` (public media).
The producer publishes a SHA-256 sidecar beside each archive; the drill
requires an exact digest match before restoring into an authenticated Mongo
container exposed only on runner loopback.

Postgres backups (#3023) follow the same split. Depot never receives `PG_BACKUP_DATABASE_*`
or the offsite `PG_BACKUP_OFFSITE_R2_*` keys, and never produces a dump (zero-loss
plan §2.3). The producer is planned as a private Railway service, pending the
founder's S6 decision. `pg-restore-drill.yml`
receives only four workflow-scoped, read-only
`PG_BACKUP_R2_{ACCOUNT_ID,ACCESS_KEY_ID,SECRET_ACCESS_KEY,BUCKET}` values for
the primary pg_dump bucket, used only by its guard and fetch steps, and
`PG_RESTORE_DRILL_DEADMAN_URL`, used only by its guard and dead-man ping. See
[`scripts/pg-backup/README.md`](../../scripts/pg-backup/README.md).

Image publish: set `GHCR_TOKEN` (PAT with `write:packages`) if the default
`GITHUB_TOKEN` cannot publish to the `mygogocash` GHCR namespace.

Native Android (`native-android.yml`): set `EXPO_TOKEN` (EAS access token) so
`eas build --local` can fetch signing credentials. Optional `DEPOT_TOKEN` enables
Gradle remote cache via `apps/app/plugins/withDepotBuildCache.js`. Never name a
client env `EXPO_PUBLIC_DEPOT_*` — that prefix is inlined into the JS bundle.

PostHog control plane: create Depot environments named `posthog-preview-plan`,
`posthog-production-plan`, `posthog-preview-apply`, and
`posthog-production-apply`, and scope each key to its environment
(`depot ci secrets set ... --env posthog-production-apply`). Set
`POSTHOG_PROJECT_ID` as an environment variable; the reviewed workflow pins
GoGoCash to PostHog US so a personal key cannot be redirected. Use a read-only
personal key for plan and a scoped write key for apply. Never copy either
personal key into Railway runtime variables.

**These environments are secret scopes, not approval gates.** Depot CI lists
`jobs.<job_id>.environment` ("Deployment environments") as unsupported, so it
matches the name to pick a secret variant and enforces nothing else; GitHub
deployment protection rules are unavailable on this org's free plan for a
private repo. A reviewer approval on the apply environments cannot be turned
on today — do not document one (#2718). The apply gate is instead
`confirm_plan_digest`: `plan` prints a digest of the diff it showed, and
`apply` recomputes it against live state in-process and refuses to write
unless the operator hands the same digest back.

Web source maps: set branch-scoped variants of `POSTHOG_CLI_API_KEY`,
`POSTHOG_CLI_PROJECT_ID`, and `POSTHOG_CLI_HOST`, restricted to this repository
and `images.yml`. Preview and production must target distinct PostHog projects.
The API key needs only `error_tracking:write` and `organization:read`. BuildKit
mounts it into deploy targets; never convert it to a Docker build argument.
Set `PREVIEW_PUBLIC_BUILD_CONFIG_JSON` and
`PRODUCTION_PUBLIC_BUILD_CONFIG_JSON` under the same repo/workflow/branch
boundaries. They contain only browser-public auth/analytics identifiers;
`scripts/deployment/public-build-config.mjs` rejects private or unknown fields
and emits only a value-free fingerprint.

Import from GitHub once: `depot ci migrate secrets-and-vars`.

## Contract

`scripts/ci-workflows.test.mjs` (pre-push + workflows job) keeps this tree lean,
Depot-only, and secret-safe. Promotion separately requires the `CI gate` and
`Release readiness · DevSecOps` checks; see
[`docs/release-readiness.md`](../../docs/release-readiness.md).

## Related

[`docs/depot.md`](../../docs/depot.md),
[`docs/depot-railway-image-cutover.md`](../../docs/depot-railway-image-cutover.md),
[`knowledge/delivery/ci-workflows.md`](../../knowledge/delivery/ci-workflows.md).
