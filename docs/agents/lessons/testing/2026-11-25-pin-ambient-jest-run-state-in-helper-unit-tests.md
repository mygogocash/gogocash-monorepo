# Pin ambient Jest run state in unit tests of helpers reading testNamePattern

- Lesson: Explicitly pin the assumed run state in unit tests of any helper that reads ambient Jest run state (`testNamePattern`, `hasFocusedTests`).
- Why: Without pinning, the helper's own unit tests depend on how Jest is invoked and fail under `-t` and Stryker's per-test mode.
- Source: #7003 (`notes/reviews/7003-8c91f5a.md`)
