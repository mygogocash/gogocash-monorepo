# Generate CHECK mutants by branch

- Lesson: Generate SQL mutation cases from complete CHECK expressions and their CASE branches. Compare schema-spec survivors against the drift snapshot.
- Why: The #7222 re-check ran 309 mutants and isolated 29 that only the snapshot killed.
- Source: #7222
