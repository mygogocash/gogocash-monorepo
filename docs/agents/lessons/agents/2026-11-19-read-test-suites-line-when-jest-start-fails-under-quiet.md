# Read the Test Suites line from quiet logs because failed Jest start can print exit 0

- Lesson: Run `npm test -w gogocash-api` instead of bare `npx jest`, and verify the `Test Suites:` line in the `quiet` log rather than trusting `quiet` exit status.
- Why: `quiet` printed `exit 0` even when bare `npx jest` failed to boot with `ERR_REQUIRE_ESM`.
- Source: #6809 (6809-6855873). See also [read-jest-summaries-from-quiet-full-log-or-session-summary-json](./2026-11-18-read-jest-summaries-from-quiet-full-log-or-session-summary-json.md) and [run-api-jest-with-npm-test](../api/2026-11-12-run-api-jest-with-npm-test.md).
