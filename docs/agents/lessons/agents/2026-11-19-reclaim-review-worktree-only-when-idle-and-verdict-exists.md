# Reclaim a review worktree only when no process has cwd inside it and its verdict exists

- Lesson: Update and test `bin/reclaim-review-worktrees` on a copy before atomic `mv` so a review worktree is reclaimed only when no process has its `cwd` inside it (`lsof -d cwd`) and a verdict file for its PR exists, never by a quiet session log alone.
- Why: Judging a worktree finished from a 10-minute quiet session log caused `orca worktree rm --force` to remove `review-6784r2` while a live Opus re-check was waiting about 12 minutes on a `heavy1` slot.
- Source: #6784, coordinator notes, 18 Nov 2026
