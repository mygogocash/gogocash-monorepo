# Seed an exact-now boundary row in contracts for time-guarded writes

- Lesson: Include a row whose timestamp equals `now` in a port contract for a time-guarded write whenever the recorded steps pin that boundary (`at now`).
- Why: Without an exact-`now` row on #6931, `$gt: now` mutated to `$gte: now` (P1) passed both contract legs and failed only recorded step 122.
- Source: #6931 (`notes/reviews/6931-5207c66.md`)
