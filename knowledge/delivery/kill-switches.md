---
type: Policy
title: Kill switches and scheduler ownership
description: The emergency brakes on gogocash-api, and the rule against running crons on two stacks.
tags: [audience:internal, delivery, money-path]
timestamp: 2026-07-28T00:00:00Z
---

# Kill switches and scheduler ownership

Environment variables on `gogocash-api`. **Reach for these before debugging.**

| Variable                                         | Effect                                                                                                                                                                                                         |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MINIPAY_ENABLED=false` or unset                 | Fail-closed MiniPay brake. Blocks nonce issuance, SIWE, and new manual requests. Existing pending requests remain settleable; bank and PromptPay are unaffected.                                               |
| `WITHDRAWALS_ENABLED=false`                      | Master withdrawal emergency brake. Request intake, signature issuance, chain broadcast, and admin settlement actions return 503; everything else keeps working.                                                |
| `WITHDRAWAL_REQUESTS_ENABLED=false`              | Pauses new bank-transfer and MiniPay withdrawal requests while preserving settlement and reconciliation control.                                                                                               |
| `WITHDRAWAL_SETTLEMENTS_ENABLED=false`           | Pauses signature issuance, chain broadcast, legacy on-chain create, admin approval, and mark-paid; bank/MiniPay requests may remain queued.                                                                    |
| `PRODUCTION_CLOSED_TEST_MODE=true`               | Store closed-test invariant: API refuses boot unless withdrawals/requests are `true` and settlements are `false` (see [production-closed-android-rollout](../../docs/production-closed-android-rollout.md)). |
| `CRON_ENABLED=false`                             | Disables legacy crons.                                                                                                                                                                                         |
| `QUEST_TASK_V2_ENABLED=false`                    | Disables the quest-v2 engine.                                                                                                                                                                                  |
| `QUEST_AUTO_CLOSE_ENABLED=false`                 | Stops the quest auto-close sweep (`QuestAutoCloseCron`, every minute). Quests then stay stored `status: 'open'` past `end_date` while every screen renders a status derived from the dates and reads "Closed", so `rewardDistributionDueFilter` (`status: 'close'`) never matches them and that month's rank prizes are silently never distributed. A second gate on top of `CRON_ENABLED` on purpose: that one picks the owning stack, this one decides whether auto-closing happens at all. |
| `QUEST_PROVISIONAL_SCORE_MODE=off`               | Disables Quest provisional enqueue, processing, and projection reads.                                                                                                                                          |
| `QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=false` | Stops the provisional score worker and gap scanner without changing the Quest read pointer.                                                                                                                    |
| `GOGOTRACK_ENABLED=false`                        | Pauses GoGoTrack. `detect`, `activate`, `updateSettings`, and every agent controller route return 503 with code `GOTOTRACK_DISABLED`. `GOTOTRACK_ENABLED` (legacy typo) is honoured as an alias; primary wins. |

## GoGoTrack kill-switch — three layers

`GOGOTRACK_ENABLED` alone does not fully mask the feature. There are three
independent layers, and Phase A only ships layer 1.

- **L1 — env brake.** `assertGototrackEnabled()` runs at the top of every
  service entry point (`detect`, `activate`, `updateSettings`, and the agent
  controller routes) and throws a stable 503 with code `GOTOTRACK_DISABLED`.
  This is the operator-controlled brake and it lives in
  `apps/api/src/gototrack/gototrack-gate.ts`, mirroring
  [`withdraw-gate.ts`](../../apps/api/src/withdraw/withdraw-gate.ts). Only the
  literal string `'false'` disables — same idiom as `WITHDRAWALS_ENABLED`.
- **L2 — client self-disarm.** `GET /gototrack/settings` returns
  `feature_enabled` (server-side), and the mobile client decodes the
  `GOTOTRACK_DISABLED` code from any 503. Both make it hide GoGoTrack CTAs
  entirely. The client half of L2 lands in Phase B — the server exposes both
  signals today.
- **L3 — per-user opt-out.** Setting `gogosense_user_settings.enabled: false`
  (individually or via `updateMany({}, { $set: { enabled: false } })`) makes
  activation refuse for those users only, without touching the feature globally.
  Since #971 a **missing settings row also counts as opt-out** — the fail-open
  `settings?.enabled === false` idiom is fixed.

## ⚠️ Never run schedulers on both stacks

Two stacks still exist for rollback
([production-cutover-status](./production-cutover-status.md)). Running crons on
both at once is a **dual-write** against the money path.

**Ownership as of 2026-07-27:** Railway production API owns the schedulers
(`CRON_ENABLED=true`, `QUEST_TASK_V2_ENABLED=true`, `WITHDRAWALS_ENABLED=true`).
Parked Cloud Run API has all three set `false`.

Confirm ownership from the boot log line:

```
scheduler-ownership legacy_crons=.. quest_v2=.. withdrawals=.. withdrawal_requests=.. withdrawal_settlements=..
```

This is the _cross-stack_ half of the ownership problem. The _within-stack_ half
is the 1-replica pin — see [scale-baseline](../practice/scale-baseline.md).
Both must hold.

## Incident order of operations

1. Check dashboards — auth-failure rate, `getSign` errors, stuck broadcasts
   (`chain_record_state:'broadcast'` older than N minutes), 5xx rate.
2. **Roll back first, debug second.** The DNS flip is instant and lossless.
3. If money paths look wrong, set `WITHDRAWALS_ENABLED=false` immediately.
   For a controlled intake-only window, keep the master/request switches true
   and set `WITHDRAWAL_SETTLEMENTS_ENABLED=false`.
4. Health: `https://api.gogocash.co/health` (Railway) returns 200.

## Database rollback

Repoint `MONGO_URI` back to Atlas by **stop-start, never a rolling deploy** — a
rolling deploy leaves two instances writing different databases, which is a
split-brain that defeats the unique-index money guards.

Keep `WITHDRAWALS_ENABLED=false` throughout, and until index and balance parity
are re-confirmed.

## Source

[RECOVERY.md](../../docs/RECOVERY.md)
