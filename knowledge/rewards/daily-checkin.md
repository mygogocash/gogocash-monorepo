---
type: Policy
title: Daily Rewards check-in
description: A 7-day Bangkok-day check-in pays at most 50 non-withdrawable points a day that never count toward prize rank. Day 7 can issue one member-bound THB fee-waiver coupon, which has its own brake.
tags: [audience:internal, rewards, money-path]
timestamp: 2026-09-27T00:00:00Z
---

# Daily Rewards check-in

This is the v2 Home Daily Rewards card (`HomeV2DailyRewardsCard`, in the
`quest_promo` slot). The owner approved decisions D1 to D8 on 2026-09-27. Full
plan:
[2026-09-27-v2-engagement](../../docs/superpowers/plans/2026-09-27-v2-engagement.md).
Server code is in `apps/api/src/daily-checkin/`. The coupon issuer is in
`apps/api/src/withdraw/daily-checkin-coupon-issuer.ts`.

## Authority

The server decides every part of a claim:

- the member, from `req.user.sub`
- the day, from `bangkokDayKey(now)`
- the cycle day, from the state machine in `@gogocash/contracts`
- the points, from `DAILY_CHECKIN_SCHEDULE`

The request body is always `{}`. The device clock and any dates or amounts the
client sends are ignored.

**The schedule** lives in the server env `DAILY_CHECKIN_SCHEDULE` on
`gogocash-api`.

- It is exactly 7 comma-separated integers, each from 1 to 50.
- The owner-approved value is `5,10,15,20,25,35,50`, which pays 160 points per
  cycle (D1). Any other value needs owner approval.
- There is no compiled fallback. If it is unset or invalid, every Daily Rewards
  route answers 503 `DAILY_CHECKIN_MISCONFIGURED` and nothing is granted.
- A change takes effect without a build. Each row stores `schedule_version`,
  which is the values joined by `-`.
- Claimed days on the track show the points actually granted, so a mid-cycle
  change does not rewrite history.
- Moving the schedule into an audited admin document is deferred.

## The Bangkok day

- The day is Asia/Bangkok: UTC+7, no daylight saving. The key is
  `YYYY-MM-DD`.
- The day rolls at `17:00Z` (00:00 Bangkok, 01:00 in PH/SG/MY).
  `next_reset_at` is the next `17:00Z`.
- A member gets one claim per Bangkok day in every market. The rollover is
  tested at `16:59:59Z` and `17:00:00Z`, and across month and year boundaries.

## Streak rule (D2, D3)

- The daily action is opening the app and tapping Claim. Affiliate clicks,
  Shop Now, GoGoTrack mints and GoGoLink are never rewarded.
- A claim on the day after the last claim moves to the next cycle day.
- **Missing a Bangkok day resets the cycle to Day 1.**
- **After Day 7, the next claim starts a new cycle at Day 1.**
- `streak_length` keeps counting across cycles. Only a missed day resets it,
  which is what `streak_continued` and `streak_broken` report.
- **Points and coupons already earned are never taken back.** v1 has no
  retroactive claims and no streak-savers.
- A second claim on the same day returns 200 with `replayed: true` and the
  original grant. It is never a 409 and never a second credit.
- The `Idempotency-Key` header is required and its shape is checked, but it is
  not stored. Exactly-once comes from the unique `{user_id, day_key}` index on
  `daily_checkins` plus the ledger key.

## Points and the leaderboard (D5)

- Each claim writes one Point row in the claim transaction: `type: add`,
  action `daily_checkin`, `conversion_id: 0`, and key
  `daily_checkin:{userId}:{dayKey}`.
- The points cannot be withdrawn. `checkWithdraw` never reads Point rows.
- **They never count toward GoGoQuest prize rank.** None of the three
  leaderboard paths can see them:
  - the legacy path's conversion `$lookup` drops `conversion_id: 0`
  - the task_v2 path matches only its quest ledger-key prefix
  - the provisional path reads a per-quest projection that check-in never
    writes

  The rules sheet says so, and the label stays "GoGoQuest Points".
- Known display quirk (out of scope): `getMyPointSumEveryMonth` looks up
  `'conversion'` instead of `'conversions'`. As a result, check-in and boost
  points show in the Quest "points by month" bars even though they never rank.
- Revisit D5 after 30 days of claim data.

## Ad boost (D4)

- The boost is optional and never gates the check-in.
- After claiming today, a member can watch one rewarded ad per Bangkok day for
  `boost = min(base, 50 − base)` extra points.
