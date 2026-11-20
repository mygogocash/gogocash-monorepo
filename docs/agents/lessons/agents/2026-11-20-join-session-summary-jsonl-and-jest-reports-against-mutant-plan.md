# Join session summary.jsonl and Jest reports against the mutant plan's expected steps

- Lesson: `quiet node session.mjs` prints `exit 0, 0 failure block(s)` regardless of what mutants did; read each batch's `summary.jsonl` and per-job Jest report and join them in a script against the mutant plan's expected failing step names.
- Why: On #6823, joining the batch `summary.jsonl`, per-job Jest reports, and mutant plan verified every expected step against actual failing titles.
- Source: #6823 (6823-02cfda8)
