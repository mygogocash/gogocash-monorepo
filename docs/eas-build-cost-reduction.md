# EAS build cost — can Depot retire the Expo workflow?

Research and decision record. Written 2026-09-03 against a live overage:
**Expo Starter $19/mo + $92 builds − $45 credit = $66 this cycle (+$47 over).**

**Decision (founder, 2026-09-03): Option 2 — stop paying for EAS Build.**
A **$5,000 Depot credit** is available, which changes the answer below: iOS
does not have to become laptop-bound, it moves to Depot macOS runners.

Short answer: Depot can retire EAS Build **compute** on both platforms, but not
Expo. Expo stays alive on the **Free** plan for the four things it is uniquely
good for — managed credentials, `appVersionSource: remote` version codes, EAS
Submit (free on every plan), and EAS Update OTA within Free's 1,000-MAU
allowance. Android compute has a scaffolded lane that has never been measured;
iOS compute needs a new lane on `depot-macos-26`, which is only purchasable at
Depot's Startup tier — hence the credit.

## Where the $92 goes

| Line | Rate | Count | Cost |
| --- | --- | --- | --- |
| Android `large` | $2/build | 23 | $46 |
| iOS `large` | $4/build | 11 | $44 |
| Android `medium` | $1/build | 2 | $2 |

Everything else on the Expo bill is free headroom: MAU 37/3,000, edge bandwidth
675.78 MiB/100 GiB, Observe events 4,556/500K, uploaded builds 0/25, waived
builds 5/10. **The bill is builds and nothing but builds.**

