# Immutable schema paths hide a $set versus $setOnInsert mutant

- Lesson: On a model whose schema marks paths `immutable: true`, Mongoose moves those paths from `$set` into `$setOnInsert` on an upsert, so an insert-once write mutated from `$setOnInsert` to `$set` sends the same command for them. Only the mutable paths can be overwritten. A contract case that repeats the write must therefore change a mutable field (here `status` and `resolved_at` of the quarantine record), or the mutant survives on both legs. Read the schema's `immutable` flags before writing the repeat.
- Why: On #6403 Part 9b (remainder) the mutant `quarantine-insert-overwrites-a-stored-record` survived on the fake and on real MongoDB: the repeats changed only immutable fields and kept `status: 'pending'`. With a repeat that writes `status: 'dismissed'` and a `resolved_at`, it is killed on both.
- Source: #6403 Part 9b, remainder
