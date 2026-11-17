# Confirm caller duplicate tests hit E11000 by running the removed-fix mutant

- Lesson: To prove a caller-level duplicate test reaches the error path it names rather than an earlier 409 or retried write conflict, run the "fix removed" mutant on real MongoDB and read Jest's `Received constructor`.
- Why: For `#6664`'s brand-grouping Apply test, removing the rethrow printed `Expected constructor: ConflictException` / `Received constructor: DuplicateKeyError`, proving the slug row committed before the snapshot and `create` hit a real `E11000`.
- Source: #6664 round 2
