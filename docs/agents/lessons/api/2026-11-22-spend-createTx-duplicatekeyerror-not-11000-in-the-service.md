---
type: Lesson
title: spend createTx — DuplicateKeyError in the adapter, not 11000 in SpendService
description: After moving SpendService behind SpendPort, fingerprint clashes must surface as DuplicateKeyError from MongoSpendAdapter.createTx so lint-model-injection does not flag SpendService.
tags: [audience:internal, api, testing]
timestamp: 2026-11-22T00:00:00Z
---

# spend createTx — DuplicateKeyError in the adapter, not 11000 in the service

Why: `scripts/lint-model-injection.mjs` refuses code `11000` in a service behind the layer. `addTx` still treats a fingerprint clash as a duplicate answer, so `MongoSpendAdapter.createTx` maps Mongo duplicate-key to `DuplicateKeyError` and `SpendService` catches that class only.

Source: #6404 Part 3 (`spend.mongo.adapter.ts`, `spend.service.ts`).