# An upsert cannot name a path in both $set and $setOnInsert

- Lesson: MongoDB refuses an update that names one path in both `$set` and `$setOnInsert` (code 40, ConflictingUpdateOperators). It checks the operators before it reads the filter, so such an upsert fails on every call, insert or match, and stores nothing. Build `$setOnInsert` as the stored fields minus every key that `$set` names, so it stays right when either side changes, and prove the first insert on real MongoDB: a mocked model accepts the overlap.
- Why: In #6714 the sponsor confirm upsert put `occurred_at`, `received_at`, `billable` and `billable_reason` in both operators, so it never stored a confirm row after it shipped. A unit spec even pinned `billable` inside `$setOnInsert`. Production had 0 confirm rows; the bug was latent only because no sponsor click had happened yet.
- Source: #6714
