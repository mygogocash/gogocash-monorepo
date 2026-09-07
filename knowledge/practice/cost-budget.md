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

**The two cliffs have different data sources, so they are checked
differently.** This previously read "there is no data source for either
counter". That is right about MAU and wrong about builds: the build cliff never
needed a billing endpoint, only a build **count**, and `eas build:list --json`
is exactly that.

| Cliff | Source | How it is checked |
| --- | --- | --- |
| EAS Update MAU | Expo dashboard only | By hand, per the release checklist |
| Cloud builds 15+15 | `eas build:list --json` | `npm run cost:eas-build-quota` |

```sh
npm run cost:eas-build-quota      # exits 1 on over-quota or unknown
```

`scripts/eas-build-quota-check.mjs` counts the current UTC month per platform
and warns at 60%. Three things it deliberately does:

- **Counts every record, including `ERRORED` and `CANCELED`.** Whether Expo
  refunds a failed build against the allowance is undocumented. Overcounting
  warns early; undercounting warns never.
- **Refuses to report headroom it cannot prove.** `--limit` caps at **50** and
  returns an *empty result rather than an error* when exceeded. A full page of
  50 may be truncated, and a truncated page undercounts. When the oldest record
  in the page falls inside the current month, the check reports `unknown` and
  exits non-zero rather than a comfortable-looking number.
- **Needs no new credential.** It reuses the operator's existing `eas-cli`
  login. `EXPO_ACCESS_TOKEN` in the API remains the **Push** credential and is
  not involved.

Local builds do not appear here and should not: `eas build --local` creates no
build record at all, so every record this counts is a cloud build — precisely
the population the quota governs.

**MAU still has no reachable source.** An alert that cannot read its input
would never fire while looking like coverage, which is worse than a documented
manual check, so that one stays in
[store-release-checklist](../../docs/store-release-checklist.md) beside the
OTA-first gate. Automating it needs an EAS GraphQL credential with usage scope
wired to a cron in `apps/api/src/ops-alert`.

**The Depot grant expires one year after redeem — spend it, do not conserve
it.** Billing exposes `Remaining Committed Usage Credit`, read **$4,591.37** of
the $5,000 grant on 2026-09-03, plus `Next Invoice: Oct 1, 2026 ($0.00)`. That
is a balance, not the deadline; the expiry is one year from redeem and is not
shown on that page.

A credit that expires unspent is forfeited, so the risk here is
**underspending**. Against roughly 11 months of runway the $200/mo subscription
consumes ~$2,200, leaving **~$2,391 that would be lost**. Treat about
**$425/month of Depot spend as free** until the deadline. Maximising builder
size, cache storage, and concurrency is the correct use of this grant.

Project `default` (`8jr212srbj`) is provisioned accordingly: **Extra Large,
64 CPU / 128 GB at $0.16/min**, 1000 GB cache storage, 30-day cache retention,
horizontal autoscaling at 16 builds per instance. Cache clones on autoscaled
instances are not persisted and are not billed, so concurrency does not multiply
storage cost.

**`Build Timeout` is unset on that project, which is the one real hazard in the
configuration.** A hung container build on a $0.16/min builder burns about
$9.60/hour with nothing to stop it, and it occupies the lane while doing so.
Set a cap even though the money is use-it-or-lose-it.

**Expo is on Starter until 2026-09-05, then Free.** The subscription reads
`Canceled - active until September 5, 2026` with the Free plan change scheduled
for that date. The final Starter invoice is **$47.00**, entirely `Builds`
additional usage on top of the $45 build credit Starter includes.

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
