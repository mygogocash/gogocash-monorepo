# Run a new folder's tests from the test file CI already runs

- Lesson: When a `.depot` workflow may change by one line only, wire a new folder of dependency-free tests into CI by starting them from `scripts/ci-workflows.test.mjs` in a `node --test` run of their own, with `NODE_TEST_CONTEXT` and every `GIT_*` variable removed. Prove first that a planted failing test makes that run fail.
- Why: The `workflows` job runs `node --test scripts/ci-workflows.test.mjs` and no npm script, so an entry in `package.json` would not reach it, and a new job is a larger `.depot` diff. A nested run that inherits `NODE_TEST_CONTEXT` reports to its parent and exits 0 whatever its tests did.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 3; the trap was first found in #6969)
