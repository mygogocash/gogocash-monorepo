# Check git core.worktree first when status lists changes you did not make

- Lesson: When `git status` shows changes you did not make, inspect `git config --show-origin --get-all core.worktree` and `git rev-parse --show-toplevel` before touching any file.
- Why: A spec running `git init` with `GIT_DIR` exported wrote `core.worktree` into the shared `.git/config` on 24 Nov (06:57 to 07:00), redirecting every worktree's git commands into another folder.
- Source: #6986 (`notes/reviews/6986-fcf6337.md`)
