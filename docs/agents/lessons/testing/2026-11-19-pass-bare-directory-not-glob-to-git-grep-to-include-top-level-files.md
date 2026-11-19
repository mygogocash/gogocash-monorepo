# Pass a bare directory rather than a **/*.mjs glob to git grep

- Lesson: Pass the bare directory path (such as `scripts`) to `git grep` and filter by extension afterward instead of using `scripts/**/*.mjs`.
- Why: Default `git grep` pathspec `scripts/**/*.mjs` requires two slashes and silently skipped top-level `scripts/*.mjs` files such as `check-markdown-links.mjs` in `#6808`.
- Source: #6808 (6808-e8ca377)
