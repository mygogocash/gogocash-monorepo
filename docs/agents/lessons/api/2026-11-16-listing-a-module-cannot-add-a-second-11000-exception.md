# Listing a module cannot add a second 11000 exception

- Lesson: `scripts/lint-model-injection.test.mjs` allows one numeric duplicate-key exception, the Point reversal (`ads/ad-double-reversal.ts`, `#6403`). When a Part lists a module whose service still has `code === 11000`, move that literal into a `*.mongo.adapter.ts` and exception the remaining `isDuplicateKeyError(err)` call. Do not add a second `11000` exception.
- Why: #6401 Part 3 lists `ops-alert` while `OpsAlertService` still turns a duplicate ledger insert into `skipped_duplicate`. A second `11000` exception fails that test. The helper moved into `scheduler-health.mongo.adapter.ts`, and the service call stays an exception until Part 4.
- Source: #6401 Part 3
