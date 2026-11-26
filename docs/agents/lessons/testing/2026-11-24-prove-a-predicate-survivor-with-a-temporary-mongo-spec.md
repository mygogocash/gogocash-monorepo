# Prove a surviving predicate mutant is non-equivalent with a temporary Mongo probe

- Lesson: Before reporting a surviving predicate mutant as a finding, prove it is non-equivalent with a temporary `*.mongo.spec.ts` under `apps/api/src` (decoy stored first), run alone via `test:mongo`, then delete it by literal path.
- Why: On #6978, five surviving predicate mutants each failed a 5-case temporary probe that passed on the PR head.
- Source: #6978 (`notes/reviews/6978-cef67d1.md`)
