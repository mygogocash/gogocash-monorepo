# Check mergeable_state before waiting on CI for a new PR head

- Lesson: Before arming a CI waiter (`bin/wait-ci`) on a new head, read the PR's `mergeable_state`; if it is `dirty` (conflicting with `main`), run an update round first instead of waiting.
- Why: GitHub does not build `refs/pull/<n>/merge` when a PR conflicts with `main`, and Depot CI tests that merge ref, so `bin/wait-ci` waited 43 minutes on `#6895`'s fix head for a run that could never start.
- Source: #6895 (`notes/lessons-inbox.md`)
