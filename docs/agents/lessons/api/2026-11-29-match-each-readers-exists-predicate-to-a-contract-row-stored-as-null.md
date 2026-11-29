# Match each reader's $exists predicate to a contract row stored as null

- Lesson: For a DDL slice's seeds rule, grep every reader's MongoDB adapter for `$exists` on the table's fields and match each one to a contract row stored as null; sweep every `$exists` predicate on the collection, not only the port contracts.
- Why: #7213 added a marker for the queue's window end but missed the tasks reader's `legacy_special_point_completed_at: { $exists: false }` payout fence. #7223 kept `name NOT NULL` against a nameless row in `lifecycleRows()` and missed a stored-null `name_normalized` decoy behind policy-aggregate's `$exists: false`.
- Source: #7213 (`notes/reviews/7213-b19a6ef.md`); also #7223 (`notes/reviews/7223-4fd0c5f.md`)
