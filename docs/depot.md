# Depot — maximize the subscription

GoGoCash pays for Depot. The private monorepo runs **native Depot CI** only —
no active `.github/workflows/*.yml` (retired under `_retired/`).

## What's wired

| Surface | Where | What you get |
| --- | --- | --- |
| Native Depot CI | `.depot/workflows/*` | PR gate, DevSecOps, bake, image publish, pre-deploy verify, backup break-glass |
| Native Android (EAS local) | `.depot/workflows/native-android.yml` | Manual `eas build --local` on `depot-ubuntu-24.04-8` (#1131). Credentials stay on EAS. |
| Native iOS (EAS cloud) | `.depot/workflows/native-ios.yml` | Manual EAS **cloud** build on `depot-ubuntu-24.04-4`. Not `--local`: an iOS build needs macOS/Xcode, so the runner submits and Expo's fleet compiles. Optional opt-in submit to App Store Connect. |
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

## Runner sizing

| Job class | Label | Why |
| --- | --- | --- |
| Heavy (api / app / admin / repo-wide) | `depot-ubuntu-24.04-8` | Jest + tsc + knip want RAM/CPU |
| Medium (mcp / knowledge / delivery / secrets / docker bake / scans) | `depot-ubuntu-24.04-4` | Install + scan |
| Light (changes / workflows / ci-gate) | `depot-ubuntu-24.04` | Cheap fan-out |

## Auth

- **OIDC** for Depot builds: project `8jr212srbj` → trust GitHub `mygogocash` / `gogocash-monorepo`.
- **GHCR push**: Depot CI **requires** Depot secret `GHCR_TOKEN` — a GitHub PAT
  with `write:packages` (and `read:packages`). `GITHUB_TOKEN` **cannot** auth to
  ghcr.io on Depot CI ([compatibility](https://depot.dev/docs/ci/compatibility)).
  Optional `GHCR_USERNAME` overrides the login username (defaults to
  `github.actor`, the PAT owner). Set with `depot ci secrets set GHCR_TOKEN`
  (and optionally `GHCR_USERNAME`). Org package settings must allow that actor
  to write `mygogocash/gogocash-app-web`.
- **Depot CI secrets**: `depot ci secrets list` — backup must use `MONGO_BACKUP_R2_*`, not app `R2_*`.
- **Native Android local lane**: `EXPO_TOKEN` (required) + optional `DEPOT_TOKEN` for Gradle Cache. Never `EXPO_PUBLIC_DEPOT_TOKEN`.
- Prefer **`EAS_GRADLE_CACHE`** on cloud EAS builds (#1131 Phase 1). Depot Cache is a measured challenger / local-lane replacement, not the default.

## Railway image cutover

Bake + GHCR publish is live on push to `preview` / `production`. Railway still
builds from Dockerfiles until each service Source is flipped to the GHCR image.
Founder runbook: [depot-railway-image-cutover.md](./depot-railway-image-cutover.md).

## Related

[ci-workflows](../knowledge/delivery/ci-workflows.md),
[deploy-lanes](../knowledge/delivery/deploy-lanes.md).
