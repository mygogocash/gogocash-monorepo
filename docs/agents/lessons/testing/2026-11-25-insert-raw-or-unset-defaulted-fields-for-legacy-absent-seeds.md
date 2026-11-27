# Use raw insertOne or $unset to seed legacy rows lacking a schema default

- Lesson: When seeding a legacy row that must lack a schema-defaulted field, use a raw insert (`collection.insertOne`) or `$unset` after `Model.create`, and verify the recorded row shows the field absent.
- Why: `Model.create` applies schema defaults — `#6895` step 30's row received `source: 'involve'`, so mutant `B29` (dropping `null` from `$in`) changed only the recorded command.
- Source: #6895 (`notes/reviews/6895-e734da2.md`)
