# A millisecond timestamp is no version: compare the fields you write

- Lesson: A compare-and-set guard that relies on `updatedAt` misses a rival write in the same millisecond, because Mongoose stamps it from the client clock. Compare the value of every field the guarded write sets, and prove the race with a rival stamped in the stored millisecond (`jest.spyOn(mongoose, 'now')`). Recorded steps are write-once: delete only the steps that fail and re-record them, then check that the diff only adds the new filter clauses.
- Why: The legacy conversion update guard compared only `updatedAt`, `conversion_status` and `payout`, so a rival change to `sale_amount` in the same millisecond was written over. With the guard on, 37 recorded ingest steps changed only in the guard's `$expr` clause.
- Source: #7121
