# Run a swallow-then-rethrow mutant on refused-write rollback tests

- Lesson: Alongside plain swallow mutants, run a swallow-then-rethrow mutant (catch inside the run, rethrow the same error after it) on refused-write rollback tests so rows-and-epoch assertions are proved independently.
- Why: Asserting the caller error `toBe` first stops every plain swallow mutant at that line; only the swallow-then-rethrow mutant reached and failed on the epoch check (`expected 0, received 1`).
- Source: #6784 (6784-3262814-r2)
