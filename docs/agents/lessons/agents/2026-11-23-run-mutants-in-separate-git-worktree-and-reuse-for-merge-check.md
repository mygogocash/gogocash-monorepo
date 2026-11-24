# Run mutants in a separate git worktree and reuse it for scratch merge checks

- Lesson: Run mutation sweeps in a separate `git worktree` (with `cp -c -R node_modules`) while the primary tree runs long suites, then reuse that worktree for a scratch merge check via `git merge-tree --write-tree`, `git commit-tree`, and `git worktree add`.
- Why: On the #6936 review, 22 mutant runs, the three-time-zone replay, and the DI sweep ran in parallel without swapping files under a running chain.
- Source: #6936 (6936-6c9de84.md), 23 Nov 2026
