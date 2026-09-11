---
type: Entity
title: Wallet state
description: Reading withdraw/check without mistaking zero balance for an error; nets follow conversion-net.
tags: [audience:internal, ledger, money-path]
timestamp: 2026-07-27T00:00:00Z
---

# Wallet state

The wallet summary merges three resources via `useCustomerAccountResource`:

1. `POST /withdraw/check` → withdrawable GoGoCash `netAmountTHB`
2. `POST /withdraw/list-check` → Total Accumulated (approved), pending, withdrawn
3. `POST /withdraw/check-my-cashback` → linked MyCashback withdrawable

In backend mode the summary shell waits for list-check before painting metrics
(`isWalletSummaryShellBlocking`). Total Accumulated must **not** fall back to
`netAmountTHB` — that flicker was #1196. After withdraw, invalidate all three
wallet money keys (`invalidateCustomerWalletQueries`).

## MyCashback frame (#2624)

Show the MyCashback wallet frame **only** when
`useMyCashbackAccountLinked()` is `true` (backend proved
`User.mycashback_linked_ids` is non-empty via `check-my-cashback`). Hide it while
the read is in flight (`null`) and when `myCashbackUserUnlinked` is set. The
amount cannot answer registration — linked-zero and unlinked both look empty.

Style the frame like Pending (plain fill/border/type). Do **not** restore
`phoneMetricCellLinked` / green primary tint — that advertised the GoGoCash ↔
MyCashback relationship after registration was deliberately closed.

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

## How pending / withdrawable amounts are computed

Do not invent a second formula in the client. Nets come from the API and follow
[conversion-net](./conversion-net.md) (system fee always; Max cap only after
customer-app disclosure). Fee knobs live in
[fee-structure](../admin/fee-structure.md). Payout-method uniqueness is enforced
by [withdraw-method-identity](./withdraw-method-identity.md).

## Withdraw entry and `block_reason=risk` (#2515)

Phone withdraw entry is the wallet hero (`AccountWalletHeroCard` →
`/withdraw`). Desktop keeps the row CTA. Do not add a second phone CTA.

Frozen wallet and insufficient balance map to analytics `block_reason=risk`.
The member never sees the enum. Frozen copy is the overlay line
`Your wallet is frozen. Contact support before withdrawing.` (Thai / Vietnamese
via `tc()`). Do not swallow it as `Could not complete withdrawal`, and do not
dump raw API text. Registered-user counts (806 on 19 Aug 2026, 849 on
8 Sep 2026) are not a withdraw rate.

## Testing note

Withdraw and money tests require a Mongo **replica set**. The E2E harness
provides `rs0`; a standalone Mongo will fail these.
