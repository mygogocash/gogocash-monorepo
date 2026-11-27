# Classify mutant runs by Jest exit code or success flag, not numFailedTests

- Lesson: Classify Jest mutant results using the process exit code or JSON `success` flag rather than `numFailedTests`, because suite-level `afterAll` failures (such as a dropped step triggering `"No step replayed ..."`) report `numFailedTests: 0` with `success: false`.
- Why: In #6902, mutant S1 was misclassified as `PASS` in the first summary table when only `numFailedTests` was checked.
- Source: #6902 (6902-eba595d.md), 23 Nov 2026
