# Diff files changed on both sides since merge-base when main moves mid-review

- Lesson: When `main` advances during a review, check `gh pr view --json mergeable` at the end and compare the files both `main` and the PR changed since their merge base, not only textual merge conflicts.
- Why: A PR on `main` that deletes a helper the branch imports (`#6991` deleted `git-safe-env.ts`) merges cleanly with zero git conflicts and leaves a spec that fails to load.
- Source: #6982, #6991 (`notes/reviews/6982-c3ec5f3.md`)
