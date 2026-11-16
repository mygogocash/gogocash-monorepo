# Keep the shared `node_modules` donor outside delegate worktrees

- Lesson: Store the shared `node_modules` donor in a stable location under the user cache (never inside a delegate worktree), cloned with `cp -c -R` from a worktree installed with the current lockfile, and refresh it when the lockfile changes.
- Why: T3 deleted a finished delegate worktree that briefs were using as the `node_modules` donor.
- Source: #6655 (this PR), 16 Nov
