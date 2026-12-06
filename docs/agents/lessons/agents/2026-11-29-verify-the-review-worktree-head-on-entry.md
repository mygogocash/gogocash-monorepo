# Verify the review worktree head on entry

- Lesson: At launch, compare `git rev-parse HEAD` with the PR head in the brief before collecting evidence.
- Why: The #7222 worktree opened on main while the brief specified the review commit.
- Source: #7222
