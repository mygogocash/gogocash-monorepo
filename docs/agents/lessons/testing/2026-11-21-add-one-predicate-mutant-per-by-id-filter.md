# Add one predicate mutant per by-id read and write

- Lesson: Beside the dropped-predicate mutants, add one added-predicate mutant per by-id read and write and per upsert filter, using a clause the codebase really uses on that collection, and check that the store-neutral contract kills it by assertion.
- Why: On #6852, R2, R3, and R4 passed the MongoDB contract (R4 the fake too) and died in CI only by call shape, so the contract's targets were all the same kind of row.
- Source: #6852 (added predicate), 21 Nov 2026
