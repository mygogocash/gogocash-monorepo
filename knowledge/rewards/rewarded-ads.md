---
type: Policy
title: Rewarded ads SSV mint
description: AdMob server-side verification is the only authority for ad_reward points; they are not withdrawable GGC.
tags: [audience:internal, rewards, money-path]
timestamp: 2026-09-04T00:00:00Z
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
retry-storm (five retries at one-second intervals). A signed callback with no
`custom_data` or `user_id` is also 200 with no mint (`reason: "no_permit"`):
that is the shape of the AdMob console's Verify URL check, which must pass
before SSV setup can finish. Every refused callback logs
`rewarded_ads_ssv_refused code=<code>`; a permit-less one logs
`rewarded_ads_ssv_no_permit`.

`ADMOB_REWARDED_AD_UNIT_IDS` (#3550) limits the mint to our ad units, because a
valid signature proves only that Google sent the callback: another publisher
can point its own ad unit's SSV URL at ours and pass one of our permits.
Google's `ad_unit` parameter is the bare unit number (`9016380623`), not the
console's `ca-app-pub-…/9016380623`, so both sides compare on that unit number
and either form may be listed. Unset = not enforced. Any other entry, even one
that ends in a real unit number, still turns the check on and matches nothing.
A foreign unit is refused
with code `foreign_ad_unit`. Until 11 Dec 2026 the comparison was exact, so the
documented `ca-app-pub-…/…` form refused every real callback.

## Permit

`POST /ads/rewarded/permit` body `{ placementId: "daily_bonus" }` — session JWT,
auth before rate limit, terms-classified `essential`. One outstanding issued
permit per user. Daily cap default 5, Asia/Bangkok. `GET /ads/rewarded/status`
reports remaining slots.

## Ledger

Point row `{ type: "add", action: "ad_reward", idempotency_key: "ssv:…" }`.
`checkWithdraw` sums approved conversions and wallet adjustments — it does not
read Point rows — so ad bonus points cannot become withdrawable GGC.

## Never a quest score (AdMob policy)

Ad bonus points never count toward GoGoQuest points or rank. The quest board pays cash
prizes, and AdMob's rewarded-ad policy says "Direct monetary items may not be
offered as rewards under any circumstance"; points are allowed only when they
are used inside the app, are non-transferable and are "not directly convertible
into direct monetary items"
(https://support.google.com/admob/answer/7313578). No scoring path reads
`ad_reward` rows, by design. Keep it that way: putting ad points on a cash
board risks the whole AdMob account, not one feature.

The founder chose this on 11 Nov 2026 (option A), after the Quest page had
promised "+10 points each time" for ads. The app called them bonus coins until
11 Dec 2026, when the founder asked for "points" instead of "coins": the app
now says bonus points (Thai คะแนนโบนัส, Vietnamese điểm thưởng), and "bonus"
plus "doesn't count toward your rank" keep them apart from quest points.
`GET /ads/rewarded/status` also returns `pointsPerAd` (`REWARDED_ADS_POINTS`)
and `earnedPoints` (the member's net `ad_reward` points, null when the ledger
read fails). The Quest Watch ads card shows that total, and How to earn lists
ads in their own Bonus points section with the server's amount and daily cap,
only when an ad can run.

## Client fork (#2310)

Android / iOS / web are separate files, same as RevenueCat. Web
`supportsRewardedAd: false` and never imports an ad SDK. Its `storeAppOnly:
true` turns the Quest tab's Watch ads slot into a card that links to both app
stores, with the server's amount and daily cap (web option A, founder, 11 Dec
2026). That card needs no build flag (the web build pins
`EXPO_PUBLIC_ENABLE_REWARDED_ADS` to 0), hides for a guest, a 404 or a failed
read, and plays or pays nothing. Each store pill is a real anchor (`href`,
new tab), because react-native-web ignores Enter on a view with role link and
waits for a native click. Android and iOS load
`react-native-google-mobile-ads` dynamically. iOS asks ATT once at first launch
while rewarded ads are on (R120, #5116,
`apps/app/src/ads/trackingPromptOnLaunch.ts`), and on Watch only while the
status is still undetermined (`askTrackingAtWatch`); denied ATT still loads
non-personalised ads. `load({ permitId })` puts the permit on SSV `customData`.
Requests are non-personalised. `{ outcome: "rewarded" }` is a refresh hint;
`playRewardedAd` only reports minted when `GET /ads/rewarded/status` shows a new
grant. AdMob's callback usually reaches the server a moment after the ad
closes, so the Daily Bonus play reads the status again after 1.5, 2 and 3 s
(`REWARDED_AD_CONFIRM_RETRY_DELAYS_MS`; the double-reward play opts out) while
the card says "Checking your points…". It also reads the bonus total before
the ad shows, and uses it only when that read answered before `show`: a later
answer may already hold the ad's points (the status reads share no snapshot).
A new `lastGrantAt` then counts only once that total grew (the permit is used
up a moment before the points are written, and an earlier ad's grant from just
before this one also looks new), and the toast's
"+N bonus points added" is what it grew by, never `pointsPerAd`, which is
today's rate rather than what the grant paid. Without both totals the toast
says "Bonus points added". Still unconfirmed after the card's own refresh, the
toast says the points are being checked, and two quiet re-reads at 15 and 45 s
say they were added if the grant lands. They say so only while no newer ad
(daily or double, on either card) has started, and only if the bonus total,
which counts daily ads and never doubles, has grown past the one from before
the ad, since `lastGrantAt` moves for a double too. A failed read after a
watched ad counts as no answer yet, never as a failed ad, except a 404: ads
are off and the card goes away. A status read that answers after a newer one
never replaces the card's numbers. A member switch frees the card for good: a
play started before it says nothing more and never ends a newer play's busy
state, even when the same member comes back and starts another ad.

## Daily Bonus card (#2310)

Surface B. Home composer module `quest_promo` mounts `DailyBonusSection`.
`RewardedAdsSurface` unmounts the card when the JS flag is off or the
platform `supportsRewardedAd` is false (web). Android and iOS Watch ask
for a permit, show the ad, then refresh status — the client
`rewarded` outcome is a toast hint, not a mint. Ad bonus points stay
non-withdrawable `ad_reward` points. Its toasts are a title plus a detail line
(`ToastOptions.detail`, `icon`): success only for a grant the status shows,
neutral for pending, early close, no fill and the daily cap, error for a
failure. Hide the composer slot per market
to drop the card without a flag change.

`withFacebookStorePrivacy` still strips Privacy Sandbox `ACCESS_ADSERVICES_*`
permissions and the Facebook process-start initializer. It must not strip
`com.google.android.gms.permission.AD_ID` (#2309). `withRewardedAdsAndroid`
declares that permission and sets `DELAY_APP_MEASUREMENT_INIT=true` so
AdMob does not measure at process start. `withRewardedAdsIos` writes
`GADApplicationIdentifier`, delayed measurement, ATT usage, and
`SKAdNetworkItems`. The vendor Expo plugin is not registered.

## iOS binary (reversed 2026-09-04, #2363)

Founder asked to wire AdMob into the iOS app. Console app already existed
(`ca-app-pub-5764948750549562~5246807373`). The IPA now autolinks
`react-native-google-mobile-ads`, ships ATT via `expo-tracking-transparency`,
declares `NSPrivacyTracking: true`, and App Privacy tracking is **Yes**.

ATT fires once at first launch while rewarded ads are on, and on Watch only
while the status is still undetermined. The store JS flag
`EXPO_PUBLIC_ENABLE_REWARDED_ADS` is `"1"` on the `closedtest`, `beta` and
`production` EAS profiles (and the profiles that extend them), and `"0"` on
`development`, `preview` and `gototrack`; the native SDK is in the 1.0.8+ binary
either way. Do not OTA this JS onto 1.0.7 iOS binaries.

Privacy Notice 3.2 names Google AdMob. Legal Management published those
bytes on production and preview on 2026-09-07
(`PRIVACY_3_2_CONTENT_SHA256`). The store JS flag was `"0"` then; the store
profiles set it to `"1"` now (see above).

## Store identifiers

Public. They compile into the APK / IPA. Sample Google IDs stay on internal
non-store profiles only.

| Variable | Value |
| --- | --- |
| `EXPO_PUBLIC_ADMOB_ANDROID_APP_ID` | `ca-app-pub-5764948750549562~7310824395` |
| `EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID` | `ca-app-pub-5764948750549562/6198877100` |
| `EXPO_PUBLIC_ADMOB_IOS_APP_ID` | `ca-app-pub-5764948750549562~5246807373` |
| `EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID` | `ca-app-pub-5764948750549562/9016380623` |

Pinned in `apps/app/eas.json` on `closedtest`, `beta`, and `production`
(inherited by `production-closed`, `production-gogopass`,
`production-push-internal`; `staging-gogopass` inherits `closedtest`). Also
set as plaintext EAS env on `production` and `preview`. eas.json wins when
both are present.

`app-ads.txt` is `google.com, pub-5764948750549562, DIRECT, f08c47fec0942fa0`
at `https://gogocash.co/app-ads.txt`. Android app verification already reads
Verified. iOS may sit on "Requires review" for up to 7 days after the store
link. Do not add a second publisher line.

Minting needs the SSV callback URL `https://api.gogocash.co/ads/rewarded/ssv`
on both rewarded ad units in the AdMob console: Apps, the app, Ad units, the
unit, Advanced settings, Edit beside "Server-side verification", "Set up and
verify callback URL", Verify URL (leave User ID and Custom data empty), "Use
verified URL", Save (support.google.com/admob/answer/9603226). Without it
Google never calls the API: the ad plays to the end, the permit holds one of
the day's slots until it expires after 15 minutes, and nothing mints.

## Kill switch

`REWARDED_ADS_ENABLED` is fail-closed exact `"1"`, same idiom as
`COMPARE_ENABLED`. Leave unset until Play "Contains ads: Yes" (#2308). Customer
`EXPO_PUBLIC_ENABLE_REWARDED_ADS` is a separate fail-open pin (#2311).

## Related

[system-consent](../compliance/system-consent.md) — ATT at first launch while
rewarded ads are on, and on Watch while still undetermined (never part of PDPA);
optional Watch one-liner copy lives in `systemConsentCopy` (T7).
