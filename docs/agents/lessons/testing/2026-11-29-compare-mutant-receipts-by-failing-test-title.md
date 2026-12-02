# Compare mutant receipts by failing test title

- Lesson: For a schema mutant table, run the API Jest script with PostgreSQL enabled and capture JSON results. Compare the named failing tests and counts per mutant.
- Why: The #7270 review used direct Jest because `test:pg` forwards no reporting flags. The #7261 re-check verified the reported failing tests and counts independently.
- Source: #7261, #7270
