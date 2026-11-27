# Use an ancestor-path seen set in the shared recorder and replay all findRelatedTests specs

- Lesson: In the shared recorder's `plain` helper, track visited objects using an ancestor-path set (add, recurse, delete) rather than a global visited set, and prove any recorder edit by replaying every dependent spec found via `jest --listTests --findRelatedTests src/test-support/recorded-service-call.ts`.
- Why: In #6906, a global visited set caused `plain` to turn a repeated ObjectId in `$in: [oid, oid]` into `[oid, null]`, breaking 2 tests in `point/daily-points-cash-half` that PR CI skips.
- Source: #6906 (6906-119d26d.md), 23 Nov 2026
