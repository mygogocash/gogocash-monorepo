---
type: Runbook
title: Withdraw-method identity index
description: Unique (user_id, account_no) payout-method index — audit before apply; autoIndex is off on purpose.
tags: [audience:internal, ledger, money-path]
timestamp: 2026-07-28T00:00:00Z
---

# Withdraw-method identity index

Payout methods are identified by `(user_id, account_no)`. The schema declares a
unique compound index (`uniq_withdraw_method_user_account_no`), but
`autoIndex: false` on `WithdrawMethod` so an API deploy can **never** race an
unaudited production index build over duplicate rows.

## Intent

- Enforce one bank account number per member at the database layer.
- Duplicate creates must surface as HTTP **409** `WITHDRAW_METHOD_DUPLICATE`,
  including under concurrent inserts (Mongo `11000`).
- Index creation is an **explicit, audited migration** — not a side effect of
  boot.

## Contract (source of truth)

`WITHDRAW_METHOD_IDENTITY_INDEX` in
`apps/api/src/withdraw/schemas/withdrawMethod.schema.ts`:

| Field | Value |
| --- | --- |
| Collection | `withdrawmethods` |
| Name | `uniq_withdraw_method_user_account_no` |
| Key | `{ user_id: 1, account_no: 1 }` |
| Partial filter | `user_id` objectId + non-empty string `account_no` |

Migration logic lives in
`apps/api/src/withdraw/withdraw-method-index.migration.ts` and the CLI
`npm run migrate:withdraw-method-identity-index -w gogocash-api`.

## Operator flow (summary)

Full commands and acceptance checks:
[`docs/withdraw-method-identity-index.md`](../../docs/withdraw-method-identity-index.md).

1. **Prove locally** — real-Mongo concurrency test
   (`withdraw-method-index.mongo.integration.spec.ts`).
2. **Dry-run audit** (default) — value-free JSON report; stop if `conflicts`
   is non-empty. The command never picks a winner or deletes data.
3. **Apply** only with `--apply`, `--confirm-audit-reviewed`, and
   `--confirm-target=` matching the dry-run target string.
4. **Accept** — second identical create → 409; concurrent creates → one
   success + one sanitized 409.

## Pitfalls

- Do **not** re-enable `autoIndex` to "just get the index up" — that skips the
  duplicate audit and can fail mid-deploy or leave production inconsistent.
- Do **not** drop the unique index during an incident unless finance approves
  re-opening duplicate writes under a separate change plan.
- Application rollback is independent of the index; leaving the index in place
  after a code rollback is usually safer than removing it.

## Related

[wallet-state](./wallet-state.md),
[fee-structure](../admin/fee-structure.md),
[accuracy-and-migrations](../practice/accuracy-and-migrations.md)
