---
type: Flow
title: Postback pipeline
description: How an affiliate confirmation becomes spendable wallet balance.
tags: [audience:internal, ledger, involve, money-path]
timestamp: 2026-10-17T00:00:00Z
---

# Postback pipeline

The ordered path from purchase to balance. Trace it in this order — do not guess
at intermediate state.

1. User opens the tracked deeplink from [activation](../gototrack/activation.md)
2. User checks out on the brand's own site or app
3. Brand confirms the order to the affiliate network
4. The network fires a **postback**, or the authoritative reconciliation pull
   discovers the conversion
5. The `point` pipeline credits the user
6. Balance surfaces in the wallet via `POST /withdraw/check`

Step 6 amounts are **not** raw affiliate `payout`. Display and withdrawable
balance apply [conversion-net](./conversion-net.md) (system fee; Max cap only
after disclosure).

## Ingest integrity (after attribution)

Every network ingest runs receipt attribution before lifecycle persistence:

- Involve postbacks use `upsertFromPostback`.
- Optimise/Accesstrade postbacks use `upsertFromNetworkPostback`.
- Involve/Optimise/Accesstrade scheduled pulls use
  `upsertFromAuthoritativePull`.

The receipt must match `(source, user_id, offer_id, merchant_id)`. Legacy
Involve receipt rows may omit `source`; Xtra click receipts use
`involve_xtra_click`. A missing or mismatched receipt stores the conversion as
`quarantined`, never payable. After attribution,
`applyPostbackIntegrityQuarantine` also checks:

- `amount_out_of_range` — mapper soft-flag alone is not enough; matched mints
  still quarantine so absurd payouts never stay `approved`.
- `offer_name === reward_conversion_quest` — reserved for admin/quest writers
  with `quest_synthetic_reward: true`. Postback query strings cannot mint a
  fee-exempt quest reward.

Already-quarantined attribution rows keep their primary reason.

## No click record, but the partner names a live member (#3095)

Owner rule (20 Oct and 4 Nov 2026): **GGC gets paid = member gets paid**. Our own
click record is nice to have, not a reason to hold the member's money. Behind
`PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED=1` (off by default, see
[kill-switches](../delivery/kill-switches.md)), the **Involve daily pull**
(`upsertFromAuthoritativePull`) does not hold an order for a missing click
record (`unmatched_attribution`) when its report names a live member and the
partner has not turned the order down. The pull stores the partner's status,
marks `raw.attribution_receipt_source` as `authoritative_pull_no_click` and
writes a receipt (`hold_release`, `by: authoritative_pull`, `reason:
unmatched_attribution`). The receipt is the decision: every later write counts
it, so switching the rule off cannot hold the order again or swallow the
partner's later rejection (the #4085 defect). A held order of that kind the pull
reads again is lifted the same way.

Still held, whatever the switch says: a postback alone (it never reads the
switch: SEC-9, D35, D36), an order with no member tag, a member who is not live
(missing, disabled, anonymized, scheduled for deletion, asked to be deleted or
merged), an order a person Kept on the Held screen (a Keep stands), a partner
rejection, every other network, and every other hold reason.
The integrity, compensated-order, flagged-programme and cap-currency guards
still run on an accepted order. The rule lives in
`apps/api/src/involve/no-click-acceptance.ts`.

## Postback trust (SEC-9, postbacks only)

A postback is authenticated by one shared token per network, so its dates and
statuses are not trusted on their own. `applyPostbackTrust` then holds, in
order:

- **Already held for a trust reason** — stays held with that reason, even if
  the replay trips another quarantine (its reason goes to
  `raw.original_flag_reason`). Replaying the postback cannot release it.
- **`predates_mint`** (all networks) — dated more than a day before the
  member's first tracking link for the offer (`deeplinks.createdAt`). Legacy
  mints with no `createdAt` are not judged.
- **`unconfirmed_first_approval`** (Involve only) — a conversion we had never
  seen arrives already `approved`. The daily Involve pull (03:30 Bangkok,
  120-day window, `upsertFromAuthoritativePull`) re-reads it from Involve's API
  and applies the network's status, which releases it. Optimise and
  Accesstrade have no conversion pull wired, so theirs are not held.

When the pull confirms a held row it is recorded as a release
(`raw.released_by: authoritative_pull`) and `flagged` returns to `false`, as
the admin Release does; the quest scorer refuses any flagged row. Both reasons
can also be released from the admin conversion table (the same reviewed
Release as `unmatched_attribution`). The writer replaces `raw` on every write,
so postbacks and pulls carry the release record forward; a reviewed release is
not overturned by later traffic. Each hold logs
`postback_trust_quarantine reason=… source=… conversion_id=…`.

The stored row is looked up by `conversion_id` (plus the network's own
`provider_conversion_id` for Optimise/Accesstrade, whose `conversion_id` is
derived from that id: a 31-bit hash for rows stored before #3110, a 52-bit id
above every Involve id since). Not by the provider-identity address: that
unique index is partial on `$type`, so an exact-address query collection-scans.

Rollback (#3110): never revert to the 31-bit mapper, or reset main past #3110,
once `db.conversions.countDocuments({ source: { $in: ["optimise", "accesstrade"] }, conversion_id: { $gt: 4503599627370496 } })` is greater than 0.
Roll forward instead. A revert would have the legacy lifecycle write the 31-bit
id onto a stored 52-bit row, which detaches it from its withdrawal, referral and
sponsor references, and fails with E11000 when another row holds that id. The
same rule is in the header of `apps/api/src/affiliate/network-conversion-id.ts`.

## Where it breaks

Steps 3–4 are outside our control and are the usual failure point. A user who
"did everything right" but has no cashback is almost always waiting on a
postback that never arrived, not a bug in steps 5–6.

## Postback URL format

The Involve Asia postback URL must be a **plain HTTPS URL with `{macros}`**.
Never paste a `curl` command or shell syntax into the postback field.

## Related

[conversion-net](./conversion-net.md), [wallet-state](./wallet-state.md),
[reconciliation](./reconciliation.md)
