---
type: Index
title: Delivery
description: Environments, hosts, deploy lanes, and what can ship over the air.
tags: [audience:internal, delivery]
timestamp: 2026-12-12T00:00:00Z
---

# Delivery

Where code runs and how it gets there. This is the highest-traffic source of
wrong answers in this repo — check here before assuming any host, branch, or
deploy mechanism.

**CI runs on Depot, cost-lean and advisory.** GitHub Actions was retired for cost on
2026-07-25 and came back in a lean form on 2026-07-26 (PR #946: a PR gate plus the
offsite Mongo backups). Native Depot CI has replaced it: the CI gate (`ci.yml`), the
Postgres backup (`postgres-backup.yml`) and the restore drills
(`postgres-restore-drill.yml`, and `mongo-restore-drill.yml` for the Railway Mongo
archive) run from `.depot/workflows`. `.github/workflows` holds one active workflow,
`native-ios-macos.yml`, plus `_retired/`; the MongoDB backup workflow
(`mongo-r2-backup.yml`) is retired there. The gate is advisory on the Free plan, so
the `.githooks/` git hooks stay load-bearing; they are no longer the only gate. See
[deploy-lanes](./deploy-lanes.md) and [ci-workflows](./ci-workflows.md).

## Concepts

- [production-cutover-status](./production-cutover-status.md) — Live production runs on Cloudflare Workers and Containers (Singapore) with Neon PostgreSQL 19; the four retired Railway services were deleted on 10 Dec 2026. Founder close-out: delete the last two Railway archive services after about 17 Dec 2026, and confirm Cloud Run stays at scale-to-zero.
- [kill-switches](./kill-switches.md) — ⚠️ emergency brakes and the never-two-schedulers rule
- [environments](./environments.md) — Canonical hostnames for dev, staging, and production. Hyphens, not dots.
- [media-buckets](./media-buckets.md) — ⚠️ the staging R2 bucket is load-bearing for production
- [deploy-lanes](./deploy-lanes.md) — what actually deploys what
- [ota-vs-native](./ota-vs-native.md) — when OTA works and when a rebuild is mandatory
- [design-mix-default](./design-mix-default.md) — every build ships the new design unless `EXPO_PUBLIC_DESIGN_MIX=none`
- [play-production-access](./play-production-access.md) — live Play production gate, Open/Closed/Production receipts, `production-open` submit profile
- [app-store-review](./app-store-review.md) — iOS 1.0 is public (Ready for Distribution); GOGO HOLDING enrollment `4J79CNBTJZ` still Pending; SIWA Identifiers unreachable
- [email-auth](./email-auth.md) — apex SPF must be a single record; Google DKIM authenticating; LINE DMARC reject history
- [legacy-gcp](./legacy-gcp.md) — Retained for rollback only. Do not decommission without an explicit signal.
- [integration-scope](./integration-scope.md) — what is excluded in backend mode, what must keep working
- [eas-profiles](./eas-profiles.md) — build profiles, the SDK pin, the iOS credentials blocker
- [ci-workflows](./ci-workflows.md) — native Depot CI: the PR gate, DevSecOps, image publish, the Postgres backup and restore drills, and what the retired lanes did
- [check-map](./check-map.md) — every push-gate check and the CI job that runs it; a root-file change leaves app and admin tests to CI
- [stacked-prs](./stacked-prs.md) — do not stack a new PR on an open PR for the same card; wait until it merges, then branch from main. Other splits stay stacked; CI stays main-base until the founder Depot-cost call
- [release-evidence](./release-evidence.md) — one correlation contract across GitHub, Depot, Cloudflare, PostHog, Slack, and AI operators
- [cursor-cloud](./cursor-cloud.md) — Cursor Cloud VM startup/run caveats: Node 24, local Mongo replica set, the three dev servers