- On the approved schedule the boosts are +5/+10/+15/+20/+25/+15/0, so day
  totals are 10/20/30/40/50/50/50. A day never pays more than 50 points.
- There is no separate boost flag. The boost needs `REWARDED_ADS_ENABLED=1`
  (otherwise the status `boost` is `null`) and `DAILY_CHECKIN_ENABLED=1`. The
  app offers it only where `supportsRewardedAd` is true, so never on web.
- `POST /ads/rewarded/permit` with `{placementId: "daily_checkin_boost"}`
  answers:
  - 403 `DAILY_CHECKIN_BOOST_UNAVAILABLE` unless today is claimed, the boost is
    above 0, and no boost was consumed today
  - 409 `REWARDED_ADS_PERMIT_BUSY` while another permit is outstanding (the
    legacy `daily_bonus` permit, or yesterday's boost). A permit expires after
    at most 15 minutes.
- The permit snapshots `day_key` and `boost_points` (1 to 25). The SSV callback
  is the only mint: action `daily_checkin_boost`, key `ssv:{txn}`.
- The unique partial index `uniq_rewarded_ad_boost_consumed_per_user_day`
  allows one consumed boost per member per day. See
  [rewarded-ads](./rewarded-ads.md).
- v2 retires the standalone 5-a-day Daily Bonus. The legacy shell keeps it, and
  boost permits never use up a legacy slot.

## Free-withdrawal coupon (D6, D7)

**Lifecycle**

1. **Issue on Day 7.** The coupon is issued inside the Day-7 claim transaction,
   and only when `DAILY_CHECKIN_COUPON_ENABLED=1` and the member is eligible.
   - It is one `waive` coupon: `quantity: 1`, `usage_per_user: 1`, currency
     THB, `applies_to: ['bank_transfer']`, `assigned_user_id` set to the
     member, and `source: 'daily_checkin'`.
   - `source_key` is `daily_checkin:{userId}:{cycleId}`, where `cycleId` is
     the day key of the cycle's Day 1. Its unique partial index makes the issue
     idempotent.
   - The code is `FREEWD` plus 10 Crockford base32 characters (50 random bits).
     It has no hyphen because the withdraw DTOs accept only letters and digits.
   - Each issue writes a system-actor admin activity row,
     `withdraw.fee_coupon.issued`, which does not contain the code.
2. **Valid for 30 Bangkok days.** `end_at` is 23:59:59.999 Bangkok time on the
   issue day plus `DAILY_CHECKIN_COUPON_TTL_DAYS` (default 30, valid 1 to 365).
3. **At most 1 unused.** A Day 7 claimed while the member already holds an
   active coupon grants points only (`already_holding`), and the card says so.
4. **Use: THB bank transfer only.**
   - The card's "Use" button hands the code to the withdraw screen through a
     one-shot in-memory handoff (`apps/app/src/withdraw/withdrawCouponHandoff.ts`)
     and opens plain `/withdraw`, which prefills the coupon field once on
     mount. The handoff is never persisted, is cleared on the first read, and
     expires after 60 seconds. The code never goes in a URL, not even
     `?coupon=`.
   - The USD manual and stablecoin lane never applies coupons.
   - The coupon is bound to its owner. Anyone else gets the same generic
     "Coupon code not found." from lookup, preview and create, so ownership
     cannot be probed.
   - Redemption runs inside the serialized, idempotent withdraw transaction.
5. **Restore on admin reject.**
   - Only a move to `rejected` from any other status restores. The existing
     claim-by-delete path deletes the redemption row, and only the transaction
     that deletes it may give back the unit (`quantity_used` minus 1).
   - A Daily Rewards coupon keeps its expiry, but gets at least 7 Bangkok days:
     `end_at` is raised to 23:59:59.999 Bangkok time on the restore day plus 7
     if it was earlier.
   - The activity row `withdraw.fee_coupon.restored` names a Daily Rewards
     coupon by `coupon_id` only, never by its code.
   - **Not restored when the member already holds another active Daily
     Rewards coupon.** A coupon reserved by a pending withdrawal does not
     count as held, so the member can earn a newer one while it is pending.
     If that withdrawal is then rejected, the redemption row is still deleted,
     but the old coupon stays spent: `quantity_used: 1` with no redemption
     row. The reject writes `withdraw.fee_coupon.restore_skipped` with
     `reason: 'already_holding'`, `coupon_id` and `held_coupon_id`. The member
     keeps the coupon they hold.
   - A restore never re-enables a disabled coupon.
   - Admin-authored coupons restore as before, with no expiry change.
6. **Expire or disable.**
   - After `end_at` the coupon reads `expired`. A disabled coupon also reads
     `expired`.
   - An admin PATCH on a system-issued coupon may change only `disabled`.
   - **Only a superadmin may disable a system-issued coupon** (owner decision
     2026-09-27). The API answers 403 to other roles because `waive` coupons
     count as elevated, and the admin table offers Disable and Disable
     selected on those rows only to superadmins.
   - A coupon only ever waives a fee. It never creates balance.

**Eligibility (D7)**

The coupon needs a verified phone (`verified_phone_e164`, unique index) and no
scheduled deletion. Points stay open to every signed-in member. The status
reports the first reason that applies, in this order:

1. `deletion_scheduled`
2. `lane_unsupported`: any market other than TH (the USD lane)
3. `phone_unverified`: the card links to profile phone verification
4. `already_holding`

While the brake is off, the status shows `eligible: false` with no reason, and
Day 7 shows `reward: 'points'`.

**GoGoPass.** A coupon and a GoGoPass waiver never both apply to the same
withdrawal. The member pays no fee either way, so v1 handles this with
rules-sheet copy only.

**Edge case: a pending withdrawal and a new Day 7.** A coupon reserved by a
pending withdrawal does not count as held, so that member can receive a new
coupon on their next Day 7. If the old withdrawal is then rejected, the old
coupon is not restored (`restore_skipped`, see step 5), so the member never
holds two active coupons.

## Cost ceiling (D8)

- **The only cash cost** is `FeeRate.fee_withdraw_thb` for each redemption. The
  live value has not been verified; test fixtures use 20 to 30 THB.
- **Alert threshold** (owner decision 2026-09-27): more than **50 coupons
  issued in one Bangkok day**. The owner chose no monthly THB alert. The
  redeemed-waiver query below stays as a manual reconciliation check.
- **The D8 alert is in code** (`DailyCheckinCouponBudgetAlert`,
  `apps/api/src/daily-checkin/daily-checkin-coupon-budget-alert.ts`):
  - After a claim that issued a coupon commits, the API counts that Bangkok
    day's `withdraw_fee_coupons` rows with `source: 'daily_checkin'` by
    `createdAt`. The count uses the index
    `withdraw_fee_coupon_source_created_at`.
  - When the count is more than `DAILY_CHECKIN_COUPON_DAILY_ALERT` (default
    50), it sends the ops alert `ops.rewards.daily_checkin_coupon_budget` to
    the `OPS_ALERT_EMAIL` mailbox and to superadmins. The subject is "Daily
    Rewards — N free-withdrawal coupons issued today, over the daily limit of
    50".
  - It alerts at most once per Bangkok day across every API instance. The
    ops-alert ledger keys the alert by the day, so a new day starts fresh.
  - It carries counts only: no coupon codes and no members. The raising claim
    logs `daily_checkin_coupon_daily_alert day_key=… issued=… threshold=…
    status=…`.
  - The claim never waits for it, and an alert failure never fails the claim.
    A dispatch that fails before the ledger records it is retried by the next
    coupon that day.
  - An invalid `DAILY_CHECKIN_COUPON_DAILY_ALERT` falls back to 50 and logs
    `daily_checkin_misconfigured setting=DAILY_CHECKIN_COUPON_DAILY_ALERT
    fallback=50`, without the value.
- **`DAILY_CHECKIN_COUPON_ENABLED` stays off until the owner turns it on.**
  Before that, all of these must hold:
  - at least 7 days of points-only data
  - a live D8 alert: `OPS_ALERT_EMAIL` set on `gogocash-api`, because without
    a mailbox the alert only logs `status=skipped_not_configured`
  - a security review of the coupon, check-in and boost slices
  - a `listIndexes` attestation of `uniq_withdraw_fee_coupon_source_key`,
    `withdraw_fee_coupon_assigned_user_id`,
    `withdraw_fee_coupon_source_created_at`, `uniq_daily_checkin_user_day` and
    `uniq_rewarded_ad_boost_consumed_per_user_day`
- **Over the threshold (the D8 alert email arrived):**
  - Set `DAILY_CHECKIN_COUPON_ENABLED=0`. New issuance stops at the next claim,
    and points continue. This is the fastest brake, and anyone with env access
    to `gogocash-api` can pull it.
  - To revoke coupons already issued, **a superadmin** goes to admin
    Withdraw-fee coupons, sets Source to "System-issued (Daily Rewards)", and
    uses Disable or Disable selected. It works page by page, at most 100
    coupons per page. Other admin roles cannot disable these coupons (owner
    decision 2026-09-27), so page a superadmin early in an incident.

Measure by hand with the queries below. The first is the same count the D8
alert runs. A Bangkok day `D` runs from `17:00Z` on the previous day to
`17:00Z` on `D`.

```js
// Coupons issued on Bangkok day 2026-10-02
db.withdraw_fee_coupons.countDocuments({
  source: "daily_checkin",
  createdAt: { $gte: ISODate("2026-10-01T17:00:00Z"), $lt: ISODate("2026-10-02T17:00:00Z") },
});

// Redeemed waivers (THB) in Bangkok October 2026. Rejected withdrawals delete their row.
db.withdraw_fee_coupon_redemptions.aggregate([
  { $match: { createdAt: { $gte: ISODate("2026-09-30T17:00:00Z"), $lt: ISODate("2026-10-31T17:00:00Z") } } },
  { $lookup: { from: "withdraw_fee_coupons", localField: "coupon_id", foreignField: "_id", as: "coupon" } },
  { $match: { "coupon.source": "daily_checkin" } },
  { $group: { _id: null, redemptions: { $sum: 1 }, waived_thb: { $sum: "$discount_amount" } } },
]);
```

## Reconciliation invariant

**Coupons issued = completed eligible cycles, and redemptions ≤ issued.**

- The number of `withdraw_fee_coupons` with `source: 'daily_checkin'` equals
  the number of `daily_checkins` rows with `cycle_day: 7` and a `coupon_id`.
- Each of those rows points at a coupon whose `source_key` is
  `daily_checkin:{user_id}:{cycle_id}`.
- Each Daily Rewards coupon has at most `quantity` (1) redemption rows, and
  total redemptions never exceed coupons issued.
- **Exception: skipped restores.** A coupon named by a
  `withdraw.fee_coupon.restore_skipped` activity row stays `quantity_used: 1`
  with no redemption row. Count it as used but not redeemed: it waived no fee,
  because its withdrawal was rejected.
- A member holds at most one active Daily Rewards coupon. Active means not
  disabled, `end_at` not yet passed, and `quantity_used < quantity`.
- Every `daily_checkins` row has exactly one Point row keyed by its
  `point_idempotency_key`, with the same `points`.
- Each member has at most one `daily_checkin_boost` row per Bangkok day, and
  base plus boost is at most 50.
- **Exception: purged members.** The account-deletion purge deletes a member's
  check-ins and unused assigned coupons, but keeps redeemed ones because
  withdraw history references them. Leave purged members out of the count.
- **Follow-up, not built yet:** a weekly query for one bank `account_no` that
  redeems Daily Rewards coupons for more than one member.

## Switches and privacy

- **Server brakes** are `DAILY_CHECKIN_ENABLED` and
  `DAILY_CHECKIN_COUPON_ENABLED`. `DAILY_CHECKIN_SCHEDULE`,
  `DAILY_CHECKIN_COUPON_TTL_DAYS` and `DAILY_CHECKIN_COUPON_DAILY_ALERT` are
  configuration. All five are in
  [kill-switches](../delivery/kill-switches.md).
- **Client flag.** `EXPO_PUBLIC_ENABLE_DAILY_CHECKIN` is a build-time ceiling,
  pinned to `"0"`. It is not a rollback tool.
- **Per-market off:** hide `quest_promo` in that market's home composer. When
  turning Daily Rewards on for TH, move `quest_promo` to directly after the
  service grid.
- **Terms.** Claiming needs the latest Terms (owner decision 2026-09-27).
  `GET /rewards/daily-checkin` and `POST /rewards/daily-checkin/claim` are
  Terms-classified `current_required`, so a member who has not accepted the
  latest Terms gets 428 `TERMS_REACCEPTANCE_REQUIRED` and the card shows
  "Accept the latest Terms to claim". The guest preview
  `GET /rewards/daily-checkin/schedule` stays public. Rewarded ads stay
  `essential`.
- **PDPA.** `daily_checkins` and member-assigned coupons are part of the
  account-deletion purge and the PDPA export
  (`DailyCheckinMemberDataService`). The export leaves out coupon codes and
  ledger keys.
- **The coupon code is a bearer secret.** It must never appear in logs,
  analytics, push payloads, or any URL that analytics can see.
