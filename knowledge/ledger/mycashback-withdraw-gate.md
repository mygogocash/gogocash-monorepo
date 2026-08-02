---
type: Policy
title: MyCashback withdraw earn-to-unlock gate
description: MCB companion withdraw requires available GGC floors, 1A unlock, and GGC-only fee coverage.
tags: [audience:internal, ledger, money-path]
timestamp: 2026-07-30T00:00:00Z
---

# MyCashback withdraw earn-to-unlock gate

Companion MCB withdraw stays **opt-in** (`include_mycashback: true`). When the
toggle is on, the server enforces the earn-to-unlock gate — never trust the
client inclusion amount.

## Rules (THB)

| Rule | Spec |
| --- | --- |
| Unlock metric | Withdrawable GGC from `POST /withdraw/check` (`netAmountTHB`) |
| Counts | Confirmed wallet credit (shopping + quest/referral/promo as credited) |
| Excludes | Pending |
| Pairing | `MCB ≤ GGC withdraw amount` |
| B3 floors | Available GGC ≥ **50** · GGC withdraw ≥ **25** · MCB included ≥ **25** |
| 1A | Available GGC ≥ MCB included |
| Fee | Admin `FeeRate.fee_withdraw_thb` (or bank-transfer preview `final_fee`) on GGC only; MCB `percent_fee: 0` |
| Fee shortfall | If GGC amount &lt; fee → **block** the request |
| Currency | THB only |
| Legacy | No grandfathering |

Canonical pure evaluator: `@gogocash/contracts` `evaluateMyCashbackWithdrawGate`
(API runtime duplicate in `apps/api/src/withdraw/mycashback-withdraw-gate.ts`,
parity-tested).

## Example (fee = 20)

Withdraw **25 MCB + 25 GGC** with available GGC **50** → allowed. Nets: MCB 25,
GGC 5, total 30. Available GGC 40 → blocked.
