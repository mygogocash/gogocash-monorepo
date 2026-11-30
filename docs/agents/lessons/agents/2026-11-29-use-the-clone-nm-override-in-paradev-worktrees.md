# Use the clone-nm override in Paradev worktrees

- Lesson: For a Paradev worktree, use `CLONE_NM_ANYWHERE=1 ~/gogocash-pipeline/bin/clone-nm` while the script's default path guard is limited to Orca.
- Why: The override completed the clone and copy-on-write check during #7124 review.
- Source: #7124
