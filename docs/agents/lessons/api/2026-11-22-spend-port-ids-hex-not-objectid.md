---
type: Lesson
title: SpendPort rows — ids as hex strings, ObjectId only in MongoSpendAdapter
description: Store-neutral SpendPort and SpendMissedCashbackOfferPort types and return values must not carry mongoose Types.ObjectId; adapters map hex ↔ ObjectId at the Mongo edge and assertSpendPortPlainIds guards contract tests.
tags: [audience:internal, api, testing]
timestamp: 2026-11-22T00:00:00Z
---

# SpendPort rows — ids as hex strings, ObjectId only in MongoSpendAdapter

Why: Part 3 ports stay store-neutral. If `SpendTxRow._id` is `Types.ObjectId`, fakes and recordings drift from production JSON and contract tests cannot catch adapter leaks.

Do: declare every port id as `string` (24-char hex). `MongoSpendAdapter` and `spend.mapping.ts` convert on read/write. Fakes and in-memory harnesses never store ObjectId on rows returned from port methods.

Guard: `assertSpendPortPlainIds` in the shared contract plus the mutant test that expects a throw when a row still contains `ObjectId`.

Source: #6404 Part 3 fix round 1 (`spend.port.ts`, `spend.mapping.ts`, `spend.port.contract.ts`).