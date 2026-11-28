# Run a unit-pinned mutant against the contract before deleting the unit pin in a move PR

- Lesson: Whenever a move PR removes a unit-spec pin under the claim that "the contract pins this", run that mutant against the contract first to confirm an answer kill.
- Why: #6931 deleted `main`'s fail-open readiness `slug` pin while the contract initially passed without `slug` (M10).
- Source: #6931 (`notes/reviews/6931-bbb2f67.md`)
