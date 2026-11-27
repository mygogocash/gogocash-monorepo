# Every port delete needs a target and a decoy per predicate; every upsert a matched row

- Lesson: In a port contract, store one decoy per predicate before the target row of each delete, store a matched row for each upsert (one lacking an `$setOnInsert` field among them), write each optional field once, and run each method once with a transaction token and once without; a read in a transaction must see the row the same transaction wrote.
- Why: #6925's terms delete stored no target, so a delete that deleted nothing passed on the stand-in (FK2) and a filter without `version` passed on MongoDB (W2). No transition carried a referrer (W15), no matched row was stored (W12, W13), and the token branches ran only in the rollback test (R2, S5, U1, S6).
- Source: #6925
