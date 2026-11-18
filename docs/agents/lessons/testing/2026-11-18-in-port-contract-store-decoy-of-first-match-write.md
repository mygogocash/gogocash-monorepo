# In a port contract

- Lesson: In a port contract, store the decoy of a first-match write (`findOneAndUpdate`, `updateOne`) before the wanted row, and give rows ObjectIds that contradict the primary sort key's order; prove both with a "drop the filter" and a "drop the primary sort key" mutant.
- Why: #6778's codemod-generated contract passed with `tested_at` dropped from the sort (the newer rows held the higher ids) and its `_id` decoy test passed with the `_id` filter dropped (the target was stored first), so both were pinned only by the Mongo-only recorded spec.
- Source: #6778 ([6778-88fc47b])
