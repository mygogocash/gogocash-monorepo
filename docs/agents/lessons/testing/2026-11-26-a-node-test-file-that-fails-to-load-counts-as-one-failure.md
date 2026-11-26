# A node test file that fails to load counts as one failure

- Lesson: When a `node --test` file fails to load, the runner counts that file as one failing test. Count tests per file before you explain a total that is one higher than the file's own tests.
- Why: #7040's broken merge showed 31 results from `touched-areas.test.mjs`, which has 30 tests, because the file failed to load.
- Source: #7040 (`notes/reviews/7040-b025f10-delta.md`)
