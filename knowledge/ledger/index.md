---
type: Index
title: Ledger
description: How a confirmed purchase becomes wallet balance, and how to trace it.
tags: [audience:internal, ledger, money-path]
timestamp: 2026-07-28T00:00:00Z
---

# Ledger

The path from an affiliate network postback to spendable wallet balance, and the
reconciliation runbooks for when it breaks.

Answering "where is my cashback?" means walking
[postback-pipeline](./postback-pipeline.md) in order — do not guess at state.

## Concepts

- [postback-pipeline](./postback-pipeline.md) — Involve postback to wallet, in order
- [conversion-net](./conversion-net.md) — FeeRate.system + Max-cap disclosure gate (F7 / #998)
- [wallet-state](./wallet-state.md) — reading wallet responses without misinterpreting empty
- [reconciliation](./reconciliation.md) — the runbooks for missing or stuck conversions
- [withdraw-method-identity](./withdraw-method-identity.md) — unique payout-method index; audit before apply
- [mycashback-withdraw-gate](./mycashback-withdraw-gate.md) — MCB companion earn-to-unlock floors + GGC-only fee
