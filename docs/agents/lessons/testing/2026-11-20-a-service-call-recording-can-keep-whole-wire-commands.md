# A service-call recording can keep whole wire commands with the route kit's command log

- Lesson: `recordedServiceCalls` takes any effect source, so a service with no route can record its driver commands with `commandLog` from `admin/member-activity/testing/recorded-effects.ts` (import it, never copy it) instead of `mongoCommandLog`. Each command is then its whole wire text, so the replay compares key order, `limit`, `singleBatch`, `hint` and `maxTimeMS` byte for byte, and `storeFailures` from the same file fails a read when it runs.
- Why: `mongoCommandLog` keeps only the filter, limit, sort and projection, and `toStrictEqual` ignores key order (lesson `2026-11-16-recorded-service-harness-ignores-sort-hint-and-maxtimems.md`). The closed-beta invite recordings show `findOne` as `"limit":1,"singleBatch":true`, which the summary would drop, and their anchor, case and escape mutants each die on the named step.
- Source: #6402 Part 8 (`admin/closed-beta-invite.recorded.mongo.spec.ts`)
