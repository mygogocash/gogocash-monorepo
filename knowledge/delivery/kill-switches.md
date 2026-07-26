---
type: Policy
title: Kill switches and scheduler ownership
description: The emergency brakes on gogocash-api, and the rule against running crons on two stacks.
tags: [audience:internal, delivery, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Kill switches and scheduler ownership

Environment variables on `gogocash-api`. **Reach for these before debugging.**

| Variable | Effect |
| --- | --- |
| `WITHDRAWALS_ENABLED=false` | Emergency brake. `getSign` and chain broadcast return 503; everything else keeps working. |
| `CRON_ENABLED=false` | Disables legacy crons. |
| `QUEST_TASK_V2_ENABLED=false` | Disables the quest-v2 engine. |

## ⚠️ Never run schedulers on both stacks

Two stacks exist ([production-cutover-status](./production-cutover-status.md)).
Running crons on both at once is a **dual-write** against the money path.

Confirm ownership from the boot log line:

```
scheduler-ownership legacy_crons=.. quest_v2=.. withdrawals=..
```

This is the *cross-stack* half of the ownership problem. The *within-stack* half
is the 1-replica pin — see [scale-baseline](../practice/scale-baseline.md).
Both must hold.

## Incident order of operations

1. Check dashboards — auth-failure rate, `getSign` errors, stuck broadcasts
   (`chain_record_state:'broadcast'` older than N minutes), 5xx rate.
2. **Roll back first, debug second.** The DNS flip is instant and lossless.
3. If money paths look wrong, set `WITHDRAWALS_ENABLED=false` immediately.
4. Health: `https://api-beta.gogocash.co/health` (Railway) returns 200.

## Database rollback

Repoint `MONGO_URI` back to Atlas by **stop-start, never a rolling deploy** — a
rolling deploy leaves two instances writing different databases, which is a
split-brain that defeats the unique-index money guards.

Keep `WITHDRAWALS_ENABLED=false` throughout, and until index and balance parity
are re-confirmed.

## Source

[RECOVERY.md](../../docs/RECOVERY.md)
