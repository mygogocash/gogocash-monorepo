# Join session summary.jsonl and Jest reports against the mutant plan's expected steps

- Lesson: `quiet node session.mjs` prints `exit 0, 0 failure block(s)` whatever the mutants did; read each batch's `summary.jsonl` and per-job Jest report, and join them with the mutant plan in a small script (expected named steps against failing titles).
- Why: On #6823, `quiet` showed `exit 0, 0 failure block(s)` for every mutant batch of the review.
- Source: #6823 (6823-02cfda8). See also [read-jest-summaries-from-quiet-full-log-or-session-summary-json](./2026-11-18-read-jest-summaries-from-quiet-full-log-or-session-summary-json.md).
