# Restore planted files with an absolute git -C repo root, never -C ..

- Lesson: In a monorepo, restore planted files using `git -C <absolute-repo-root>` and check `git status` straight after, rather than running `git -C ..` from a workspace directory.
- Why: From `apps/api`, `git -C ..` resolves to `apps` rather than the repository root, so a root-relative restore path fails with `did not match any file`.
- Source: #6982 (`notes/reviews/6982-7e09f1a.md`)
