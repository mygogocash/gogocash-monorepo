# A compound sparse unique index includes a row when either field is present

- Lesson: A MongoDB compound sparse unique index indexes a document when any of its fields is present. The PostgreSQL twin is `CREATE UNIQUE INDEX <name> ON <table> (<columns>) NULLS NOT DISTINCT WHERE <col> IS NOT NULL OR <col> IS NOT NULL`. `AND` leaves a row that stores only one of the fields outside the index, so two of those rows no longer collide. Two rows that store neither field stay outside the index. `NULLS NOT DISTINCT` is what makes the shared field collide when the other field is null.
- Why: `revision_of_1_revision_number_1` on `quests` is sparse on both fields. A single-column sparse key's `WHERE col IS NOT NULL` does not need `NULLS NOT DISTINCT` to keep two missing values apart, because those rows are not in the index. The compound key does: two rows that share `revision_of` and omit `revision_number` are in the index, and MongoDB refuses the second.
- Source: #6418
