---
type: Policy
title: Referral cash bonus
description: An inviter earns 15% of their invited friend's cashback; promote only as a share of the friend's cashback, never of spend.
tags: [audience:internal, rewards, money-path]
timestamp: 2026-09-10T00:00:00Z
---

# Referral cash bonus

A cash reward paid to an inviter (**A**) when a friend (**B**) they invited shops
through GoGoCash. Distinct from the GoGoQuest +50-point referral — same trigger,
a different reward. Locked with the founder 2026-09-10.

## Split

A sends an invite link; B creates an account through it and shops. On B's
**approved** conversion the brand's raw cashback splits three ways:

| Party | Share of raw |
| --- | --- |
| B — the friend who shops | 70% — unchanged; B's displayed rate stays brand × 0.7 |
| GoGoCash fee | 19.5% |
| A — the inviter | 10.5% |

Non-referral conversions keep the ordinary 70/30 split. Cashback is computed from
the conversion's total paid amount — see
[conversion-net](../ledger/conversion-net.md) and
[rate-display](../cashback/rate-display.md).

## The user-facing rule

**A earns 15% of B's cashback.** 10.5 / 70 = 15%, so the figure is a constant 15%
at every store, independent of the brand's rate. On a 1,000 order at a 5% brand:
B's cashback is 35 (3.5%), A's bonus is 5.25.

The split was set to 70 / 19.5 / 10.5 (not an earlier 70/20/10 draft) precisely so
"15% of the friend's cashback" is literally true: 10% of raw would have been 14.3%
of cashback, an unpromotable number.

## Promotion wording

- Promote as **15% of the friend's cashback** — Thai: `รับโบนัส 15% ของเงินคืนที่เพื่อนได้รับ`.
  Anchored to the cashback the friend sees, so a user who calculates ahead gets
  exactly what they compute.
- **Never** express it as a percentage of the friend's **spend / paid amount**.
  That figure is `0.105 × brand rate`, so it changes at every store and
  over-promises on low-rate ones; a flat spend-percent can pay out more than
  GoGoCash collected.
- **Never** a raw "10% bonus", and never reveal the raw amount or the
  70 / 19.5 / 10.5 split — that exposes the platform fee.

Some users total their spend and compute earnings in advance; a spend- or raw-based
percentage makes them expect roughly twenty times the real bonus, which lands as a
payout dispute. The cashback anchor is the only framing they cannot mis-apply.

## Decisions

- **Resolved 2026-09-10 — only the cash bonus.** For a referral the inviter receives only
  this 15% cash bonus, not the GoGoQuest +50 points as well. This retires the +50-points
  referral mission (which also paid the inviter); the friend's own cashback is unaffected.
- **Open** — which of B's conversions pay A: first order, a time window, or all future orders.
