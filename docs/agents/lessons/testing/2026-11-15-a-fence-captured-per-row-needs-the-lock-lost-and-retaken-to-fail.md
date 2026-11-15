# A fence captured per row passes a plain takeover test: lose and retake the lock between rows

- Lesson: In a job's write-fence takeover spec, also make the old owner take the lock back between two rows (`takeOver()`, `expire()`, then the first owner's `tryAcquire()`, counter 3), and assert the run still stops. Count the rows the loop reached (sessions opened, reservations read in a transaction), not fence commands: a refused row can take two attempts.
- Why: After a plain takeover the first owner's in-memory lock still answers counter 1, so a fence captured per row is the same stale fence and the "captured once" mutant survives. A takeover that commits just before the next transaction can land after its snapshot, so the fence write conflicts, `withTransaction` retries, and the retry is refused: two fence commands for one refused row.
- Source: #6358 Part 2 C (`stuck-reservation-autoclear.takeover.mongo.spec.ts`, mutant M4)
