# Run a spec before the planner hands it off

- Lesson: When a planner may write only the spec, run that spec's tests and mutations before handoff. A read-only process can do it from the main checkout's installed dependencies and `git show` of `origin/main`.
- Why: On #4353 (28 Oct 2026) an unrun spec would have shipped a hang. Running it with no file writes confirmed 57 tests, the RED counts, and 14 mutations.
- Source: #4353
