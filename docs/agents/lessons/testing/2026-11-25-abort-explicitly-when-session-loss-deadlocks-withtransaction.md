# Use explicit start and abort when a lost session deadlocks inside withTransaction

- Lesson: Use an explicit transaction start and abort in a recorded step testing a write that loses its session inside `withTransaction` for a fast, deterministic failure.
- Why: A write that loses its session inside `withTransaction` blocks behind the transaction's own write until `mongod`'s 60 s `transactionLifetimeLimitSeconds` aborts it (`#6895` `A22b` took 76 s and `A23` took 90 s).
- Source: #6895 (`notes/reviews/6895-e734da2.md`)
