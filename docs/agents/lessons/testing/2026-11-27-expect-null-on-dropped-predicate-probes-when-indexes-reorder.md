# Expect null on dropped-predicate probes rather than a specific decoy when indexes reorder

- Lesson: On MongoDB, assert that a single-predicate probe returns `null` (or leaves the row unchanged) rather than expecting a specific decoy row when the query planner may walk an index.
- Why: On #6931 M16, the `9.9` probe cancelled `id(10)` on MongoDB and `id(3)` on the stand-in rather than the decoy predicted by natural insertion order.
- Source: #6931 (`notes/reviews/6931-844068c.md`)
