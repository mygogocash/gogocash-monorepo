# One model-injection exception excuses one call

- Lesson: `scripts/lint-model-injection.mjs` matches an exception to one call site and then marks that exception used. A file that calls `mongoSessionOf(tx)` three times needs three exception entries with the same file and the same call text. A second and third call stay findings, and an extra entry is an unused exception.
- Why: Flash Sale create, update and delete each pass `mongoSessionOf(tx)` to `appendRequired`. One exception left the update and the delete as findings (`flash-sale-admin.service.ts` lines of the second and third calls). Copying the exception once per call made `node --test scripts/lint-model-injection.test.mjs` pass, and deleting any one of the three made it fail again.
- Source: PR #6923 (#6396 Part 6, `scripts/lint-model-injection.mjs`)
