# Two app vitest suites share one jsdom

- Lesson: Run one `apps/app` vitest suite at a time. The render config puts Firebase and session mocks on shared global state.
- Why: Two simultaneous runs produced phantom failures in `customer-auth-live.render.test.tsx`. Alone, the unit suite was 3294 of 3294 and the render suite was 1046 of 1046. A real failure carries an expected and received diff. Contention shows a bare stack-trace error.
- Source: #6655 (this PR), coordinator's notes, 9 Nov
