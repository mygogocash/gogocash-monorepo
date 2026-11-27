# Run mutation loops with CI unset and CI=1 for !process.env.CI guards

- Lesson: Run mutation loops twice — once with `CI` unset and once with `CI=1` — and read survivors per mode whenever mutated code is gated by `!process.env.CI`.
- Why: A guard behind `!process.env.CI` is equivalent when `CI` is set, so a mutation job on a CI runner reports those mutants as survivors.
- Source: #7003 (`notes/reviews/7003-2e3bb07.md`)
