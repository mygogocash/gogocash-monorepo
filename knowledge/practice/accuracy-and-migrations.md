---
type: Policy
title: Accuracy and safe migrations
description: Pillar 4 — contract-first types, backward-compatible migrations, real receipts.
tags: [audience:internal, practice, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Accuracy and safe migrations

## Contract-first

Define DTOs and schemas first. Backend and frontend types stay 1:1. Shared
contracts live in `packages/contracts`.

## Safe migrations

**Never perform a destructive schema change on production.** Write
backward-compatible migrations. Production Mongo is Railway `rs0`; a bad write
there is R0 and unrecoverable without the offsite backup.

## No symptom patching

Read the raw stack trace before touching code. Fix root causes upstream. Never
wrap broken code in a silent `try/catch` — handle, rethrow, or log with context.

## Proof required

Every feature or patch needs a verification receipt: a test run, a typecheck, or
a script execution with its output shown.

A receipt must be **real**. A count derived from a naive `grep` that also
matches prose is not a receipt — parse the thing you are actually measuring.

## Related

[reconciliation](../ledger/reconciliation.md) — money-path corrections are R0.
