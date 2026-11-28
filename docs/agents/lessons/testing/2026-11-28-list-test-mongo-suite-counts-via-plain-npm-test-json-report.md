# Obtain per-suite counts for test:mongo files via plain npm test --json

- Lesson: Since `test:mongo` deletes its Jest report, run plain `npm test -- --no-watchman --json --outputFile=<file>` on the same spec list to collect exact per-suite pending test counts.
- Why: On `#6925`'s re-check, plain Jest reported the skipped MongoDB suites as pending with exact counts (`147 + 23 + 21 + 67 + 3 = 261`), matching the runner's total in each zone.
- Source: #6925 (`notes/reviews/6925-5782c59.md`)
