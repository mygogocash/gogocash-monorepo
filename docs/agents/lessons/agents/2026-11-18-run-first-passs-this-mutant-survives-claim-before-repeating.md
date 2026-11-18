# Run a first pass's "this mutant survives" claim before repeating it

- Lesson: Run a first pass's "this mutant survives" claim before repeating it.
- Why: The #6736 first pass said removing readRecord's ROLLBACK survives, but 22 PR tests kill it because every apply reads the record before its files.
- Source: #6736 ([6736-35115e9])
