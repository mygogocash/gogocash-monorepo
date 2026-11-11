# Narrow a contracts result with `=== false` in the API, and typecheck: the jest run does not

- Lesson: In `apps/api`, which compiles with `strict: false`, narrow a `{ ok: true } | { ok: false; reason }` answer from `@gogocash/contracts` (`checkProblemReportScreenshot`) with `result.ok === false`, never `!result.ok`, and run `npm run typecheck -w gogocash-api` after touching a contract function the API calls, since the swc-based jest run never type-checks.
- Why: `if (!checked.ok) { checked.reason }` read fine to the strict admin and left `reason` a TS2339 error in the API's non-strict program, while every API spec for the route was green.
- Source: #5710 (E4)
