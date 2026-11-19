# Pin an implicit findOne limit with two rows and test sort passed as an option

- Lesson: Pin an implicit `findOne` limit by seeding two matching rows, and write the sort mutant as a `findOne` options argument rather than a chained `.sort()`.
- Why: In `#6796`, the chained `.sort()` mutant failed in CI only from a `TypeError` on a unit stand-in, while the options form passed every CI spec and the MongoDB contract.
- Source: #6796 (6796-3b0e751)
