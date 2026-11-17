# Do not rely on `recorded-service-call.ts` for `hint`, `maxTimeMS`, `sort`, or `$readPreference`

- Lesson: Test `hint`, `maxTimeMS`, `sort`, and `$readPreference` directly in dedicated specs instead of relying on `recorded-service-call.ts` replays to catch regressions in those options.
- Why: The recording harness saves only selected command fields, collapses the driver's sort map to `{}`, drops `$readPreference`, and compares ignoring key order (while MongoDB 8.3.7 writes upserted query fields in random order).
- Source: #6608, #6611, #6613
