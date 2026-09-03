---
type: Policy
title: Rewarded ads SSV mint
description: AdMob server-side verification is the only authority for ad_reward points; they are not withdrawable GGC.
tags: [audience:internal, rewards, money-path]
timestamp: 2026-09-02T00:00:00Z
---

# Rewarded ads SSV mint

Parent epic #2306. API contract #2312. Client `{ outcome: "rewarded" }` is a
refresh hint only.

## Authority

Google SSV (`GET|POST /ads/rewarded/ssv`) is the mint. Verify ECDSA P-256
SHA256 DER over the raw query string before `&signature=`, using keys from
https://www.gstatic.com/admob/reward/verifier-keys.json (cache ≤ 24h).
`custom_data` is the permit id; `user_id` must match the permit; ledger
`idempotency_key` is `ssv:{transaction_id}`.

A session JWT mints nothing. Invalid signatures are 400. Quota / already
consumed / kill-switch-off return **200 with no mint** so Google does not
retry-storm (five retries at one-second intervals).

## Permit

`POST /ads/rewarded/permit` body `{ placementId: "daily_bonus" }` — session JWT,
auth before rate limit, terms-classified `essential`. One outstanding issued
permit per user. Daily cap default 5, Asia/Bangkok. `GET /ads/rewarded/status`
reports remaining slots.

## Ledger

Point row `{ type: "add", action: "ad_reward", idempotency_key: "ssv:…" }`.
`checkWithdraw` sums approved conversions and wallet adjustments — it does not
read Point rows — so ad coins cannot become withdrawable GGC.

## Client fork (#2310)

Android / iOS / web are separate files, same as RevenueCat. iOS and web
`supportsRewardedAd: false` and never import an ad SDK. Android loads
`react-native-google-mobile-ads` dynamically; iOS autolinking excludes it.
`load({ permitId })` puts the permit on SSV `customData`. Requests are
non-personalised. `{ outcome: "rewarded" }` is a refresh hint;
`playRewardedAd` only reports minted when `GET /ads/rewarded/status` shows a
new grant.

## Daily Bonus card (#2310)

Surface B. Home composer module `quest_promo` mounts `DailyBonusSection`.
`RewardedAdsSurface` unmounts the card when the JS flag is off or the
platform `supportsRewardedAd` is false (iOS and web). Android Watch asks
for a permit, shows the ad, then refreshes status — the client
`rewarded` outcome is a toast hint, not a mint. Ad coins stay
non-withdrawable `ad_reward` points. Hide the composer slot per market
to drop the card without a flag change.

`withFacebookStorePrivacy` still strips Privacy Sandbox `ACCESS_ADSERVICES_*`
permissions and the Facebook process-start initializer. It must not strip
`com.google.android.gms.permission.AD_ID` (#2309). `withRewardedAdsAndroid`
declares that permission and sets `DELAY_APP_MEASUREMENT_INIT=true` so
AdMob does not measure at process start. The vendor Expo plugin is not
registered — Path B keeps iOS out of ATT.

## iOS stays out (decision, 2026-09-03)

Android only. There is no `EXPO_PUBLIC_ADMOB_ADMOB_IOS_*` variable to fill and
no iOS AdMob app, by choice — not backlog.

Recorded so it is not re-litigated per-sprint. Shipping the ads SDK on iOS
costs, in order of severity:

- An **ATT prompt** on first launch, paid by every iOS user to monetise the
  fraction who opt in.
- `NSPrivacyTracking` flips true plus tracking-domain declarations;
  `ios-app-privacy-declarations.test.ts` guards that surface today.
- `SKAdNetworkItems` and Apple conversion attribution — the whole surface
  #2307 chose Path B to avoid.
- App Store review risk on tracking-declaration mismatches, already a sore
  point (#1897).
- A second undisclosed processing purpose while AdMob is an open waiver in the
  processor registry (#2231, #2319).

Against that, as of this decision Android rewarded ads earn nothing:
`EXPO_PUBLIC_ENABLE_REWARDED_ADS` is pinned `0` in every store profile and
`REWARDED_ADS_ENABLED` is unset. Paying an ATT prompt for unproven revenue is
backwards.

**Revisit only when** Android rewarded ads are live, have run long enough to
give a real ARPDAU, and that number times plausible iOS opt-in beats the
conversion cost of the prompt. Until that arithmetic exists the answer is no,
and "competitors do it" is not the arithmetic.

Reversing means: create the iOS AdMob app, add `_IOS_` variables, replace the
`createUnsupportedRewardedAdClient("iOS")` stub, register the vendor Expo
plugin, flip the privacy manifest, add `SKAdNetworkItems`, build the ATT
permission flow, and disclose it. Tracked in #2363.

## Store Android identifiers

Public. They compile into the APK. Sample Google IDs stay on internal
non-store profiles only.

| Variable | Value |
| --- | --- |
| `EXPO_PUBLIC_ADMOB_ANDROID_APP_ID` | `ca-app-pub-5764948750549562~7310824395` |
| `EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID` | `ca-app-pub-5764948750549562/6198877100` |

Pinned in `apps/app/eas.json` on `closedtest`, `beta`, and `production`
(inherited by `production-closed`, `production-gogopass`,
`production-push-internal`; `staging-gogopass` inherits `closedtest`). Also
set as plaintext EAS env on `production` and `preview`. eas.json wins when
both are present.

`app-ads.txt` is `google.com, pub-5764948750549562, DIRECT, f08c47fec0942fa0`
at `https://gogocash.co/app-ads.txt`. AdMob stays limited until production
serves that file.

SSV callback `https://api.gogocash.co/ads/rewarded/ssv` stays unset until
production is past the ads API. Mint stays fail-closed until then.

## Kill switch

`REWARDED_ADS_ENABLED` is fail-closed exact `"1"`, same idiom as
`COMPARE_ENABLED`. Leave unset until Play "Contains ads: Yes" (#2308). Customer
`EXPO_PUBLIC_ENABLE_REWARDED_ADS` is a separate fail-open pin (#2311).
