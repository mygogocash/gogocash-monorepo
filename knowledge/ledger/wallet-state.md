---
type: Entity
title: Wallet state
description: Reading withdraw/check without mistaking zero balance for an error.
tags: [audience:internal, ledger, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Wallet state

The wallet reads from `POST /withdraw/check` via `useCustomerAccountResource`.

## The empty-vs-zero trap

A **successful** response with `data: []` is a **zero-balance wallet**, not an
error and not an empty state. Render the full dashboard showing zero — do not
show a full-page empty state.

Amount fields may arrive as strings. Coerce before arithmetic.

## "We could not load wallet"

This means `POST /withdraw/check` failed. Usual causes, in order of likelihood:

1. Stale `demo-session` in SecureStore (left over from fixtures OTP)
2. Missing `feerates` document in the target database
3. The user does not exist in that Mongo

## Profile hero — fixture leak is fixed

In **backend mode**, `resolveProfileWalletAmount`
(`apps/app/src/account/resolveProfileWalletAmount.ts`) falls back to the session
wallet string, then to `PROFILE_WALLET_AMOUNT_PLACEHOLDER` (`—`). It **never**
falls back to `webProfileWalletSummary`. Only fixtures mode reaches the fixture.

So a hero showing `—` means "wallet not yet in session", not "zero". Wait for
`syncProfileSessionFields` rather than treating the dash as a balance.

> **Correction, 2026-07-26.** This concept originally warned that the hero could
> leak the `3,180.24` fixture — copied from `AGENTS.md`, which had not been
> updated after commit `535f4941` (2026-07-11) fixed it.

## Pending cashback

Shown as the **sum of pending amounts**, in the user's local currency.

## Max cap vs system fee (#998)

Non-quest conversion nets (Wallet `payoutNew` and `POST /withdraw/check`
balance) share one formula in `withdraw-conversion-cap.ts`:

1. Subtract `FeeRate.system` % (Admin → Fee → Fee Structure → Cashback
   transaction fee). Example: system `30` → user keeps 70% of affiliate
   `payout`, GoGoCash 30%.
2. Apply Max cap (`offer.max_cap ?? fee.max_cap`) **only if**
   `datetime_conversion` is on/after `MAX_CAP_ENFORCE_FROM` (default
   `2026-07-26T16:02:40.000Z`, when Max cap was first shown on the customer
   shop — #955). Pre-cutoff purchases are fee-only even when admin caps exist.

Quest rewards stay fee-exempt and uncapped.

## Testing note

Withdraw and money tests require a Mongo **replica set**. The E2E harness
provides `rs0`; a standalone Mongo will fail these.
