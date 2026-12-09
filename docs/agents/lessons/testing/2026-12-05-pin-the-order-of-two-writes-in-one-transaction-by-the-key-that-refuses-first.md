# Pin the order of two writes in one transaction by the key that refuses first

- Lesson: When a port method writes two rows in the caller's transaction and each row has its own unique index, an abort hides which write ran first: both orders leave nothing behind. Store a row that takes both keys, run the method again, and assert which key the refusal names (`keyValue` on MongoDB's E11000; the stand-in derives its unique keys from the real schema's `schema.indexes()` and reports the same `keyValue`). A mutant that swaps the two writes is then refused on the other key and fails on both legs.
- Why: In #6403 Part 7b-2 the legacy canary seed writes a score event, then a score state, in the operator's apply transaction. The duplicate-event and duplicate-state cases each pass in either order; only the case with both keys taken kills the swapped-order mutant.
- Source: #6403 Part 7b-2, PR B
