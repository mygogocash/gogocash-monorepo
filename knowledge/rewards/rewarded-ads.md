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

## Settlement

The callback consumes the permit, then writes the points. They are two writes,
not one transaction, so a crash or a failed points write between them left a
consumed permit that paid nothing, and Google's retry was answered
`permit_consumed` (finding C1 on #9007). Since then:

- The consume stores the amount on the permit (`reward_points`). A retried
  callback and the sweep below pay that amount under the permit's own ledger
  key, so a write that already landed adds no row, and a rate change in
  between cannot bind the key to a second amount. A daily permit consumed
  before amounts were stored pays today's `REWARDED_ADS_POINTS`.
- The permit gets `points_settled_at` in the transaction that writes its
  points (a quest double's waits for its reversal check, below). The mark
  never moves `updated_at`, which stays the member's last grant time. A
  permit marked without its points, or with points a person must check,
  also gets `points_settled_reason` in the same write (below); a permit paid
  in full has none. A later mark changes neither.
- `RewardedAdsSettlementCron` runs every 10 minutes, at second 25, only where
  crons run: `CRON_ENABLED` not `false` (the API container pins it off, so
  `gogocash-worker` runs it), and with `SCHEDULER_LOCK_ENABLED=1` only on the
  instance that holds the scheduler lock when the run starts
  (`isLegacyCronEnabled`). It reads the switches below on the worker, so
  turning rewarded ads off on `gogocash-api` alone leaves the worker paying
  consumed permits: turn them off on both (`knowledge/delivery/kill-switches.md`).
  It writes the points of each consumed, unmarked permit that has a
  ledger key and is more than 10 minutes old, oldest first, at most 10 pages
  of 100 per run, then marks it. Permits consumed at the same moment are read
  in `permit_id` order, so a page boundary never skips one. On Postgres the
  next page starts after the last permit's own stored time, which keeps
  microseconds, so a page boundary never repeats one either.
- The runs walk the unpaid permits: a run that uses its whole budget leaves
  the next run to resume after the last permit it read, and a run that
  reaches the end sends the walk back to the oldest. After five resumed runs
  in a row, one run retries from the oldest and keeps the walk's place for the
  run after it. So the oldest 1,000 permits that stay unpaid (a write that
  keeps failing, doubles while the double is off) are retried at least every
  sixth run (an hour), the rest each time the walk passes them, and however
  many there are, the walk still reaches newer ones. The place is kept in
  memory: a restart starts from the oldest again.
- It reads nothing unless `REWARDED_ADS_ENABLED=1` with a valid
  `REWARDED_ADS_POINTS` and `REWARDED_ADS_DAILY_CAP`. A double waits while
  `REWARDED_ADS_DOUBLE_ENABLED` is off.
- Its write pays late, and a member merge can close the member in between
  (#9046). So a key already paid replays first (no second row, wherever a
  merge moved it), and a new row takes the member lock in its own
  transaction (`withdraw_lock_seq` with `NOT_MERGED`, as the admin points
  grant does). Any stored merge pointer is refused on the locked row (in
  MongoDB `NOT_MERGED` also matches a pointer stored as `[null]`). A merged
  member, one that no longer exists, and one whose account is closed
  (anonymized, or a deletion scheduled) get nothing.
- The callback writes through the same locked write, with the sweep's
  refusals. A merged, missing or closed member gets nothing (closed by the
  founder's decision of 12 Dec 2026, as the sweep already did): the callback
  answers `minted: false` with `member_merged`, `member_missing` or
  `member_closed`, marks the permit so the sweep leaves it, and logs
  `rewarded_ads_ssv_unpaid reason=<reason>` without ids. A key paid before
  the member was closed still replays as paid.
- A refusal is final (founder, 12 Dec 2026, #9095). A later delivery of a
  refused ad pays nothing, even after the member cancels the deletion: the
  callback reads the permit's stored reason first and answers it again,
  logging `rewarded_ads_ssv_refusal_stands reason=<reason>` without ids.
  Points already written under the permit's key still replay as paid. A
  member reopened that way gets those points only through an admin grant.
- A closure can be undone, so the callback answers a closed refusal as final
  only once it is stored (#9095 review). Since the #9095 follow-up (the
  founder chose on 12 Dec 2026 to close the residuals), the locked write
  stores it in its own transaction, under the member lock: the refusal
  commits with the lock, or nothing does. When it cannot be stored (a store
  error, or a Postgres database before migration 0067), nothing of the write
  commits: the callback answers 503 `REWARDED_ADS_REFUSAL_UNRECORDED`, logs
  `rewarded_ads_ssv_refusal_unrecorded reason=member_closed` with the error
  class and code only, and Google retries. No refusal was made then: a later
  delivery decides again, as a first delivery arriving then would, so a member
  who cancelled the deletion by then is paid. A merge or a missing member
  cannot be undone and a retry refuses it again, so that mark stays best
  effort, after the write.
- The locked write also reads the permit's stored refusal under the member
  lock, after the paid-key replay and the merge check and before the closed
  check (#9095 follow-up). A refusal stored there stands against every later
  write of the permit, a retried callback's or the sweep's, even for a
  member open again by then. Nothing is written: the callback answers the
  refusal again (`rewarded_ads_ssv_refusal_stands`), and the sweep counts it
  `final` and logs `rewarded_ads_settlement_refusal_stands reason=<reason>`
  (the callback logged the refusal already). So two deliveries of one ad, or
  a delivery and the sweep, take the lock one at a time: the first decides,
  and the other replays the points or keeps the refusal. The reads of the
  stored refusal before the lock only spare a retry the lock.
- A paid write commits the permit's settle mark with its points, in the same
  transaction (#9095 follow-up), so the ad reads as granted as soon as its
  points exist. A quest double's mark still waits for its reversal check,
  after the write: marked with the points, a check that never ran (a crash,
  a stopped sweep attempt) would never run again. A Postgres database that
  migration 0067 has not reached holds no mark, and the points are paid as
  before. The sweep writes no second mark after a write that stored its
  own, the paid mark or a closed member's refusal, so a store error just
  after it cannot count a settled permit failed (#9164 review). Only the
  attempt that committed counts: when MongoDB runs a write's whole attempt
  again (a commit that fails as transient) and the key was paid in between,
  the attempt that commits only replays it, the first attempt's mark rolled
  back with it, and the sweep writes the mark itself.
- Only an ad whose points were written reads as granted (founder's
  server-only rule, 12 Dec 2026, #9095). The status's `lastGrantAt` is the
  last consumed permit with a settle mark and no reason (or
  `double_reversal_unverified`, which paid): a refused permit, or one whose
  write has not landed yet, is no grant. A double's offer leaves the status
  list only once the double's ledger row exists, and the Daily Rewards
  `boost.claimed` turns true only then; a consumed, unpaid double is neither
  offered (the permit fence still refuses a second one) nor claimed. So a
  refused ad never reads as a win: the app's existing "points are being
  checked" message covers it, with no new wording and no app release. On a
  Postgres database that migration 0067 has not reached, no settle mark
  exists and every consumed permit counts, as before.
- A permit that can never be paid is marked and logged once as
  `rewarded_ads_settlement_final reason=<reason>`: a person has to look at it.
  `key_conflict`: its key is already bound to another amount
  (`POINT_IDEMPOTENCY_KEY_CONFLICT`), which a merge that moved the paid row to
  the kept account also gives. `double_incomplete`: a double with no amount,
  key or source. `member_merged`, `member_missing` and `member_closed`: as
  above; the points were never given, as with a scheduled reward of a merged
  account, so an admin can grant them to the kept account. Before any manual
  grant, check the points ledger for a row under the permit's
  `point_idempotency_key` (on the member, or on the account it was merged
  into): if one exists, the points were paid and a grant pays them twice.
  `double_reversal_unverified`: a quest double paid here whose member was
  merged before the check that reverses a double of a reversed quest reward
  could be trusted (the merge moves the reward's row to the kept account).
  Its points stand, for a person to check on the kept account; the callback
  logs `rewarded_ads_double_reversal_unverified` in the same case. Each of
  these is stored as the permit's `points_settled_reason`, as are the
  callback's unpaid answers and its unverified doubles, so a person finds
  them in the store (below), not in a log.
- A failed write logs `rewarded_ads_settlement_failed` with the error class
  and code only, and the run counts the permit failed. That says only
  that the run could not see the write through, not that nothing was
  paid: a permit left unmarked is retried when a later scan reaches
  it, under the resume rules above, and one a late write marked is
  not. Before acting on a failed count, read the permit's mark and
  the ledger row under its key (#9164 review). A write with no answer
  within 30 seconds (`SETTLE_PERMIT_MAX_MS`) counts as failed too
  (`name=SettlePermitTimedOutError`), so one stalled permit never holds back
  the permits after it. That write is not cancelled; if it lands, it lands
  under its key with its paid mark, and the next scan finds nothing to do.
  The attempt starts no check or mark after it (#9046 review):
  a quest double, whose mark waits for its reversal check, stays
  unmarked, and a later run replays its paid key, runs the check
  and marks it. Nor does it start the write when its first read,
  of a refusal stored before the lock, answers after the 30
  seconds: no closed member's refusal is then stored for a permit
  the run has counted failed, and a member who cancels the deletion is
  paid by the next run (#9164 review). A write already under way that
  stores a closed member's refusal after the 30 seconds stays final, and no
  later run reads the permit again: the run still counts it failed, but
  logs `rewarded_ads_settlement_final reason=member_closed late=true`, so a
  person finds it as any final permit (#9164 review). A write that throws
  after it committed, its COMMIT reply lost, counts as failed too. When it
  had stored a closed member's refusal, the sweep reads the permit's stored
  reason back and logs the same final line, with `late=true` once the 30
  seconds had passed, only if the store holds the refusal. That read writes
  nothing, so it is the one step taken after the 30 seconds. If that read
  fails too, it logs `rewarded_ads_settlement_state_unread` and the refusal
  goes unlogged; the count by reason below still finds it (#9164 review).
- A run that the database never answers is given up after 5 minutes
  (`SETTLEMENT_RUN_BOUND_MS`): it logs
  `rewarded_ads_settlement_run_timed_out bound_ms=300000`, and the next tick
  starts a new run. The run is also told to stop: it reads no further page
  and starts no further permit, logs `rewarded_ads_settlement_stopped` with
  its counts, and keeps the walk's place after the last permit it tried, so
  the next run goes on past a slow stretch instead of starting it again. A
  stopped run counts among the five resumed runs before a retry from the
  oldest, and a stopped retry run keeps the place where it was. If the next
  run has already started, the stopped run leaves the place to it. A write
  already under way is not cancelled; if it lands, it lands under its key
  with its paid mark, but nothing after it starts: it counts as failed
  (`name=SettleAttemptStoppedError`), and a later run finishes a quest
  double, whose mark waits for its reversal check. Each page read is also
  bounded on the database at 20 seconds (`UNSETTLED_READ_MAX_MS`: MongoDB
  `maxTimeMS`, PostgreSQL `statement_timeout`), so a read with no answer
  fails the run instead of holding it. A run whose page read fails keeps the
  walk's place after the last permit it tried, as a stopped run does, so the
  next run does not try the pages before it again (#9046 review).

No settlement log carries a member, permit or transaction id. A run that found
work logs `rewarded_ads_settlement scanned= settled= final= failed= deferred=`.

Count consumed, unmarked permits with a ledger key, the whole backlog
(read-only, Postgres). The next run takes only those more than 10 minutes
old, none while ads are off or misconfigured, no double while the double is
off, and at most 1,000:

```sql
SELECT count(*) AS unsettled
FROM rewarded_ad_permits
WHERE status = 'consumed'
  AND points_settled_at IS NULL
  AND point_idempotency_key <> '';
```

Count the marked permits a person has to look at, by reason (read-only,
Postgres). Each row's `user_id` and `point_idempotency_key` lead to the
member and to the ledger row under that key, if any (`key_conflict`: a row
at another amount or on another account):

```sql
SELECT points_settled_reason AS reason, count(*) AS permits
FROM rewarded_ad_permits
WHERE status = 'consumed'
  AND points_settled_reason IS NOT NULL
GROUP BY points_settled_reason
ORDER BY points_settled_reason;
```

The first run after the deploy also replays every permit consumed before the
mark existed. Where the points landed it adds no row; where they did not, it
pays them. An old daily permit has no stored amount and pays today's rate. If
`REWARDED_ADS_POINTS` changed since it was consumed and its points landed,
its key already holds the amount paid then, so it ends `final` and nothing new
is written. A larger backlog than 1,000 is worked through over the next runs.

Migration 0067 adds `points_settled_at`, `points_settled_reason` and the
sweep's partial index. Only the mark and the sweep's read use them, so the
code may reach a database before the migration: callbacks still pay (each
logs `rewarded_ads_settle_mark_failed`) and every sweep run fails with
`rewarded_ads_settlement_run_failed` until 0067 is applied. The first run
after it replays the permits consumed in between, as above. Since #9095 a
closed member's callback also answers 503 there (no refusal can be stored),
and the status counts every consumed permit as granted, a refused one too. So
apply 0067 to a database before #9095's code serves it. On MongoDB the
permit schema declares the same read's index
(`idx_rewarded_ad_permit_unsettled`: status, settle time, then the read's
order), which Mongoose builds at boot.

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
