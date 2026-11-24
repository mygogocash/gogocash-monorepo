# A guard that compares a tool's exit status with its report needs a fake-tool test

- Lesson: Test a check that a tool's exit status agrees with its report with a fake tool folder whose shim reports the pinned version, then prints a report that disagrees with its exit code, one case per clause of the check: an empty report with exit 3 and with exit 1, and findings with exit 0 and with exit 2.
- Why: Dropping that check in `scripts/lint-postgres-migrations.mjs` (the review's mutant R3) left all 23 linter tests green, because every real Squawk run agrees with itself; the fake-tool test kills R3 and each of its two halves.
- Source: #6845
