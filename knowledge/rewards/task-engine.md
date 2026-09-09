---
type: Flow
title: Quest task engine
description: The v2 task engine, its rollout, and the reconciliations it required.
tags: [audience:internal, rewards, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Quest task engine

Lives in `apps/api/src/quest-task-engine`. Quest completion credits the user
through the point pipeline, which makes it a money path — reward miscounts are
real balance errors.

## v2 rollout

Task v2 shipped with a migration, and the migration needed reconciliation twice.
Both runbooks are retained:

- [quest-task-v2-rollout.md](../../docs/quest-task-v2-rollout.md)
- [quest-task-v2-reconciliation.md](../../docs/quest-task-v2-reconciliation.md)
- [legacy-quest-reward-reconciliation.md](../../docs/legacy-quest-reward-reconciliation.md)

Three reconciliation documents for one subsystem is the signal: treat quest
reward changes as **R1 at minimum**, and never bulk-adjust balances from an
ad-hoc script. See [reconciliation](../ledger/reconciliation.md). A member
ticket that the reward never arrived follows
[missing-quest-reward](./missing-quest-reward.md).

Month-to-month leaderboard scoring is a separate pin:
[quest-month-rollover](./quest-month-rollover.md). One
`CURRENT_QUEST_SCORE_SCOPE` at a time.
