# A fetched PR head in the shared clone has no merge base

- Lesson: In the shared shallow clone, take the merge base from GitHub compare, then `git merge-tree --write-tree` and `git commit-tree` with both parent SHAs pinned. Do not `git fetch --depth` or `--unshallow` that clone.
- Why: On 12 Nov 2026, taking over #6229 and #6196, `git merge-base origin/main HEAD` printed nothing and `git merge origin/main` refused, because a fetched PR head is a shallow root. Deepening the shared shallow file cuts history for every worktree, and another session's fetch can move `origin/main` between the two git calls.
- Source: #6229
