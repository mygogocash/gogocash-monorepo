# Compare a shared file's hash against the merge base's blob, not the last verdict

- Lesson: Compare a shared test helper's blob hash against the PR's current merge-base blob rather than against the hash recorded in an earlier review verdict.
- Why: `main` can edit shared helpers between re-checks (`recorded-service-call.ts` changed on `main` in `#7046` between `#6895` rounds `9957544` and `6752301`).
- Source: #6895 (`notes/reviews/6895-6752301-mythos.md`)
