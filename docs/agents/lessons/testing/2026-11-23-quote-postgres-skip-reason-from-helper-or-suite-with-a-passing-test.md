# Quote Postgres skip reasons from postgresTestSkipReason() or a non-skipped suite

- Lesson: Read a Postgres spec's skip reason from `postgresTestSkipReason()` itself or from a suite that also runs a passing test, because Jest suppresses console output from fully skipped suites.
- Why: In #6878, running the 19 `test:pg` files printed the skip reason once for the Point contract and hid it across all 13 fully skipped suites.
- Source: #6878 (6878-9e3c647.md), 23 Nov 2026
