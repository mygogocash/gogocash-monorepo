---
type: Policy
title: Conversion net (fee + Max cap)
description: Non-quest wallet and withdraw nets use FeeRate.system first; Max cap only after customer-app disclosure.
tags: [audience:internal, ledger, money-path]
timestamp: 2026-10-29T00:00:00Z
---

# Conversion net (fee + Max cap)

Single source of truth:
`apps/api/src/withdraw/withdraw-conversion-cap.ts` (JS) and its aggregation
twin `apps/api/src/withdraw/conversion-payout-stages.ts`
(`buildConversionPayoutStages`).

The **wallet** (`listCheckWithdrawNew` → `payoutNew`), the **admin conversion
list** (`getConversionAll`) and the **customer purchase list**
(`getConversationAllPage`) all build `payoutNew` from
`buildConversionPayoutStages` (#2848); the **withdraw balance gate**
(`checkWithdraw`) and the **referral bonus engine** use the JS formula. Drift
between display and withdrawable balance is a money bug (F7).
`apps/api/test/conversion-payout-parity.e2e-spec.ts` runs the stages on a real
MongoDB and checks every row against the JS formula.

## Formula

For non-quest conversions:

1. **System fee** — always apply `FeeRate.system` % of affiliate `payout`.
   - Admin: Fee → Fee Structure → **Cashback transaction fee**
   - Example: `system = 30` → user keeps **70%**, GoGoCash **30%**
2. **Max cap** — apply only when `datetime_conversion` is **on or after**
   the disclosure cutoff:
   - Env: `MAX_CAP_ENFORCE_FROM` (ISO UTC)
   - Default: `2026-07-26T16:02:40.000Z` (#955 — Max cap first shown on
     customer shop detail)
   - Cap value: `offer.max_cap ?? fee.max_cap` (manual-link purchases: the
     click-time `catalog_max_cap` snapshot). A cap of 0 or below is Off
     (#2837 / D1, #4110): `fee.max_cap` applies, or 0 when that limit is not
     readable (`offCapOf`).
   - Pre-cutoff: **fee only**, ignore Max cap even if admin has caps set
   - Missing or unreadable `datetime_conversion` (SEC-9, 2026-10-17): judged
     by the row's `createdAt` instead (when we first stored it, which a
     provider cannot backdate). With neither readable, **Max cap applies**.
     These rows used to count as pre-cutoff, so any row that could not show
     its purchase time escaped the cap. The display aggregation uses
     `conversionCapTimeExpression()` so both paths agree.

Net after fee and optional cap:

```
net = min(payout - payout * system/100, effectiveMaxCap)
```

where `effectiveMaxCap` is `Infinity` (no cap) before cutoff.

The referral bonus (`friendNetCashbackFrom`) uses the same formula, and its
callers pass `createdAt` too, so an inviter's share follows the friend's net.

## Purchase-time terms and the cut (#3106)

Owner decision, 2 Oct 2026: an order is paid on the brand terms in force at
its purchase time, and money is cut to 2 decimals, never rounded
(97.87000000000012 → 97.87; 24.958 → 24.95).

- A purchase first stored after #3106 carries `terms_fee_percent`,
  `terms_max_cap` (absent = no cap; 0 or below is Off and reads as the global
  limit, or 0 when that limit is not readable), `terms_member_rate` and
  `terms_snapshot_at`, written once at ingest by `stampPurchaseTermsSnapshot`
  from the values the wallet would use at that moment. Nothing is saved when
  the Fee Structure, the offer or a manual policy is unknown.
- Such a purchase pays
  `cutMoney2(min(payout - payout * terms_fee_percent/100, cap))`, where `cap`
  is the resolved terms cap (`storedPurchaseTerms`: `terms_max_cap` above 0,
  the global limit when it is Off, none when absent), per line
  (`purchaseTermsNet`; the terms branch of
  `buildConversionPayoutStages`). Balances add these lines and are never cut
  again. A later Fee Structure or Max cap edit does not reach it.
- A purchase stored before #3106 has no terms and keeps the formula above,
  uncut, so no amount a member already has moves.
  `scripts/backfill-purchase-terms-snapshot.ts` reports what stamping those
  would change (dry run by default): how many it would stamp and skip and
  why, how many amounts the cut moves and by how much (in total, on the
  largest order and on the most-changed member's approved orders), and with
  `--list` one CSV row per order it would change or skip. There is no dated
  history of past terms, so a stamp freezes today's live terms. Founder
  decision D4 (#3106): stamp them after that dry run. An apply needs
  `--apply --confirm=<apply_key>` from a dry run of the same database, Fee
  Structure and Max cap start times, writes each purchase once, and never
  touches the payout, a withdrawal or a bonus.
- The referral bonus is a cut share of the friend's cut cashback
  (`referralBonusSatang`), for the payment and the unpaid-bonus report alike.
- The one JS helper is `cutMoney2` in `@gogocash/contracts` (API, app,
  admin); its MongoDB twin is `cutMoney2Expression`.
- A Max cap of 0 or below is Off since #4110 (#2837 / D1).
- Owner calls (#3106, answered on the ticket):
  - **Withdrawal-fee coupons:** the fee the member pays is cut at the
    currency's scale (whole satang for THB, whole micro-units for the USD
    lane) and the discount is the base fee, cut to that scale, minus that fee
    (`applyWithdrawFeeCouponDiscount`): 33.32% off a 20 THB fee, the member
    pays 13.33 and the discount reads 6.67. The GoGoPass waiver cuts too.
  - **Written exceptions to cut, never round:** goal progress keeps the
    nearest whole satang (`contributionFromConversion`), because it is not
    money paid, charged or owed; a quest's spend goal counts each order's THB
    value that way, so a 999.999 THB order counts 1,000.00. The token-lane
    balance gate also still rounds to the nearest micro-unit
    (`toWithdrawMinorUnits`, kept by #3858), so a 10.5555555 USDC balance is
    allowed and printed as 10.555556, half a micro-unit above the balance.
  - **Token lanes keep six decimals:** USD, USDT, USDC and cUSD balances are
    compared at six decimals, the refusal text prints that maximum
    (`formatWithdrawableBalance`), and admin works, shows and copies token
    rows at six decimals, cut (`withdrawAmountBreakdown.ts`), on the Withdraw
    board, the modal, the member Withdrawals list and the member overview.
    Token totals are not covered yet: the Withdraw page's Total Withdrawn tile
    (every currency, under a THB label) and its per-status tiles (2 decimals).
    The shared six-decimal cut is `cutMoneyToMicro` in `@gogocash/contracts`.

## Lock at Confirmed (#3106)

Owner decision, 2 Oct 2026: while Pending the amount follows the partner; at
Confirmed the member's cashback is locked for good; a later partner change is
its own line, never a silent re-price.

Behind `CASHBACK_LOCK_ENABLED` (only the literal `1` turns it on; see
`knowledge/delivery/kill-switches.md`):

- Every ingest (pull, postback, admin, re-ingest) calls
  `lockConfirmedCashback` (`apps/api/src/withdraw/cashback-lock.ts`) before it
  writes the partner's notice and again as its last write. A reviewed hold
  release and a claim attach call it right after they approve an order, and
  the task-v2 reconciliation right after it applies or replays a
  provider-verified quarantine payload (`after_reconciliation`, dormant
  today). A
  stored order that is Confirmed (`isConfirmedConversion`, #3107), has saved
  terms and has no lock gets `locked_cashback` =
  `purchaseTermsNet(payout, terms)` (cut to 2 decimals), `locked_payout` and
  `locked_at`, once.
- The `payoutNew` stages (wallet, admin conversion list, customer purchase
  list), the withdrawal gate (`checkWithdraw`), the referral friend net
  (`friendNetCashbackFrom`) and the missing-order claim panel
  (`memberCashbackOf`) pay `locked_cashback` when it is set
  (`lockedCashbackOf`). `payout` keeps the partner's latest amount for the
  later partner-change line; D3-B keeps approved to rejected and back as today.
- Not locked, so worked out exactly as before: Pending orders, payouts
  GoGoCash minted, a stored payout of 0, rows waiting for an exchange rate,
  and orders without saved terms. An order Confirmed before the switch was
  turned on is locked at the amount it already shows, at its first partner
  read after that.
- Switch off: nothing new is locked and saved locks are not read.

## Postbacks cannot set the purchase time on trust (SEC-9)

The cutoff is judged on `datetime_conversion`, which postbacks supply. A
postback dated more than a day before the member's first tracking link for the
offer (`deeplinks.createdAt`) is quarantined as `predates_mint`; a purchase
cannot precede its click. Pull rows are not held: they come from the network's
own API. See `ConversionIngestService.applyPostbackTrust`.

## Payouts GoGoCash minted

Quest prizes and referral bonuses (`SYNTHETIC_PAYOUT_OFFER_NAMES`) and any row
flagged `quest_synthetic_reward` are **fee-exempt and uncapped**
(`isFeeExemptConversion`). Handled by the caller, not `cappedConversionNet`.

## Referral bonus base (#2847)

The inviter's share is a percentage of this net, the amount the wallet pays the
friend. For partner-shop purchases the cap is the shop's live `offer.max_cap`,
read once per batch (`loadOfferMaxCapIndex` + `conversionConfiguredMaxCap`);
without that read a partner bonus fails closed and waits for the nightly sweep.
A shop Max cap of 0 or below is Off (#2837 / D1, #4110): the friend's net is
capped at the global safety limit `feerates.max_cap`, or 0 when that limit is
not readable, and the inviter's share follows that net (`effectiveMaxCap` and
`offCapOf` in `apps/api/src/withdraw/withdraw-conversion-cap.ts`). Bonuses
already paid are never changed.
`npm run audit:referral-cap-overpayment` counts bonuses paid before #2847 on
the uncapped amount (read-only). Since #4110 a 0-cap shop is Off there too, so
its `overpaid_zero_cap` line stays empty.

## Referral bonus states (#3484)

A referral bonus is a conversion (`REFERRAL_BONUS_OFFER_NAME`) keyed by
`referral_bonus_payout_key`, with a `referralpayouts` audit row beside it. Its
`conversion_status` is the state:

- `pending`: minted at or after the partner-paid cut-over (28 Oct 2026, 00:00
  Asia/Bangkok). Not withdrawable. It waits for the friend's purchase to be
  partner-paid.
- `approved`: paid. Either promoted by the nightly settle, where
  `referral_bonus_settled_at` is the paid time, or minted before the cut-over,
  where the mint time is the paid time. Withdrawable. The promotion also stamps the
  payout row's `paid_at`, which the admin ledger and the insights window a paid bonus
  by; a waiting or voided one is windowed by its mint.
- `rejected`: voided, because the friend's purchase was rejected, reversed,
  cancelled or declined. Its payout row stops counting toward the friend's ten
  (`voided_at`). A void stamps the bonus with `referral_bonus_slot_freed_at` once
  the slot is freed, and the start-of-run repair reads only voids without that
  stamp.

The admin ledger, the receipt and the app's referral list read the state from the
bonus row. The receipt's totals, the admin "bonus paid" insight and the app's
`bonus_earned` count paid bonuses only, and a pending bonus shows as pending. A
daily ops digest lists the bonuses that have waited more than 45 days.

The unique partial index `uniq_referral_bonus_payout` on
`referral_bonus_payout_key` is a database-level guard against a double referral
bonus payout. `conversions` has `autoIndex: false`, so only
`npm run migrate:money-collection-indexes` builds it (dry run first, then
`--apply --confirm-audit-reviewed --confirm-target=<hosts>/<database>`; inside
the api container, `cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/migrate-money-collection-indexes.ts`).
On production, `conversion_id_1` is also unique, and the referralpayouts
idempotency index `uniq_referral_payout_idempotency_key` may also stop a
duplicate; `uniq_conversion_provider_identity` is not on production. This is
the guard declared for it. It was built on production on 28 Oct 2026 (see
docs/mongo-index-baseline.md). Who earns a bonus is decided at sign-up
(`referral_bonus_eligible`, #3101), so a bonus can be minted for an eligible
member whatever the live admin switch says.

## Why the cutoff exists (#998)

Before #955, customers often saw **no Max cap** on brand pages even when admin
had a value. Enforcing Max cap at read time on those historical purchases was
retroactive. Grandfather: fee split only until Max cap was disclosed on the
customer app.

## Ops

- Set Fee Structure `system` to the intended platform share (e.g. `30` for 70/30).
- Override `MAX_CAP_ENFORCE_FROM` on Railway only if the official announcement
  time differs from the default.
- Do **not** bulk-rewrite conversion documents to “fix” nets — formula is
  read-path / gate only.

## Related

[wallet-state](./wallet-state.md), [postback-pipeline](./postback-pipeline.md),
[fee-structure](../admin/fee-structure.md), [offer](../cashback/offer.md)
