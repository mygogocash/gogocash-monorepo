# Run e2e specs through test:mongo on macOS instead of test:e2e

- Lesson: Run API e2e specs on macOS through `npm run test:mongo -w gogocash-api -- test/<file>.e2e-spec.ts` (its RAM-disk replica set) rather than `npm run test:e2e`, which skips every test when `MONGO_REPLICA_SET` is unset.
- Why: On #6925, `test:e2e` skipped silently while running the e2e suite via `test:mongo` caught 2 of 21 failures caused by a hex-string `_id` on Mixed paths.
- Source: #6925 (`notes/lessons-inbox.md`)
