# Run clone-shared-paths.sh over equal-lockfile worktrees until install checks pass

- Lesson: In a reviewer worktree with no `node_modules`, run `ORCA_ROOT_PATH=<candidate> ORCA_WORKTREE_PATH=<own> bash scripts/orca/clone-shared-paths.sh` across equal-lockfile worktrees until one passes its install check.
- Why: On #6975, the `nm-donor` and 5 of 6 build worktrees still carried stale `effect` 3.20.0 and were refused before `review-6940-a990455f` passed.
- Source: #6975 (`notes/reviews/6975-c99b1d4.md`)
