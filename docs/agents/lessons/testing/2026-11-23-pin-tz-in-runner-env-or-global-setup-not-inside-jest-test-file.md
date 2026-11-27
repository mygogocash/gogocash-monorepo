# Pin TZ in the runner environment or globalSetup rather than inside a Jest test file

- Lesson: Assigning `process.env.TZ` inside a Jest test file has no effect on that test's process environment; pin `TZ` in the runner environment or a `globalSetup` and leave shared fixtures unchanged.
- Why: In #6907, assigning `TZ` inside the spec and editing a shared fixture left the replay failing under `America/Los_Angeles` and `Asia/Bangkok` against `main`'s fixture.
- Source: #6907 (6907-0546433.md), 23 Nov 2026
