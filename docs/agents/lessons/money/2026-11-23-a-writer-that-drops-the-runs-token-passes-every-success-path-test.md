# A writer that drops the run's token passes every success-path test: fail the run after the writer

- Lesson: To prove a money writer writes through the token of the run that wraps it, run it under a transaction port that wraps the real one and throws after `fn` resolved, then compare every collection the run touches (rows, revision, epoch) before and after. A writer that passes `null` (or no session) commits outside the run and leaves its row behind while the rest rolls back; a success-path test cannot see it, because the run commits right after the write.
- Why: The controller mutant `(tx) => this.policy.upsert(dto, null)` passed the enforced create, the recorded routes and the duplicate test; only the throw-after-the-writer test failed (a committed policy row, with the revision and the epoch rolled back), beside the controller unit pin.
- Source: #6462 Part 11 (`apps/api/src/policy/policy.service.mongo.spec.ts`), 23 Nov 2026
