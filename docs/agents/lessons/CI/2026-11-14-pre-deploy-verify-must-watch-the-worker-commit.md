# Pre-deploy verify must watch the worker when an API path changes

- Lesson: When the `api` filter reports a change, add the production worker contract to Pre-deploy verify, and pin both directions in `scripts/ci-workflows.test.mjs`.
- Why: A production release whose worker runs another commit would otherwise pass Pre-deploy verify and still promote.
- Source: #6386 (#6355)
