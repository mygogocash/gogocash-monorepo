# A cap that two steps share needs rows past both, or its later use stays unpinned

- Lesson: Before seeding `limit + 1` rows to pin a cap, check whether the same constant also caps an earlier step that feeds the one you target. If it does, size the seed so the earlier step passes `limit` items on even after its own cut (for example, more rows behind each item), or the later cap never sees `limit + 1` and its `+ 1` mutant survives.
- Why: The universal search caps both the claims it traces and the record ids its miss log lists with `CLAIM_ORDER_TRACE_LIMIT` (5). The review's fix ("six claims whose records the key read misses") traces five claims and misses five records, so the log mutant OL4 still survived. Six unkeyed records under one claimant, which every traced claim finds, made the log count six and list five, and OL4 died on step 244 in the normal and the answer-only replay.
- Source: #6402 Part 8 (`universal-search.recorded.mongo.spec.ts`, step 244)
