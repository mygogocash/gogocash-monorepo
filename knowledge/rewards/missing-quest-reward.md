---
type: Runbook
title: Missing GoGoQuest reward
description: CS intake then admin audit for a claimed-missing quest reward. No ad-hoc ledger writes.
tags: [audience:internal, rewards, ledger, money-path]
timestamp: 2026-09-09T00:00:00Z
---

# Missing GoGoQuest reward

A member saying "I finished the quest and got nothing" is a money-path ticket.
Treat it as **R0** once a credit is on the table. The CS procedure, the real
lookup surfaces, and the three outcomes live in
[missing-quest-reward-cs-sop.md](../../docs/missing-quest-reward-cs-sop.md).
Follow that document. Do not summarise it from memory.

## Hard rules

- There is **no** `POST /admin/ledger/adjust`. Do not invent one. Do not
  `updateOne` a wallet or Point row by hand.
- Task v2 credits **points** through the point pipeline with an idempotency
  key. Hand THB for a winner prize is Admin **Create Reward**
  (`POST /withdraw/create-conversion-reward`, `offer_name`
  `reward_conversion_quest`). Those are different assets. Do not mix them.
- Superadmin only for Create Reward and Create Points. Both need a stable
  idempotency key. Create Reward also requires `X-Expected-Admin-Id`.
- Confirm the credit with the founder before any mint. Replay is refused; a
  wrong mint is a second ticket.
- Reply from Admin **Customer inbox**. Do not reply from LINE OA Manager.

## Related

[task-engine](./task-engine.md),
[reconciliation](../ledger/reconciliation.md),
[customer-inbox](../product/customer-inbox.md),
[postback-pipeline](../ledger/postback-pipeline.md).
