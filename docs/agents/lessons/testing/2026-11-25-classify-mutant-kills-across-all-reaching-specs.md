# Classify mutant kills across every reaching spec, including unit stand-in specs

- Lesson: Classify a mutant's kill across every spec that reaches the code — including unit specs over filter-evaluating stand-ins — not only the recorded suite.
- Why: On `#6897`, `ML26` (`M01`) read as command-only in `#6893`'s recorded sessions, yet `mint-ledger-retention.service.spec.ts:449` (a CI-run test) kills it on the row's value.
- Source: #6897, #6893 (`notes/reviews/6897-edb9119.md`)
