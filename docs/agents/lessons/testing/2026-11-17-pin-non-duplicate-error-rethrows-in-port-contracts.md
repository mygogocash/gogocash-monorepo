# Pin both duplicate and non-duplicate error rethrows in port contracts

- Lesson: A port adapter's `catch` has two clauses (a duplicate becomes a poisoned `DuplicateKeyError`, while any other error is rethrown unchanged); pin both in the store-neutral contract with a "not a duplicate" error case.
- Why: In `#6647`, a mutant that turned every store error into `duplicateIn` passed the entire contract and died only in a MongoDB recording, which a Postgres adapter never runs.
- Source: #6647
