# Validate that every mutant anchor matches once before applying a batch's first edit

- Lesson: Assert that every mutant's anchor occurs exactly once in its target file before applying the first mutant of a batch, rather than checking per mutant mid-run.
- Why: Checking per mutant stopped a `#6906` batch at `X3` because `firebaseLoginClauses(firebaseUid),` matched twice in `user.service.ts`.
- Source: #6906 (`notes/reviews/6906-e11cf93.md`)
