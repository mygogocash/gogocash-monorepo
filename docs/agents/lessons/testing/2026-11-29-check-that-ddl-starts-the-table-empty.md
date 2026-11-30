# Check that DDL starts the table empty

- Lesson: Assert the new table is empty immediately after applying migrations and before the first fixture TRUNCATE.
- Why: Appended seed rows survived the #7253 and #7280 schema specs and their migration checks.
- Source: #7253, #7280
