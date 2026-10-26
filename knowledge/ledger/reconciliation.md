---
type: Runbook
title: Reconciliation runbooks
description: Procedures for missing, stuck, or mis-credited conversions.
tags: [audience:internal, ledger, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Reconciliation runbooks

When [postback-pipeline](./postback-pipeline.md) does not end in a credited
wallet, the procedure lives in `docs/`. These are runbooks, not rules — follow
them, do not summarise them from memory.

| Situation | Runbook |
| --- | --- |
| Affiliate mint did not credit | [affiliate-mint-reconciliation.md](../../docs/affiliate-mint-reconciliation.md) |
| Conversions missing after migration | [missing-conversions-migration-runbook.md](../../docs/missing-conversions-migration-runbook.md) |
| Involve Pending stuck past the 4-month window / Jan-May 2026 one-off (#3098) | [involve-conversion-reconciliation-runbook.md](../../docs/involve-conversion-reconciliation-runbook.md) |
| Partner re-read failing or finding no orders, status-based re-read, monthly archive (#3110) | [involve-conversion-reconciliation-runbook.md](../../docs/involve-conversion-reconciliation-runbook.md), [partner-reread-archive-runbook.md](../../docs/partner-reread-archive-runbook.md) |
| Untagged Involve order held `unattributed_manual_link`, member filed a claim (#3103) | [issue-3103-lazada-stuck-conversion-runbook.md](../../docs/issue-3103-lazada-stuck-conversion-runbook.md) |
| Shopee/Trip.com approvals parked as a merchant-order conflict (#3093) | [merchant-order-identity-repair-runbook.md](../../docs/merchant-order-identity-repair-runbook.md) |
| Legacy quest rewards mismatched | [legacy-quest-reward-reconciliation.md](../../docs/legacy-quest-reward-reconciliation.md) |
| Quest task v2 mismatched | [quest-task-v2-reconciliation.md](../../docs/quest-task-v2-reconciliation.md) |
| Member says a GoGoQuest reward is missing | [missing-quest-reward-cs-sop.md](../../docs/missing-quest-reward-cs-sop.md) |
| Approved purchases still without their GGQ points (#3100) | [3100-purchase-points-owed.md](../../docs/runbooks/3100-purchase-points-owed.md) |

## Rule

Money-path corrections are **R0** — irreversible. Read the runbook, confirm the
scope with the founder, and never bulk-write to production collections from an
ad-hoc script.

## Max cap / fee complaints (#998)

If Wallet shows a Max-capped amount for a purchase **before** Max cap was
disclosed on the customer app, that is a formula bug — not a missing postback.
Fix is the disclosure gate in [conversion-net](./conversion-net.md) (read-path),
not rewriting `payout` / conversion docs. Confirm Admin
[fee-structure](../admin/fee-structure.md) `system` percent matches the intended
split (e.g. 30 for 70/30).
