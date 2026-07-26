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

## Do not trust the profile hero

The profile hero can still render the `webProfileWalletSummary` **fixture
fallback** (e.g. 3,180.24 THB) while the Wallet tab shows real data. Do not
treat the hero amount as wallet truth on native backend mode until
`syncProfileSessionFields` has merged wallet into the session.

## Pending cashback

Shown as the **sum of pending amounts**, in the user's local currency.

## Testing note

Withdraw and money tests require a Mongo **replica set**. The E2E harness
provides `rs0`; a standalone Mongo will fail these.
