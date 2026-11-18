# Pin an aggregation port's row keys

- Lesson: Pin an aggregation port's row keys, nested _id keys included, with expectExactPortRow, not only expectPlainRow.
- Why: On #6777 a roll-up row with an extra field (mutant R5) passed the fake and MongoDB contracts; only the local recorded spec, which CI skips, caught it.
- Source: #6777 ([6777-6ef6a1f])
