---
type: Index
title: Rewards
description: Quests, the task engine, and membership entitlements.
tags: [audience:internal, rewards]
timestamp: 2026-07-26T00:00:00Z
---

# Rewards

Ways a user earns beyond cashback, plus the paid tiers.

Crediting itself runs through the point pipeline — see
[postback-pipeline](../ledger/postback-pipeline.md).

## Concepts

- [quest-media](./quest-media.md) — hero and how-to art comes from admin, not the bundle
- [task-engine](./task-engine.md) — quest task v2 and its reconciliation history
- [missing-quest-reward](./missing-quest-reward.md) — CS intake then admin audit; no ad-hoc ledger writes
- [quest-month-rollover](./quest-month-rollover.md) — pin score scope to the new month only after that quest exists; never while the current window is still open
- [membership](./membership.md) — GoGoPass tiers and badge gating
- [referral-cash-bonus](./referral-cash-bonus.md) — inviter earns 15% of the friend's cashback (raw split 70 / 19.5 / 10.5); promote only as a share of the friend's cashback, never of spend
- [rewarded-ads](./rewarded-ads.md) — AdMob SSV mints `ad_reward` points; not withdrawable GGC
- [daily-checkin](./daily-checkin.md) — v2 Daily Rewards: at most 50 points per Bangkok day, never counted toward prize rank; the Day-7 THB fee-waiver coupon has its own brake and stays off until the owner turns it on
