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

## Kill switch

`REWARDED_ADS_ENABLED` is fail-closed exact `"1"`, same idiom as
`COMPARE_ENABLED`. Leave unset until Play "Contains ads: Yes" (#2308). Customer
`EXPO_PUBLIC_ENABLE_REWARDED_ADS` is a separate fail-open pin (#2311).
