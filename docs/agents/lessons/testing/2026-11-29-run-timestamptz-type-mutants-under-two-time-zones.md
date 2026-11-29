# Run timestamptz type mutants under two time zones

- Lesson: Run `timestamptz` type mutants under both `TZ` values: `to_char(col AT TIME ZONE 'UTC', ...)` reads the same text from a `timestamp` column when the session zone is UTC.
- Why: The `timestamptz`-to-`timestamp` mutant on #7213 died only under `TZ=Asia/Bangkok`.
- Source: #7213 (`notes/reviews/7213-b19a6ef.md`)
