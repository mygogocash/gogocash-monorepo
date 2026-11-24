# A jest --json report times each file with startTime and endTime

- Lesson: Read a suite's time from a jest `--json` report as `endTime - startTime`: jest 30's `formatTestResult` (@jest/test-result) copies `perfStats.start` and `end` into those fields and leaves `perfStats` out, and a file that threw or was skipped gets one timestamp in both. Test a report reader with that shape, not with jest's internal TestResult.
- Why: The #6768 shard reports read `perfStats` and gave every suite 0 ms on Depot; the passed, failed and skipped counts were right, so only the times were wrong.
- Source: #6768 item 1 step (a), 21 Nov 2026
