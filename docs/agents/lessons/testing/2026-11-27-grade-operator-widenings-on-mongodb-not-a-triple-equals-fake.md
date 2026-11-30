# Grade operator widening mutants on MongoDB rather than a === fake contract store

- Lesson: Grade filter operator mutants (`$ne`, `$in`) on MongoDB rather than trusting a fake contract store that compares filter values with `===`.
- Why: On #6910 (F1), a fake store comparing with `===` "killed" operator widening mutants by matching nothing (2 fake failures, 0 MongoDB failures, 0 recorded answer changes).
- Source: #6910 (`notes/reviews/6910-062f1c9.md`)
