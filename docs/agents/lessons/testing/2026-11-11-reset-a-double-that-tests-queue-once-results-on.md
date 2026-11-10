# Reset, do not clear, a double that tests queue `...Once` results on

- Lesson: `jest.clearAllMocks()` keeps a queued `mockRejectedValueOnce`: in a spec where some tests are refused before they reach the double, call `mockReset()` on it in `beforeEach` and set its default implementation again (the mailer and activity doubles in `problem-report.http.spec.ts`).
- Why: A red test queued a rejection that its request never consumed, and the next three unrelated sends failed with it, which read as three more failures of the feature until each test was run alone.
- Source: #5710 (E4)
