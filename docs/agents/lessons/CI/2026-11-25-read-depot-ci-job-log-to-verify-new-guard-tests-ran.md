# Read the Depot job log to verify a new guard's test names actually ran

- Lesson: To prove a guard is wired in CI, read the CI job's own log (`depot ci logs <job id>` from the check run's `details_url`) and confirm the guard's test names appear in it.
- Why: A green check run alone does not show which tests ran inside the job.
- Source: #6991 (`notes/reviews/6991-251f12f.md`)
