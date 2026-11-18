# Set MONGO_TEST_CACHE_DIR to the shared cache and spawn the cached mongod without a bin/ folder

- Lesson: In a fresh worktree or scratch copy, set `MONGO_TEST_CACHE_DIR=$HOME/.cache/gogocash-mongodb` before `npm run test:mongo`, and when starting a standalone `mongod` for probes or mutant runners, execute `.cache/mongodb/<ver>/mongodb-macos-arm64-<ver>/mongod` directly (there is no `bin/` subdirectory).
- Why: A fresh worktree or donor `node_modules` copy has no `.cache/mongodb` and would otherwise download ~160 MB on `#6759` and `#6764`, while standalone probes on `#6748` and `#6755` start in seconds once pointed at the binary path without `bin/`.
- Source: #6748 ([6748-6a1aa58]), #6755 ([6755-09d0ab4]), #6759 ([6759-bc44f12]), #6764 ([6764-705dd34])
