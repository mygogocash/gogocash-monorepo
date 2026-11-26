# A find sort on the command monitor is a Map

- Lesson: When a recording reads `command.sort` from the MongoDB driver's command event, treat a `Map` as the sort. `Object.keys` or `Object.entries` on that Map is empty, so the recorded sort becomes `{}` and a sort change no longer fails the replay. The shared `summarizeMongoCommand` in `apps/api/src/test-support/recorded-service-call.ts` still records every driver sort through `plain()`, which walks `Object.entries`, so a spec that needs its sort pinned reads it itself (the #6901 spec's `commandLog` does) until that helper is fixed and the affected folders are re-recorded in a ticket of their own.
- Why: The customer quest find sorts by `start_date`. A serializer that walked enumerable keys recorded `{}` where the sort was `{start_date: 1}`.
- Source: #6403, #6901
