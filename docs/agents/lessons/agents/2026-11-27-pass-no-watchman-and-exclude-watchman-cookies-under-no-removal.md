# Pass --no-watchman on plain npm test runs and exclude .watchman-cookie-*

- Lesson: Pass `--no-watchman` to plain `npm test` invocations in worktrees that must stay clean (and keep `.watchman-cookie-*` ignored in `.git/info/exclude`), because `push-by-sha.sh` refuses any untracked file.
- Why: Watchman crawl probes left zero-byte `.watchman-cookie-*` files in worktrees during #6916, #6921, and #6923, blocking pushes under the no-removal order.
- Source: #6916, #6921, #6923 (`notes/lessons-inbox.md`, `notes/reviews/6916-d1c2a39.md`, `notes/reviews/6921-6e0897c.md`, `notes/reviews/6923-c9fde2e.md`)
