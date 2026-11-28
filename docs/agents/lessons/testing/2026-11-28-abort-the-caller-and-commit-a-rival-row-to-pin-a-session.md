# Abort the caller and commit a rival row to pin a session

- Lesson: When a recorded service runs inside a caller's transaction or session, add one step that aborts the caller after the call (writes) and one that commits a rival row after the transaction's first read (reads), and run every mutant twice, with and without `effects.commands`.
- Why: Dropping `{ session }` from the freeze write and from the five edit reads changed nothing in 53 steps and died only on the `inTransaction` flag. The abort leaves the quest unfrozen only when the write shares the caller's transaction, and the rival commit leaves every `has_*` false only when each read uses that snapshot.
- Source: #6403 Part 3 (local slice, no pull request yet)
