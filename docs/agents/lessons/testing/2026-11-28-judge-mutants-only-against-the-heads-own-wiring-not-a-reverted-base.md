# Judge mutants only against the head's own wiring, not on top of another revert

- Lesson: Run and judge each mutant only against the PR head's own wiring; do not count a failure measured on top of another reverted file or provider.
- Why: On `#6929`'s re-check, `fromModels` returning `{}` was reported killed under reverted providers, yet on the actual head it passed all 353 unit and 210 MongoDB tests.
- Source: #6929 (`notes/reviews/6929-e41f6ea.md`)
