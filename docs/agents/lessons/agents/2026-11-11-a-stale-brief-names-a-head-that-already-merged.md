# A stale brief names a head that already merged

- Lesson: Read `gh pr view` and `git log origin/main` for the ticket before following a brief. Re-run the gates on the fix commit, not only on the slice commit the brief recorded.
- Why: The #5796 brief went stale twice. It still said to start with slice 1 after that slice had merged. A review-fix brief named a PR head and a worktree, then a second author's fix commit landed, the PR merged while the executor was stalled, and the worktree was gone.
- Source: #5796
