# Check each length or enum CHECK against writes that skip Mongoose validators

- Lesson: In a DDL slice, check each length or enum CHECK against the writes that skip validators (`updateOne` and `bulkWrite` without `runValidators`, `$setOnInsert` upserts), not only against `create`.
- Why: The #7215 length CHECKs refuse partner text that the managed sync stores today.
- Source: #7215 (`notes/reviews/7215-a9e18bd.md`)
