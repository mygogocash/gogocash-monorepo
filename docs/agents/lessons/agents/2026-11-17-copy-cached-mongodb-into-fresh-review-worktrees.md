# Copy cached MongoDB into fresh review worktrees

- Lesson: Give a fresh review worktree MongoDB by cloning the main checkout's `.cache/mongodb` (`cp -c -R` with mode `700`) instead of downloading it again; `scripts/mongo-test-replset.mjs` re-hashes the cached `mongod` on every run.
- Why: A new worktree starts without `.cache/`, so running `test:mongo` without cloning the cache forces a fresh download of MongoDB 8.3.7.
- Source: #6647
