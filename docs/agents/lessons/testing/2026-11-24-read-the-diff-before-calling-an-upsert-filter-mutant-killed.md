# Read the diff before calling an upsert-filter mutant killed and use $gte for dedupe

- Lesson: Read the recorded diff before calling an upsert-filter mutant killed, and write dedupe-filter mutants with a non-equality predicate (`$gte`) rather than a seeded equality value.
- Why: On #6970, mutant C42 failed steps 18b and 27 solely because a seeded equality field reordered the upserted row and changed `changedRowsIn` order, while C42b (`$gte`) passed every answer and row.
- Source: #6970 (`notes/reviews/6970-72d2082.md`)
