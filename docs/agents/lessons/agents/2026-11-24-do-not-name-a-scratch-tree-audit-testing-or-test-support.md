# Never name a scratch tree audit, testing or test-support when running inventories

- Lesson: Never place a scratch checkout under a path containing `audit`, `testing` or `test-support` when regenerating migration inventories; read the generator's summary line before diffing.
- Why: `productionFiles` (`apps/api/src/audit/mongo-feature-inventory.ts`) excludes every absolute path containing those folder names, so running in `<scratch>/audit` prints `call sites: 0 model calls`, writes empty rows and exits 0.
- Source: #6961 (`notes/reviews/6961-4dc061e.md`)
