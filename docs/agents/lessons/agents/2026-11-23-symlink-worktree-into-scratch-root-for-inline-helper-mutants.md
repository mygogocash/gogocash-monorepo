# Symlink the worktree into a scratch root to mutate helpers inside a test file

- Lesson: To run mutants against a test file that holds its own helper functions without modifying the worktree, build a scratch root where every entry is a symlink to the worktree except the one mutated file. Commands that call `git ls-files` still work through the linked `.git` file.
- Why: In #6845 re-check 3, 21 mutants of the image guard inside `dependency-hygiene.test.mjs` ran cleanly this way while leaving the worktree untouched.
- Source: #6845 (6845-69ecc06-r4.md), 23 Nov 2026
