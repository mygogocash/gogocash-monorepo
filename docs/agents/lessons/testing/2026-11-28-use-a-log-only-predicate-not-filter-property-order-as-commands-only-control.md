# Use a log-only predicate, not filter property order, as a recorded commands-only control

- Lesson: Pick a predicate visible only in the command log (such as a lease holder) as the commands-only control for a recorded spec, never a filter property-order mutant.
- Why: On `#6929`, `recorded-service-call`'s command summary did not record filter property order, so mutant `M25` passed even with the command log kept.
- Source: #6929 (`notes/reviews/6929-a1ce6b4.md`)
