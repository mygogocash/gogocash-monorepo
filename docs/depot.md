# Depot — maximize the subscription

GoGoCash pays for Depot. The private monorepo runs **native Depot CI** only —
no active `.github/workflows/*.yml` (retired under `_retired/`).

## What's wired

| Surface | Where | What you get |
| --- | --- | --- |
| Native Depot CI | `.depot/workflows/*` | PR gate, DevSecOps, bake, image publish, pre-deploy verify, scheduled prod/staging smoke, backup break-glass |
| Scheduled smoke | `.depot/workflows/production-smoke.yml`, `staging-smoke.yml` | Twice-daily external uptime + cross-env API-host guard (restored from retired Actions crons) |
| Native Android (EAS local) | `.depot/workflows/native-android.yml` | Manual `eas build --local` on `depot-ubuntu-24.04-8` (#1131). Credentials stay on EAS. |
| Native iOS (**primary**) | `.github/workflows/native-ios-macos.yml` | `eas build --local` on `depot-macos-26` (Xcode pinned). Compute is Depot's, billed to the subscription. **Use this lane.** |
| Native iOS (fallback) | `.depot/workflows/native-ios.yml` | Manual EAS **cloud** build on `depot-ubuntu-24.04-4`. Not `--local`: an iOS build needs macOS/Xcode, so the runner submits and Expo's fleet compiles. **Kept deliberately** as the escape hatch when the macOS lane is broken — but it spends Expo cloud quota, which on Free is 15 builds/month with a 45-minute timeout. Every run here is a signal the primary lane needs fixing. |
| Container builds | `docker-bake.hcl` | `cache-warm` + `preview` + `production` groups |
| Project link | `depot.json` → `8jr212srbj` | Local `depot build` / bake share the same cache |
| Deploy registry | `ghcr.io/mygogocash/*` | Durable tags Railway can pull (Depot Registry stays the build cache) |
| Gradle remote cache (challenger) | `apps/app/plugins/withDepotBuildCache.js` | `HttpBuildCache` → `cache.depot.dev` when `DEPOT_TOKEN` is set; no-op when unset |

## Local builds (warm the same cache)

```bash
# One target — save-tag must be a bare Docker tag (no colon); Depot maps it to
# registry.depot.dev/8jr212srbj:<save-tag>
depot build -f apps/api/Dockerfile --project 8jr212srbj --save --save-tag gogocash-api-local .

# Cache-warm group
depot bake -f docker-bake.hcl --project 8jr212srbj --save cache-warm

# Preview deploy tags (needs docker login ghcr.io)
COMMIT_SHA=$(git rev-parse HEAD) depot bake -f docker-bake.hcl --project 8jr212srbj --push preview

# Or npm aliases
npm run depot:build:api
npm run depot:bake
```

## macOS is not on Depot CI — this is why one workflow lives in `.github`

Depot CI (`.depot/workflows/*`) has **no macOS sandboxes**. macOS exists only on
Depot's **GitHub Actions runner** product (`depot-macos-26`), which requires the
**Startup** tier. iOS needs Xcode, so a native iOS build cannot run on Depot CI
at any size.

That is the entire reason `.github/workflows/native-ios-macos.yml` exists as the
**single** exception to the GitHub Actions retirement — see
[GITHUB-ACTIONS-RETIREMENT](./GITHUB-ACTIONS-RETIREMENT.md). It burns no
private-repo Actions minutes because Depot supplies the runner.

Written down so the next person does not re-run the whole "can we move iOS to
Depot CI?" research pass and arrive back here. The answer is no, and the
workaround is already shipped.

## Runner sizing

| Job class | Label | Why |
| --- | --- | --- |
| Heavy (app test shards / admin-test / mutation, advisory) | `depot-ubuntu-24.04-8` | CPU-bound Jest, Vitest, tsc and Stryker |
| Medium (api typecheck / app typecheck + lint / api test shards + join / delivery + delivery-2 + delivery-api-shards / semgrep / bake; perf budgets; real-Mongo recorded nightly) | `depot-ubuntu-24.04-4` | Install plus a step that needs the memory or CPU of `-4` |
| Light, installed (api lint / admin typecheck + lint / mcp / packages / repo-wide / gototrack / cache writer / gitleaks / trivy; E2E preview), since #7020 cut 3 | `depot-ubuntu-24.04` | Install plus a short scan, lint or test run at low CPU |
| Light (changes / workflows / ci-gate / knowledge / secrets; pre-deploy verify, smokes, Railway drift) | `depot-ubuntu-24.04` | Install-free or poll-bound |

## Auth

- **Depot builds on Depot CI** (project `8jr212srbj`) authenticate with the
  `DEPOT_TOKEN` Depot CI injects into every job, pull-request jobs included.
  `depot/bake-action` uses it before it tries OIDC, so no OIDC trust is involved
  (#7026 review L1). Keeping pull-request code out of the project needs a
  Depot-side control on that job token, not a trust-policy change.
- **GHCR push**: Depot CI **requires** Depot secret `GHCR_TOKEN` — a GitHub PAT
  with `write:packages` (and `read:packages`). `GITHUB_TOKEN` **cannot** auth to
  ghcr.io on Depot CI ([compatibility](https://depot.dev/docs/ci/compatibility)).
  Optional `GHCR_USERNAME` overrides the login username (defaults to
  `github.actor`, the PAT owner). Set with `depot ci secrets set GHCR_TOKEN`
  (and optionally `GHCR_USERNAME`). Org package settings must allow that actor
  to write `mygogocash/gogocash-app-web`.
- **Depot CI secrets**: `depot ci secrets list` — backup must use `MONGO_BACKUP_R2_*`, not app `R2_*`.
- **Native Android local lane**: `EXPO_TOKEN` (required). No profile reads Depot Cache: the Gradle build cache is off and `DEPOT_TOKEN` is blank in the build step (#7011 item 4). Never `EXPO_PUBLIC_DEPOT_TOKEN`.
- Prefer **`EAS_GRADLE_CACHE`** on cloud EAS builds (#1131 Phase 1). Native builds in CI use no Depot Cache: any job can write it, pull requests included (#7011 item 4).

## Railway image cutover

Bake + GHCR publish is live on push to `preview` / `production`. Railway still
builds from Dockerfiles until each service Source is flipped to the GHCR image.
Founder runbook: [depot-railway-image-cutover.md](./depot-railway-image-cutover.md).

## Related

[ci-workflows](../knowledge/delivery/ci-workflows.md),
[deploy-lanes](../knowledge/delivery/deploy-lanes.md).
