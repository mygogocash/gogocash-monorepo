# Replay an untouched-spec real-MongoDB shard failure on the head before blaming the PR

- Lesson: When a PR's real-MongoDB shard fails on a spec the PR did not touch, read the failing test from the shard's log (`depot ci logs <job id>`, using the job id from the check run's details URL) and replay that spec on the head before blaming the PR or rerunning CI.
- Why: On #6968 (`de01f5f`), shard 7 failed `auth-provider-availability` step 07 on swapped row order while `main` was green and the spec passed 3 of 3 on the head.
- Source: #6968 (`notes/reviews/6968-de01f5f.md`)
