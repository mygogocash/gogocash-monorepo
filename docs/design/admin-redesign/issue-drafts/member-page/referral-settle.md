## What

Referral bonuses can never become withdrawable. This has been true since #3361 (merged 2026-10-07), when the withdrawable balance became partner-**paid** only.

- The bonus writer stores the bonus as a conversion with `conversion_status: 'approved'` and `offer_name: 'referral_bonus_conversion'`, using `$setOnInsert` only (`apps/api/src/point/referral-bonus-hook.ts:107-135`). Nothing ever updates the row afterwards.
- The balance counts only partner-paid rows (`confirmedConversionStatusMongoMatch` in `apps/api/src/common/member-conversion-status.ts`, used by `buildApprovedUserConversionsFilter`). An approved bonus row never matches.
- The bonus is minted when the friend's purchase is only partner-**approved**: `isReferralBonusSourceConfirmed` still accepts `approved` (`apps/api/src/point/referral-bonus-eligibility.ts:44-63`). Its own comment says it should switch to partner-paid "when #3107 splits them". #3361 did the split, but this helper was not updated.

So today a referrer's bonus shows in their list but is stuck at Pending forever, and the money is never withdrawable.

## Why it matters

- Referrers cannot withdraw bonuses they earned.
- Making bonuses withdrawable in the simple way (count every approved bonus) would break the founder rule that GoGoCash gets paid before the member does. A bonus is GoGoCash's fee from the friend's purchase being handed on, and today it is minted before the partner has paid that purchase.
- The fix for admin rewards and quest prizes (branch `claude/reward-withdrawable`) deliberately leaves referral bonuses out for this reason.

## Proposed change

1. Make `isReferralBonusSourceConfirmed` partner-paid only, using `isPartnerPaidConversion` (stored `paid`, or legacy `approved` with `raw.status` / `raw.conversion_status` `paid`). New bonuses are then minted only after the partner pays the friend's purchase.
2. Settle a bonus once its source is partner-paid. Two options for the founder:
   - **A (recommended):** the bonus writer stamps a server-only settled marker when it mints from a paid source. The withdrawable match counts approved bonus rows with that marker, the same way it counts marked admin rewards and quest prizes.
   - **B:** when the source conversion moves to paid, a lifecycle hook moves the bonus row to `paid` (match on `referral_bonus_source_conversion_id`).
3. Backfill: a dry-run report of existing bonus rows grouped by source status (paid / approved / rejected). Settle only those whose source is already partner-paid. Founder approves the apply step (Gate 2).
4. Make sure the referral-bonus fields can't come in through provider feeds. The reward fix already strips `referral_bonus_payout_key` and `referral_bonus_source_conversion_id` on the provider-feed path.

## Acceptance criteria

- [ ] A bonus minted from a partner-approved, not yet paid, source is not created (or is not withdrawable) until the source is partner-paid.
- [ ] When the source is partner-paid, the bonus is withdrawable and shows as Confirmed to the referrer, in `checkWithdraw` and in the member wallet list.
- [ ] A bonus whose source is rejected never becomes withdrawable.
- [ ] Unit tests plus a real-Mongo test (`*.mongo.integration.spec.ts`) cover approved-not-paid, paid and rejected sources.
- [ ] The backfill runs as a dry run first, and its report is attached before any apply.

## Where to look

- `apps/api/src/point/referral-bonus-eligibility.ts:44-63` (`isReferralBonusSourceConfirmed`)
- `apps/api/src/point/referral-bonus-hook.ts:95-140` (bonus writer)
- `apps/api/src/common/member-conversion-status.ts` (`confirmedConversionStatusMongoMatch*`, `isGoGoCashFundedPayout`)
- `apps/api/src/withdraw/conversion-user-id.util.ts` (`buildApprovedUserConversionsFilter`)
- `apps/api/src/withdraw/withdraw.service.ts` (`checkWithdraw`, `listCheckWithdrawNew`)

## Pre-existing

Not caused by the reward fix. It has been the state on `main` since #3361 (2026-10-07).

## Related

- #3107: Confirmed only when the partner has paid GGC (the parent rule).
- #3361: made withdrawable partner-paid only.
- #2586: referral earning logic reset (REFERRAL_V2).
- #3114: Payout & Point page with its own record types.
