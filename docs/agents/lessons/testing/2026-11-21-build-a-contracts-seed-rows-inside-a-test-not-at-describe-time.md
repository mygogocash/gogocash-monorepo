# Build a contract's seed rows inside a test, never at describe time

- Lesson: A store-neutral contract gets its harness in `beforeEach`, so any row, id list or criteria built from the harness (`h.idOf`, `h.idAt`) must be a function called inside a test or a hook. A `const members = [1, 2].map(member)` in the `describe` body runs before `beforeEach` and fails the whole suite before any test runs, which also hides the red run you meant to record.
- Why: On #6402 Part 22b the first red run of the subscriptions contract printed `TypeError: Cannot read properties of undefined (reading 'idOf')` and `Tests: 0 total`. With the seed lists and the criteria as functions, the red run gave 102 behaviour failures of 103 (92 `NOT_IMPLEMENTED` and 10 assertions).
- Source: #6402 Part 22b
