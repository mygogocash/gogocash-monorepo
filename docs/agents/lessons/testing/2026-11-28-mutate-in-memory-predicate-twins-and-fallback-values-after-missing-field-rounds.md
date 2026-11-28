# Mutate in-memory predicate twins and fallback values after a missing-field round

- Lesson: After a missing-field round, mutate both the in-memory twin of each query predicate (`!== true` to `=== false`) and the value-side fallback helper (such as dropping `?? ''`), and verify each dies only at the raw-row steps.
- Why: Having those mutants fail only on the raw-row steps proves the seeded missing-field rows pin the read path as well as the query filter (`#6895` `OWN1`–`OWN4` failed steps 72, 74, and 75 alone).
- Source: #6895 (`notes/reviews/6895-6752301-mythos.md`)
