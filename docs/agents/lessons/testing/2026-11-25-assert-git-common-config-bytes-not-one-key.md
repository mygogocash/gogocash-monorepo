# Assert whole git config bytes in env-leak tests, not a single key

- Lesson: Assert on the raw bytes of the common `.git/config` file rather than checking only a single key when testing `GIT_*` env-leak guards.
- Why: On git 2.54.0, `git init <dir>` under a linked-worktree `GIT_DIR` flips `core.bare` to `true` in the common config rather than setting `core.worktree`.
- Source: #6991 (`notes/reviews/6991-6e2ed34.md`)
