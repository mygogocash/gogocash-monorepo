# A listed file may not name a helper isDuplicateKeyError

- Lesson: Before you add a file to `MODULES_BEHIND_THE_LAYER`, run `node scripts/lint-model-injection.mjs --module <file>` and look for `isDuplicateKeyError(`. The lint refuses that name in any listed non-adapter file, even for a local helper that only tests `error instanceof DuplicateKeyError`. Write the `instanceof DuplicateKeyError` test where the helper was called. Do not add a named exception for it: the test reads no store error code.
- Why: The lint matches names, not meanings. It refuses `isDuplicateKeyError` because the older helpers of that name read 11000. In #6403 Part 8r, `daily-checkin.service.ts` had a local helper of that name that only tested `instanceof DuplicateKeyError`. Listing the file failed at the helper's call until the helper was inlined.
- Source: #7411 (#6403 Part 8r; `apps/api/src/daily-checkin/daily-checkin.service.ts`, `scripts/lint-model-injection.mjs`)
