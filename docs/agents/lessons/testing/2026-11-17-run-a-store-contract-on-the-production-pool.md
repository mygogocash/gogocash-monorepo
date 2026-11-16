# Run a store contract on the pool production builds

- Lesson: Run a store's shared contract on the pool production builds, not on a test-support pool. A test pool that rewrites errors can hide the production error path.
- Why: #6621's real 40001 and 40P01 tests proved only the `code` fallback, because the test helper dropped `severity`.
- Source: #6408 F9 (from #6621's review)
