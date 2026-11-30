# Pin legacy eligibility in each quest fence operation

- Lesson: Exercise the production adapter in PR CI and on a replica set. Seed an absent publication status for both the candidate read and the freeze write, commit a separate freeze at the exact start, and isolate conversion evidence for missing, false, and true quarantine values.
- Why: The separate fake stayed green when the adapter counted quarantined rows. The old shared fixtures also let published-only predicates, an exclusive write boundary, and missing-only quarantine checks pass.
- Source: #7299 (fix round 3, M1 and M2)
