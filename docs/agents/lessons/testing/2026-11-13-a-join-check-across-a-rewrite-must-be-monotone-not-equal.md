# A join check across a rewrite must be monotone, not equal: a rerun that repairs a half-done state changes the counts

- Lesson: When a migration can run again over a half-done state, assert that the join lost no match and gained no id, not that its counts are unchanged. Repairing a buyer merges a plain id with its hash, so the number of distinct ids falls and the number matched can rise. Keep a fault test that must still fail the check (conversions hashed with another key).
- Why: In #2229 the first version compared the join counts before and after for equality. The first real-server run of a rerun that fixed a late conversion reported the repair itself as a broken join. The monotone rule passes the repair and still fails the wrong-key fault.
- Source: #2229 (`migrate-mycashback-buyer-id-hash.ts`)
