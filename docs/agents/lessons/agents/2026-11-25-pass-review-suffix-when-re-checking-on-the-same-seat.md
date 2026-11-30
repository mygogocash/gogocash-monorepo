# Pass REVIEW_SUFFIX when launching a PR re-check on the same seat

- Lesson: Pass `REVIEW_SUFFIX=r2` (or `r3`, and so on) in any chain that launches a re-check review of a PR whose earlier review ran on the same seat.
- Why: `prove-review` names the worktree `review-<pr>-<profile8>` and `orca-launch` refuses an already-taken worktree name, which stalled `#7003`'s re-check chain after CI went green.
- Source: #7003 (`notes/lessons-inbox.md`)