`eas.json` marks `large` on `beta`, `production`, and `production-closed`
(which extends `production`). Android's default `resourceClass` is `medium`
([Expo docs](https://docs.expo.dev/eas/json/)), so all 23 `large` Android
builds came from release-class profiles. That `large` pin is not waste — it was
bought deliberately in #1131 action 1.3 to cut wall-clock.

**34 native builds in one cycle is the root cause.** No infra migration fixes a
cadence that rebuilds a binary to test JavaScript.

## Verified constraints (2026-09-03)

### Depot

| Fact | Source |
| --- | --- |
| Depot CI (`.depot/workflows/*`, what this repo runs) is **Linux only** — "Depot CI doesn't provide sandboxes macOS or Windows" | [docs/ci/overview](https://depot.dev/docs/ci/overview) |
| Depot GitHub Actions runner labels are **not compatible** with Depot CI — separate products | same |
| `depot-ubuntu-24.04-8` = 8 vCPU / 32 GB, **$0.024/min**, 4x minute multiplier | [runner-types](https://depot.dev/docs/github-actions/runner-types) |
| Depot CI overage bills **$0.00005/sec/vCPU** = $0.024/min at 8 vCPU (same rate) | [pricing](https://depot.dev/pricing) |
| macOS exists only on the **GitHub Actions runner** product: `depot-macos-26/-15/-14`, 8 vCPU / 24 GB, **$0.08/min** | [runner-types](https://depot.dev/docs/github-actions/runner-types) |
| macOS is gated to **Startup ($200/mo)** or Business. Developer ($20/mo) is Linux + Windows | [pricing](https://depot.dev/pricing) |
| macOS capacity "not fully elastic" (Apple licensing) → longer queues | [runner-types](https://depot.dev/docs/github-actions/runner-types) |
| Included: Developer 2,000 min, Startup 20,000 min — **shared** across GH Actions runners, Depot CI, and container builds | [pricing](https://depot.dev/pricing) |
| Depot Cache works from **any** CI or local machine; default retention **14 days**; storage overage $0.20/GB/mo | [cache/overview](https://depot.dev/docs/cache/overview) |
| Gradle wiring = `HttpBuildCache` → `https://cache.depot.dev`, `username` empty (or org ID for a *user* token), `password` = Depot token | [cache/reference/gradle](https://depot.dev/docs/cache/reference/gradle) |
| Depot's **GitHub Actions runners** auto-wire Depot Cache via a shipped `init.gradle`. Not documented for Depot CI sandboxes — keep the config plugin | same |

`est` correction to #1131's cost table: it quoted `depot-ubuntu-24.04-8` at
$0.016/min. Today's published rate is **$0.024/min**. Use the new number.

### Expo

| Fact | Source |
| --- | --- |
| Free $0 (15 Android + 15 iOS builds, no `large`, **45-min timeout**, low-priority queue with "90+ minutes" waits) | [expo.dev/pricing](https://expo.dev/pricing) |
| Starter $19/mo + **$45 credit**, **2-hour timeout**, high-priority queue, **1 concurrency** (+$50 each, max 5 extra) | same |
| Production $199/mo + $225 credit | same |
| Per-build: Android medium $1 / large $2, iOS medium $2 / large $4 | same |
| Credits "reset at the start of the billing period and expire at the end" — no rollover | [usage-based-pricing](https://docs.expo.dev/billing/usage-based-pricing/) |
| "Builds that are canceled before any work is done are not charged" | same |
| **EAS Submit is included on every plan**, Free through Enterprise | [expo.dev/pricing](https://expo.dev/pricing) |
| `eas build --local` contacts EAS only to verify `@account/slug` and download managed credentials | [local-builds](https://docs.expo.dev/build-reference/local-builds/) |
| `--local` ignores `eas.json` `node`, `yarn`, `fastlane`, `cocoapods`, `ndk`, `image` | same |
| `expo-updates` supports a custom server (`updates.url` + `runtimeVersion`); official sample `expo/custom-expo-updates-server` | [sdk/updates](https://docs.expo.dev/versions/latest/sdk/updates/) |
| EAS builds this app (SDK 57 / RN 0.86) on image **`macos-tahoe-26.5-xcode-26.6`** — Xcode **26.6**, CocoaPods 1.16.2, fastlane 2.236.1 | [infrastructure](https://docs.expo.dev/build-reference/infrastructure/) |
| iOS resource classes: medium **5 vCPU / 20 GiB**, large **10 vCPU / 40 GiB** | same |

### What Expo Free actually gives up (the downgrade target)

| | Free | Starter (today) |
| --- | --- | --- |
| Price | **$0** | $19/mo + $45 credit |
| Cloud builds | **15 Android + 15 iOS**, `medium` only | usage-based, `large` available |
| Build timeout | **45 min** | 2 hours |
| Queue | Low priority, "90+ minutes" at peak | High priority |
| **EAS Update** | **1,000 MAU**, unlimited updates, 100 GiB bandwidth, 20 GiB storage | 3,000 MAU |
| EAS Submit | **included** | included |
| Managed credentials + remote version codes | **kept** | kept |
| Update / Errors / Navigation dashboards | — | ✓ |
| Observe events | 100K | 500K |
| Log retention | 30 days | 90 days |
| Projects | 25 | 50 |

Source: [expo.dev/pricing](https://expo.dev/pricing). Current usage is **37 of
3,000 MAU** and 675.78 MiB of bandwidth, so Free's update allowance has ~27x
headroom — **OTA survives the downgrade and #2132 stops being blocking.**

The two things Free takes away that can actually bite: the **45-minute cloud
timeout** (only reachable if a Depot lane fails and someone falls back), and the
**1,000-MAU update ceiling with no overage pricing** — crossing it produces an
outage, not an invoice. Both get tripwires.

**`unverified`** — whether `eas build --local` is billed. It is stated nowhere:
not on the pricing page, not in `billing/faq`, not in `billing/usage-based-pricing`,
not in `build-reference/local-builds`. Structurally it should be free (no EAS
worker runs), and #2131 already assumes so. **Prove it with one build and a
Usage-page delta before betting the plan on it** (Usage display lags up to 24 h).

### This repo

| Fact | Where |
| --- | --- |
| Gate 1 **PASS, measured** 2026-07-28: baseline `RUN_GRADLEW` 15.49 min / wall 17.17 → cold 6.73 / 8.26 → **warm 2.93 / 4.46** | #1131 closeout comment |
| Phase 2 (Depot Cache challenger) **skipped** — Gate 1 already beat 8 min | same |
| Phase 3 scaffold merged (#1133) but **Gate 3 was never measured** — the Depot Android lane has no number | same |
| `native-android.yml` expects `secrets.DEPOT_TOKEN`; Depot CI has **no such secret** — only `DEPOT_ORG_TOKEN` in variants `gogocash-doc`/`preview`/`staging`/`production`, and **no workflow references it** | `depot ci secrets list` |
| So a Gate 3 run today would have the Depot Gradle cache **silently disabled** (the plugin degrades when the token is empty) → a false-negative timing | `apps/app/plugins/withDepotBuildCache.js` |
| `native-android.yml` sets no `EAS_LOCAL_BUILD_ARTIFACTS_DIR` and has **no artifact upload step** — the AAB dies with the sandbox | `.depot/workflows/native-android.yml` |
| `scripts/ci-workflows.test.mjs:420-428` asserts **zero** `.yml` files in `.github/workflows` — so any GitHub Actions lane, including a macOS one, fails pre-push until the guard is amended to an allowlist | that file |
| The `/expo export/i`, `/eas build/i`, `/runs-on:\s*macos/i` patterns are scoped to the **`ci.yml` stays lean** test only — they police the PR gate, not `.github/workflows` | `scripts/ci-workflows.test.mjs:570-587` |
| Depot's `depot-macos-26` is GitHub's `macos-26-arm64` image: Xcode **26.6 default** (26.0.1-26.5 also installed), CocoaPods 1.17.0, fastlane 2.237.0, Node 24.18.0 | [runner-images README](https://github.com/actions/runner-images) |
| Repo needs Node **26.5.1** (`.nvmrc` = 26); `.depot/actions/setup-node-monorepo` pins it and works from GitHub Actions too | `.depot/actions/setup-node-monorepo/action.yml` |
| `withDepotBuildCache` is registered in `app.config.js:533` and gated on `DEPOT_TOKEN` | `apps/app/app.config.js` |
| EAS credentials, keystore, iOS certs, and `appVersionSource: remote` version codes all live on Expo — #2131 calls deleting the org a way to brick Play updates | #2131 |

## What Depot cannot take, credit or not

1. **Credentials, version codes, and submit.** The Expo org holds the Play
   keystore, the iOS distribution cert and provisioning profile, and the
   `appVersionSource: remote` counter every `autoIncrement: true` profile
   depends on. #2131 is explicit that losing it can brick Play updates. All of
   it is **kept on Free**, and EAS Submit is included on every plan — so there
   is nothing to migrate and no reason to migrate it.
2. **OTA.** Free includes 1,000 MAU against today's 37. Self-hosting the Expo
   Updates protocol (#2132) would spend engineering to save $0.
3. **A cache story for iOS.** Depot Cache supports Gradle but not Xcode or
   Swift, so the iOS lane gets no remote-cache win — unlike Android. If pod
   install dominates, that is an `actions/cache` on `Podfile.lock`, not a Depot
   feature.

## Options

| # | Option | Expected cash/mo | Tradeoff |
| --- | --- | --- | --- |
| 1 | Android to Depot CI, iOS stays EAS cloud, keep Starter | $19 | Leaves $22-44/mo of iOS builds on the meter; safest |
| **2** | **Expo Free + all compute on Depot** (Android on Depot CI, iOS on `depot-macos-26`) | **$0** — Depot Startup $200/mo covered by the $5k credit for ~25 months | Needs Startup tier, a `.github/workflows` exception, and an unproven iOS credential path on a foreign runner. Free's fallback is weak: 45-min timeout, 15+15 builds |
| 3 | Expo Free + iOS built on the founder's Mac (#2131 as written) | $0 | iOS releases become laptop-bound — the exact problem `native-ios.yml` was created to solve |
| 4 | Do nothing | $66 | $792/yr at current cadence |

**Chosen: Option 2** (founder, 2026-09-03). The credit removes the only reason
it ranked below Option 1 — the +$180/mo tier delta — and the toolchains line
up: EAS builds this app with **Xcode 26.6**, and `depot-macos-26` defaults to
**Xcode 26.6**. Depot macOS is 8 vCPU / 24 GB, between EAS iOS `medium` (5/20)
and `large` (10/40). `est` usage is ~940 minutes/month against Startup's
**20,000 included**, so the metered side is noise and the subscription is the
real cost.

Two guardrails on that choice, both sequenced into the plan:

- **Prove `eas build --local` is free while still on Starter.** Being wrong
  costs $2 on Starter; on Free it exhausts a 15-build quota and blocks the
  release lane.
- **Do not downgrade until both lanes ship a signed, submittable artifact.**
  The riskiest single assumption is that EAS-managed iOS credentials can be
  downloaded and applied on a Depot macOS runner. If they cannot, iOS stays on
  EAS cloud and the plan stays on Starter.

Reversibility: the Depot lanes are workflow files; the Expo downgrade is a plan
toggle that leaves credentials and version codes intact; `native-ios.yml` stays
wired as the EAS-cloud fallback. Re-upgrading Expo is a click, and the MAU
tripwire exists so we do it before OTA stops rather than after.

## Inputs and receipts

| # | Input | Value / Verdict |
| --- | --- | --- |
| A | **What the $5,000 Depot credit covers** | **Confirmed (founder, 2026-09-03):** Deducts directly from the grant/credit balance ($4,591.37 remaining), does **not** charge the credit card. Option 2 economics confirmed. |
| B | Current Depot tier | Upgraded to **Startup** ($200/mo, covered by grant). Unlocks `depot-macos-26` with 20,000 Depot CI + 20,000 GH Actions minutes. |
| C | EAS build attribution by profile | Evaluated per release cadence. |

### Verification Receipts (2026-09-03)

| Metric | Android (Depot CI) | iOS (Depot macOS) |
| --- | --- | --- |
| **Workflow** | `.depot/workflows/native-android.yml` | `.github/workflows/native-ios-macos.yml` |
| **Run ID** | `ghd85b6rnn` ([Depot](https://depot.dev/orgs/rf185j2sr5/workflows/ghd85b6rnn)) | `33743985448` ([GitHub](https://github.com/mygogocash/gogocash-monorepo/actions/runs/33743985448)) |
| **Runner** | `depot-ubuntu-24.04` (8 vCPU) | `depot-macos-26` (8 vCPU Apple Silicon) |
| **Profile** | `preview` | `beta` |
| **Build Status** | **PASS** (100% successful compile) | **PASS** (100% successful archive) |
| **Version Code Increment** | Remote EAS auto-increment: `97 -> 98` | Remote EAS auto-increment: `32 -> 33` |
| **Artifact Generated** | `android-preview` (76.6 MB ZIP / 147 MB APK) | `ios-ipa-beta` (45 MB IPA) |
| **Signing Authority Verified** | Scheme v2 signature verified (`apksigner`) | Official Apple Distribution: `GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP (N66J8AA6TA)` (`codesign -dvvv`) |
| **Provisioning Verified** | Injected from EAS remote keystore | `Payload/GoGoCash.app/embedded.mobileprovision` present |

## Plan

`docs/superpowers/plans/2026-09-03-eas-build-cost-reduction.md`

## Related

- #1131 (closed) — Gate 1 measured, Gate 3 never run
- #2131 (open) — Firebase App Distribution, drop paid EAS
- #2132 (open) — OTA without paid EAS, parked
- `knowledge/practice/cost-budget.md`, `docs/depot.md`, `knowledge/delivery/ci-workflows.md`
