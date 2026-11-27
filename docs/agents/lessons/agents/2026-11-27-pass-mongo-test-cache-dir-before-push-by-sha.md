# Set MONGO_TEST_CACHE_DIR before push-by-sha.sh so the gate reuses the shared cache

- Lesson: Put `MONGO_TEST_CACHE_DIR=/Users/kunanonjarat/.cache/gogocash-mongodb` literally in front of the `push-by-sha.sh` command in every brief (or have the pre-push gate default to the shared cache) so the gate does not download a per-worktree `mongod`.
- Why: When `MONGO_TEST_CACHE_DIR` was passed only to `heavy1` runs and omitted on `push-by-sha.sh`, the pre-push gate downloaded a 160 MB `mongod` into `.cache/mongodb` in the worktree during #6891 and #6921.
- Source: #6891, #6921 (`notes/lessons-inbox.md`)
