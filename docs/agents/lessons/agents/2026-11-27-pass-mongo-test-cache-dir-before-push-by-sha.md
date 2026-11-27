# Set MONGO_TEST_CACHE_DIR before push-by-sha.sh so the gate reuses the shared cache

- Lesson: Prefix `push-by-sha.sh` commands in briefs with `MONGO_TEST_CACHE_DIR=$HOME/.cache/gogocash-mongodb` (extending `2026-11-18-point-mongo-test-cache-dir-at-shared-cache-and-spawn-mongod-without-bin.md`) so the pre-push gate does not download a per-worktree `mongod`.
- Why: When `MONGO_TEST_CACHE_DIR` was passed only to `heavy1` test runs and omitted on `push-by-sha.sh`, the pre-push gate downloaded a 160 MB `mongod` into `.cache/mongodb` in the worktree during #6891 and #6921.
- Source: #6891, #6921 (`notes/lessons-inbox.md`)
