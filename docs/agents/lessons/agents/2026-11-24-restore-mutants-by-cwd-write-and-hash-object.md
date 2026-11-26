# Restore mutants with a cwd-relative write and verify with git hash-object

- Lesson: Restore an in-place mutant from its saved bytes using a cwd-relative file write and verify restoration with `git hash-object <file>` against `git rev-parse HEAD:<file>`, rather than `git checkout -- <file>`.
- Why: If another session redirects `core.worktree` in shared `.git/config`, `git checkout -- <file>` writes into that redirected folder instead of the current worktree.
- Source: #6986 (`notes/reviews/6986-fcf6337.md`)
