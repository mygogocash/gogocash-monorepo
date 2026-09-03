---
type: Policy
title: Cost budget
description: Pillar 5 — lean compute, Depot subscription maximize, preserved EAS quota, cached third-party calls.
tags: [audience:internal, practice, cost]
timestamp: 2026-07-28T00:00:00Z
---

# Cost budget

Runway is an engineering constraint, not a finance problem. Max runway, lean
compute.

## Infra & DB optimization

Design queries, caches, and indexes to minimise CPU and RAM across Railway and
managed databases. Staging Atlas is **M0 / 512 MB** — it cannot hold a
production dataset.

## Build & pipeline quota preservation

Prefer hot updates / dynamic deployment strategies where appropriate — ship
JS-only fixes over the air (Expo OTA) to conserve native build quota and compute.
The rules for what OTA can and cannot carry are in
[ota-vs-native](../delivery/ota-vs-native.md).

Every native build is gated by an **OTA-first check** in
`docs/store-release-checklist.md`. Do not trigger a native build for changes that
do not touch native code, native modules, plugins, SDK versions, or `eas.json`.

**Depot compute migration (Option 2):**
- Android native builds run locally on Depot CI (`depot-ubuntu-24.04-8`) via
  `.depot/workflows/native-android.yml`.
- iOS native builds run locally on Depot macOS (`depot-macos-26`) via
  `.github/workflows/native-ios-macos.yml` (sole GitHub Actions exception, $0 GH minutes).
- Expo drops to **Free** ($0/mo), preserving managed credentials, remote version
  codes, EAS Submit, and EAS Update (up to 1,000 MAU ceiling).

### The two Expo Free cliffs

Free has no overage pricing. Crossing a limit does not produce an invoice, it
produces an **outage**, so both need watching before they are reached.

| Cliff | Free limit | Warn at | What breaks on crossing |
| --- | --- | --- | --- |
| EAS Update MAU | **1,000** | **600** (60%) | OTA delivery stops. The hotfix lane dies silently — no error, updates simply stop reaching phones. |
| EAS cloud builds | **15 iOS + 15 Android** / month | **9** either platform (60%) | Cloud builds refuse. Only consumed when a Depot lane fails and someone falls back, so sustained burn means the Depot lane is broken. |

MAU was **37 of 3,000** on Starter, so the 1,000 ceiling is not close today. It
is a *success* threshold: this is a growth-facing consumer app with Play and App
Store presence, and 1,000 monthly actives is a milestone worth reaching — which
is exactly when the OTA lane would stop.

**Checked by hand, deliberately, not by an ops alert.** The `apps/api`
ops-alert catalog is the right shape for a quota tripwire
(`ops.affiliate.involve_mint_quota_warn` is the precedent), but there is no
data source for either counter: `EXPO_ACCESS_TOKEN` in the API is the **Push**
API credential, not billing, and the `eas` CLI exposes no usage or billing
command. An alert that cannot read its input would never fire while looking
like coverage, which is worse than a documented manual check.

To automate later, the missing piece is an Expo billing/usage read — an EAS
GraphQL credential with usage scope, wired to a cron in `apps/api/src/ops-alert`.
Until that exists, the check lives in
[store-release-checklist](../../docs/store-release-checklist.md) next to the
OTA-first gate, where a human is already deciding whether to spend a build.

**Depot is subscribed** — the private repo runs **native Depot CI only**
(`.depot/workflows/*`) plus the single Depot macOS runner exception in GitHub
Actions; active GitHub Actions CI workflows remain retired so we do not burn
private-repo Actions minutes. Maximize Depot runners, bake/cache, and GHCR
publish. Local git hooks remain load-bearing; see
[ci-workflows](../delivery/ci-workflows.md).

## Third-party API caching

Cache external service calls — affiliate networks, SMS/auth providers, AI token
calls — to prevent pay-per-call billing spikes.

## Precedent: GitHub Actions

CI was **deleted for cost** on 2026-07-25, lean-reintroduced on Depot runners,
then cut over to **native Depot CI** for the private repo. That pressure is why
we maximize the Depot subscription and keep hooks as the always-on gate. See
[deploy-lanes](../delivery/deploy-lanes.md).
