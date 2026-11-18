# When the brief’s “$setOnInsert → $set” mutant survives the port contract

- Lesson: When the brief’s “$setOnInsert → $set” mutant survives the port contract, still run “drop $setOnInsert” against the command replay spec — upsert insert treats `_id` in `$set` like `$setOnInsert`.
- Why: #6697 M2 survived both contract stores but failed the Part 5 commands spec.
- Source: #6697 ([6697-6251ff5])
