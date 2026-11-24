# Restore an in-place mutant with an exit trap before the run

- Lesson: Mutate a tracked spec in place only from a script that saves the bytes first, restores them in an EXIT trap set before the run, plus `trap 'exit 143' INT TERM HUP`, and afterwards prints `git hash-object` equal to `git rev-parse HEAD:<path>` and an empty `git status --porcelain`.
- Why: On #6826 the drop-toBSON mutant ran in the review worktree and was restored byte for byte, proven in the run's own output.
- Source: #6826 (in-place mutant), 21 Nov 2026
