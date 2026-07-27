---
type: Policy
title: Accuracy and safe migrations
description: Pillar 4 — contract-first types, backward-compatible migrations, real receipts.
tags: [audience:internal, practice, money-path]
timestamp: 2026-07-27T00:00:00Z
---

# Accuracy and safe migrations

## Contract-first

Define schemas and interface types first. Backend and frontend data contracts
must stay 1:1 in sync. Shared contracts live in `packages/contracts`.

## Safe database migrations

**Never perform a destructive schema change on production.** Write
backward-compatible migration scripts. Production Mongo is Railway `rs0`; a bad
write there is R0 and unrecoverable without the offsite backup.

## Inspect real logs — no symptom patching

Read raw stack traces before touching code. Fix root causes upstream — never
wrap broken code in silent error suppressions or blind `try/catch` blocks.
Handle, rethrow, or log with context.

## Proof required

Every feature or patch needs a verification receipt — passing tests,
lint/typechecks, or execution output shown.

A receipt must be **real**. A count derived from a naive `grep` that also
matches prose is not a receipt — parse the thing you are actually measuring.

## Related

[reconciliation](../ledger/reconciliation.md) — money-path corrections are R0.
