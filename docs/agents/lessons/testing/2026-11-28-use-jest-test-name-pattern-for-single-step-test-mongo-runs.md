# Use JEST_TEST_NAME_PATTERN for single-step test:mongo runs instead of editing it.only

- Lesson: To run a single recorded step through `npm run test:mongo`, set `JEST_TEST_NAME_PATTERN='<step>$'` alongside the spec path rather than editing `it.only` or `ONLY_STEP` into the spec.
- Why: `scripts/mongo-test-replset.mjs` forwards `JEST_TEST_NAME_PATTERN` as `--testNamePattern` while refusing `-t`; rounds on `#6895` and `#6907` repeatedly edited specs in place because `-t` was rejected.
- Source: #6895, #6907 (`notes/reviews/6895-6752301-mythos.md`, `notes/reviews/6907-eacea9d-mythos.md`)
