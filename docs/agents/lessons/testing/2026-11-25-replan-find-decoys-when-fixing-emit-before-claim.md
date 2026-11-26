# Re-plan find-predicate decoys when fixing emit-before-claim order

- Lesson: When a `find`-predicate kill only showed up via an award minted before the claim check, re-plan the decoys whenever that emit-before-claim order is fixed and the update guard repeats the predicates.
- Why: Once the order is fixed, the repeated update guard blocks the decoy before any side effect runs, so the `find`-predicate kills fall back to command-log-only (`#6902` `A3`–`A5` at step 35).
- Source: #6902 (`notes/reviews/6902-52447b1.md`)
