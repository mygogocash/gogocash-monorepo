# Prove both branches of a token vs no-token port method with branch-only mutants

- Lesson: When a port method has separate token-session and no-token branches, prove each branch's predicates with a branch-only mutant that drops a predicate in one branch alone.
- Why: On `#6925`, a token-branch-only `source` drop (`W2d-tx`) met no row differing only in `source` until fix round 2 added one, after which it died only via the second delete's token call.
- Source: #6925 (`notes/reviews/6925-5782c59.md`)
